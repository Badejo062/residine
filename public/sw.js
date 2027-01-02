// ResiDine service worker (Wave 13: self-healing; Wave 16: shell v15;
// Wave 17: shell v16 — the front page sections ship in index.html,
// which is already in the shell list, so no list change is needed;
// Phase 1: shell v17 — the dialog system, dietary form, table
// manager, and view switcher ship in the same shell files;
// Phase 2: shell v18 — the safety engine UI; Phase 3: shell v19 —
// the floor plan, live polling, kitchen undo/sound/all-day, dish
// photos, offline drafts, and the PWA icons join the shell;
// Phase 4: shell v20 — the kiosk mode + read-aloud, the family
// view and sign-in, the manager Family & events tab, and the
// board's events strip ship in the same shell files).
// The shell cache exists only so screens open fast when the network is
// slow or gone. Orders are NEVER cached or faked offline — a send only
// counts when the server confirms it (see plan §7, Limit 5).
//
// Why self-healing: the Wave 11 worker was cache-first for the whole
// shell, so a single bad copy of a script, cached during a deploy, was
// served forever and the page rendered with dead buttons. This worker
// (a) wipes every existing cache on install, before precaching its own
// shell, and (b) is network-first for pages and code, so a cached
// script can never be served twice — the fresh copy always wins when
// the network answers, and the cache is only the offline fallback.
//
// Wave 16 note: the Wave 13 build-stamp beacon that diagnosed the
// dead-page incident is retired (the incident is closed and its root
// cause is pinned by the Wave 14 shared-scope tests); this worker's
// self-healing behavior is unchanged.
const CACHE = 'residine-shell-v20';
const SHELL = ['/', '/styles.css', '/app.js', '/viewkit.js', '/manifest.json', '/board.html', '/board.js', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    // Flush first: no cache from any earlier version survives install.
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
    try {
      const c = await caches.open(CACHE);
      await c.addAll(SHELL);
    } catch {
      // A failed precache must never wedge the site: the fetch handler
      // below still serves live network responses without any cache.
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith('/api/')) return; // API always live
  const isPageOrCode = e.request.mode === 'navigate'
    || url.pathname.endsWith('.js')
    || url.pathname.endsWith('.html')
    || url.pathname.endsWith('.css');
  if (isPageOrCode) {
    // Network-first: fetch fresh, refresh the cache copy on success,
    // and fall back to the cache only when the network fails.
    e.respondWith((async () => {
      try {
        const fresh = await fetch(e.request);
        if (fresh && fresh.ok) {
          const c = await caches.open(CACHE);
          c.put(e.request, fresh.clone());
        }
        return fresh;
      } catch {
        const hit = await caches.match(e.request);
        if (hit) return hit;
        throw new Error('offline and not cached');
      }
    })());
    return;
  }
  // Images, fonts, and everything else: cache-first is fine — a stale
  // picture can never break the app the way a stale script can.
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
});
