// Mr White offline cache: the game's own files plus its Google Fonts.
const CACHE = 'mr-white-v1';
const SHELL = ['./', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('mr-white-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim())));

// Serve from cache straight away, refresh it in the background so the next launch has any update.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || ![location.origin, 'https://fonts.googleapis.com', 'https://fonts.gstatic.com'].includes(new URL(req.url).origin)) return;
  e.respondWith(caches.open(CACHE).then(async cache => {
    const hit = await cache.match(req, { ignoreSearch: true });
    const net = fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; }).catch(() => hit);
    return hit || net;
  }));
});
