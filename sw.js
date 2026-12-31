/* Decent Coaching Classes — service worker
   1) Android Share Target (POST to admin.html) — unchanged behaviour, now also accepts several files.
   2) Offline: manifest.json (stale-while-revalidate), app shell, recently opened PDFs, viewer libraries. */

const SHARE_CACHE = 'dcc-share-cache-v1';      // must stay the same name: admin.html reads it
const SHELL = 'dcc-shell-v3';
const DATA  = 'dcc-data-v1';
const PDFS  = 'dcc-pdf-v1';
const LIBS  = 'dcc-libs-v1';
const KEEP  = [SHARE_CACHE, SHELL, DATA, PDFS, LIBS];
const MAX_PDFS = 40;

const SHELL_FILES = ['./', 'index.html', 'admin.html', 'style.css', 'app.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'logo.png'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await Promise.allSettled(SHELL_FILES.map(u => cache.add(new Request(u, { cache: 'reload' }))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(n => !KEEP.includes(n)).map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});

/* ---------- helpers ---------- */
async function trim(name, max) {
  const cache = await caches.open(name);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);   // oldest first
}
async function notifyClients(msg) {
  const cs = await self.clients.matchAll({ type: 'window' });
  cs.forEach(c => c.postMessage(msg));
}
async function manifestSWR(event) {
  const cache = await caches.open(DATA);
  const key = new URL('manifest.json', self.registration.scope).href;
  const cached = await cache.match(key);
  const network = fetch(key, { cache: 'no-cache' }).then(async (res) => {
    if (res.ok) {
      const newText = await res.clone().text();
      const oldText = cached ? await cached.clone().text() : null;
      await cache.put(key, res.clone());
      if (oldText !== null && oldText !== newText) notifyClients({ type: 'manifest-updated' });
    }
    return res;
  }).catch(() => null);
  event.waitUntil(network);
  return cached || (await network) || new Response('[]', { headers: { 'Content-Type': 'application/json' } });
}
async function cacheFirst(req, name, max) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res && (res.ok || res.type === 'opaque')) {
    await cache.put(req, res.clone());
    if (max) trim(name, max);
  }
  return res;
}
async function staleWhileRevalidate(event, req, name) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  const net = fetch(req).then(res => { if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()); return res; }).catch(() => null);
  event.waitUntil(net);
  return hit || (await net) || Response.error();
}
async function networkFirstPage(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    if (res && res.ok) cache.put(req, res.clone());
    return res;
  } catch (e) {
    return (await cache.match(req, { ignoreSearch: true }))
        || (await cache.match(new URL(req.url).pathname.endsWith('admin.html') ? 'admin.html' : 'index.html'))
        || (await cache.match('./'))
        || Response.error();
  }
}

/* ---------- Share Target: store the shared file(s), then redirect to admin.html?shared=1 ---------- */
async function handleShare(request) {
  try {
    const formData = await request.clone().formData();
    const files = formData.getAll('sharedFile').filter(f => f && f.name !== undefined);
    const title = formData.get('sharedTitle') || '';
    if (files.length) {
      const cache = await caches.open(SHARE_CACHE);
      const index = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const key = 'pending-share-' + i;
        await cache.put(key, new Response(file, {
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'X-File-Name': encodeURIComponent(file.name || 'shared-file'),
            'X-Share-Title': encodeURIComponent(i === 0 ? title : '')
          }
        }));
        index.push(key);
      }
      await cache.put('pending-share-index', new Response(JSON.stringify(index), { headers: { 'Content-Type': 'application/json' } }));
    }
  } catch (e) {
    // fall through — admin.html will just show the normal upload form
  }
  return Response.redirect('admin.html?shared=1', 303);
}

/* ---------- fetch router ---------- */
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  if (req.method === 'POST' && url.pathname.endsWith('/admin.html')) {
    event.respondWith(handleShare(req));
    return;
  }
  if (req.method !== 'GET') return;

  const sameOrigin = url.origin === self.location.origin;

  if (sameOrigin) {
    if (url.pathname.endsWith('/manifest.json')) { event.respondWith(manifestSWR(event)); return; }
    if (req.mode === 'navigate') { event.respondWith(networkFirstPage(req)); return; }
    if (/\.pdf$/i.test(url.pathname)) { event.respondWith(cacheFirst(req, PDFS, MAX_PDFS)); return; }
    event.respondWith(staleWhileRevalidate(event, req, SHELL));
    return;
  }

  // PDFs served from raw.githubusercontent.com — keep recently opened ones for offline reading
  if (url.hostname === 'raw.githubusercontent.com' && /\.pdf$/i.test(url.pathname)) {
    event.respondWith(cacheFirst(req, PDFS, MAX_PDFS).catch(() => Response.error()));
    return;
  }
  // PDF.js / pdf-lib from the CDN: fixed versions, cache-first
  if (url.hostname === 'cdnjs.cloudflare.com') {
    event.respondWith(cacheFirst(req, LIBS, 30).catch(() => Response.error()));
    return;
  }
  // Google Fonts
  if (url.hostname === 'fonts.googleapis.com') { event.respondWith(staleWhileRevalidate(event, req, LIBS)); return; }
  if (url.hostname === 'fonts.gstatic.com') { event.respondWith(cacheFirst(req, LIBS, 40).catch(() => Response.error())); return; }
  // everything else (api.github.com etc.): straight to the network
});
