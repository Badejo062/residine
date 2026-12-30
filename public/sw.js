// ResiDine service worker: caches the app shell so screens open instantly.
// Orders are NEVER cached or faked offline — a send only counts when the
// server confirms it (see plan §7, Limit 5).
const CACHE = 'residine-shell-v11';
const SHELL = ['/', '/styles.css', '/app.js', '/viewkit.js', '/manifest.json', '/board.html', '/board.js'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith('/api/')) return; // API always live
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
});
