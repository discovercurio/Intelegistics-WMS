// Service worker: makes the home-screen app open instantly. Page = network first (so updates show up
// right away when online); app files = cached, refreshed in the background; /api is never cached.
const VERSION = 'wms-v1.8.0';
const SHELL = [
  '/', '/index.html', '/css/app.css?v=1.8.0', '/js/app.js?v=1.8.0', '/js/api.js?v=1.7.0', '/js/scanner.js?v=1.7.0', '/js/icons.js?v=1.7.0', '/js/ocr.js?v=1.7.0',
  '/manifest.webmanifest', '/img/logo-wide.png', '/img/logo-wide-sm.png', '/icons/mark-64.png', '/icons/mark-128.png', '/icons/favicon.png', '/icons/icon-192.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/slibuy/')) return;

  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), 4000);
        const fresh = await fetch(req, { signal: ctrl.signal });
        clearTimeout(t);
        const c = await caches.open(VERSION); c.put('/index.html', fresh.clone());
        return fresh;
      } catch {
        return (await caches.match('/index.html')) || Response.error();
      }
    })());
    return;
  }

  e.respondWith((async () => {
    const c = await caches.open(VERSION);
    const hit = await c.match(req);
    const net = fetch(req).then(r => { if (r.ok) c.put(req, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  })());
});
