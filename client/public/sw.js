/* Coherence service worker — app-shell caching so the workspace opens offline.
   Document content is NOT handled here: it lives in IndexedDB (Yjs) and syncs over WebSocket. */
const VERSION = "v2";
const STATIC = `coherence-static-${VERSION}`;
const PAGES = `coherence-pages-${VERSION}`;
const PRECACHE = [
  "/", "/app", "/login", "/signup", "/manifest.webmanifest",
  "/favicon.ico", "/favicon.svg", "/favicon-32x32.png", "/apple-touch-icon.png",
  "/icon-192.png", "/icon-512.png", "/icon-maskable-512.png",
  "/logos/Coherence_Logo_Icon.svg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(PAGES)
      .then((c) => Promise.allSettled(PRECACHE.map((u) => c.add(u))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => ![STATIC, PAGES].includes(k)).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // API + WebSocket go straight to the network

  // Page navigations: network first, fall back to the cached shell when offline.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(PAGES).then((c) => c.put(req, copy));
          return res;
        })
        .catch(async () => (await caches.match(req)) || (await caches.match("/app")) || (await caches.match("/")))
    );
    return;
  }

  // Static assets (hashed Next.js bundles, fonts, images): cache first.
  if (url.pathname.startsWith("/_next/") || /\.(png|jpe?g|svg|ico|woff2?|webmanifest)$/.test(url.pathname)) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(STATIC).then((c) => c.put(req, copy));
            }
            return res;
          })
      )
    );
    return;
  }

  // RSC payloads / everything else: network first, cache fallback.
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(PAGES).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
