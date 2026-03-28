import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { collection, query, where, getDocs } from 'firebase/firestore';
import { db } from './src/firebase.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function logDebug(msg: string) {
  console.log(msg);
  fs.appendFileSync('ssr-debug.log', msg + '\n');
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  // 1. 301 Redirect for /post/:slug -> /:slug
  app.get(['/post/:slug', '/post/:slug/'], (req, res) => {
    const { slug } = req.params;
    const queryString = Object.keys(req.query).length > 0 ? req.url.slice(req.url.indexOf('?')) : '';
    res.redirect(301, `/${slug}${queryString}`);
  });

  let vite: any;
  if (process.env.NODE_ENV !== 'production') {
    vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
  }

  // 2. Pre-render post content for SEO
  app.get('/:slug', async (req, res, next) => {
    const { slug } = req.params;
    
    // Skip static assets, API routes, and known non-post routes
    if (
      slug.includes('.') || 
      slug === 'admin' || 
      slug === 'post' || 
      slug === 'api' || 
      slug === 'assets' ||
      slug === 'src'
    ) {
      return next();
    }

    logDebug(`[SSR] Request received for slug: ${slug}`);

    try {
      logDebug(`[SSR] Querying Firestore for slug: ${slug}`);
      const q = query(collection(db, 'posts'), where('slug', '==', slug), where('status', '==', 'published'));
      const querySnapshot = await getDocs(q);
      logDebug(`[SSR] Firestore query complete. Empty: ${querySnapshot.empty}`);

      if (!querySnapshot.empty) {
        const postData = querySnapshot.docs[0].data();
        logDebug(`[SSR] Post found. Status: ${postData.status}`);
        
        // Check if published and not in the future
        if (!postData.publishDate || postData.publishDate.toDate() <= new Date()) {
          logDebug(`[SSR] Post is published. Generating HTML...`);
          
          let template = '';
          if (process.env.NODE_ENV !== 'production') {
            template = fs.readFileSync(path.resolve(__dirname, 'index.html'), 'utf-8');
            template = await vite.transformIndexHtml(req.originalUrl, template);
          } else {
            template = fs.readFileSync(path.resolve(__dirname, 'dist/index.html'), 'utf-8');
          }

          const title = postData.seoTitle || postData.title;
          const description = postData.seoDescription || postData.description;
          const content = postData.content || '';
          
          // Serialize post data for client hydration
          const serializedPost = {
            ...postData,
            publishDate: postData.publishDate ? postData.publishDate.toMillis() : null,
            createdAt: postData.createdAt ? postData.createdAt.toMillis() : null,
            updatedAt: postData.updatedAt ? postData.updatedAt.toMillis() : null,
          };

          const safeInitialData = JSON.stringify(serializedPost).replace(/</g, '\\u003c');

          // Date formatting for the injected HTML
          const dateStr = postData.publishDate 
            ? new Date(postData.publishDate.toDate()).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }) 
            : new Date(postData.createdAt?.toDate() || Date.now()).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });

          const thumbnailHtml = postData.thumbnail ? `
            <div class="w-full aspect-[21/9] rounded-sm overflow-hidden mb-16 bg-gray-100 relative">
              <img src="${postData.thumbnail}" alt="${title}" class="w-full h-full object-cover opacity-90" referrerpolicy="no-referrer" />
              <div class="absolute inset-0 border border-black/5"></div>
            </div>
          ` : '';

          const tagsHtml = postData.tags && postData.tags.length > 0 ? `
            <div class="mt-16 pt-8 border-t border-gray-200 flex flex-wrap gap-3">
              ${postData.tags.map((tag: string) => `<span class="text-xs font-medium tracking-widest uppercase text-gray-500 border border-gray-200 px-3 py-1.5 rounded-sm">#${tag}</span>`).join('')}
            </div>
          ` : '';

          const injectedHtml = template
            .replace(/<title>.*?<\/title>/i, `<title>${title} - robo-advisor.kr</title>`)
            .replace(/<meta name="description" content=".*?" \/>/i, `<meta name="description" content="${description}" />`)
            .replace(/<meta property="og:title" content=".*?" \/>/i, `<meta property="og:title" content="${title}" />`)
            .replace(/<meta property="og:description" content=".*?" \/>/i, `<meta property="og:description" content="${description}" />`)
            .replace(/<meta property="og:image" content=".*?" \/>/i, `<meta property="og:image" content="${postData.thumbnail || ''}" />`)
            .replace(
              '</head>',
              `<link rel="canonical" href="https://robo-advisor.kr/${slug}" />
               <script>window.__INITIAL_DATA__ = ${safeInitialData};</script>
               ${postData.customCss ? `<style>${postData.customCss}</style>` : ''}
               ${postData.structuredDataJsonLd ? `<script type="application/ld+json">${postData.structuredDataJsonLd}</script>` : ''}
               </head>`
            )
            .replace(
              '<div id="root"></div>',
              `<div id="root">
                <article class="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
                  <header class="mb-12">
                    <div class="flex items-center gap-4 mb-6">
                      <span class="text-xs uppercase tracking-[0.2em] text-gray-500 font-medium">${postData.category || ''}</span>
                      <span class="w-8 h-[1px] bg-gray-300"></span>
                      <time datetime="${dateStr}" class="text-xs text-gray-500 font-light">${dateStr}</time>
                    </div>
                    <h1 class="text-4xl sm:text-5xl font-medium tracking-tighter text-gray-900 mb-6 leading-tight">${postData.title}</h1>
                    <p class="text-lg text-gray-600 font-light leading-relaxed">${postData.description}</p>
                  </header>
                  ${thumbnailHtml}
                  <div class="prose prose-lg prose-gray mx-auto leading-relaxed max-w-none">
                    ${content}
                  </div>
                  ${tagsHtml}
                </article>
              </div>`
            );

          logDebug(`[SSR] HTML injected successfully. Sending response.`);
          return res.status(200).set({ 'Content-Type': 'text/html' }).end(injectedHtml);
        } else {
          logDebug(`[SSR] Post is not published or publishDate is in the future.`);
        }
      }
    } catch (error: any) {
      logDebug(`[SSR] Error pre-rendering post: ${error.message}`);
    }

    logDebug(`[SSR] Falling back to client-side rendering for slug: ${slug}`);
    next();
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== 'production') {
    app.use(vite.middlewares);
  } else {
    // Static file serving for production
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
