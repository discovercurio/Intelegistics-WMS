// Service worker: makes the home-screen app open instantly. Page = network first (so updates show up
// right away when online); app files = cached, refreshed in the background; /api is never cached.
const VERSION = 'wms-v1.8.1';
const SHELL = [
  '/', '/index.html', '/css/app.css?v=1.8.1', '/js/app.js?v=1.8.1', '/js/api.js?v=1.8.1', '/js/scanner.js?v=1.8.1', '/js/icons.js?v=1.8.1', '/js/ocr.js?v=1.8.1', '/js/push.js?v=1.8.1',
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
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;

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

/* ---------------- notifications ---------------- */
// The server sends { title, body, url, tag, image, topic } when an item is marked Pending or Sold.
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { m = { title: 'Intelegistics WMS', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(m.title || 'Intelegistics WMS', {
    body: m.body || '',
    // icon = the picture on the right of the collapsed notification (the item's photo, like a video thumbnail);
    // image = the large picture when it's expanded; badge = the small white logo in the status bar and header.
    icon: m.image || '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    image: m.image || undefined,
    tag: m.tag || undefined,
    renotify: !!m.tag,
    timestamp: Date.now(),
    data: { url: m.url || '/#/home' },
    vibrate: [80, 40, 80]
  }));
});

// Tap: bring the open app forward on that item, or open it.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/#/home', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find(w => new URL(w.url).origin === self.location.origin);
    if (win) { await win.focus(); return win.navigate ? win.navigate(url).catch(() => win.postMessage({ type: 'open', url })) : win.postMessage({ type: 'open', url }); }
    return self.clients.openWindow(url);
  })());
});

// The browser renewed this device's push address: re-register it (the sign-in cookie goes along).
self.addEventListener('pushsubscriptionchange', e => {
  e.waitUntil((async () => {
    try {
      const old = e.oldSubscription;
      const key = old && old.options && old.options.applicationServerKey;
      if (!key) return;
      const sub = e.newSubscription || await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      // No topics sent: the server keeps the ones this device already had.
      await fetch('/api/wms', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-wms-client': '1' },
        body: JSON.stringify({ action: 'pushSave', data: { subscription: sub.toJSON(), oldEndpoint: old.endpoint } }) });
    } catch { /* the app re-syncs at next sign-in */ }
  })());
});
