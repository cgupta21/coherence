/* Only public, anonymous application resources belong in these caches. */
const SHELL = "coherence-shell-v6";
const ASSETS = "coherence-assets-v3";
const SHELL_PATHS = new Set(["/", "/app", "/login", "/signup", "/profile"]);
const PUBLIC_FILES = new Map([
  ["/manifest.webmanifest", "manifest"],
  ...["/favicon.ico", "/favicon.svg", "/favicon-32x32.png", "/apple-touch-icon.png",
    "/icon-192.png", "/icon-512.png", "/icon-maskable-512.png",
    "/logos/Coherence_Logo_Icon.svg", "/logos/Coherence_Logo_Horizontal_Light.png",
    "/logos/Coherence_Logo_Horizontal_Dark.svg", "/logos/Coherence_Logo_Horizontal_Dark.png",
    "/logos/Coherence_Logo_AppIcon.png"].map((path) => [path, "image"]),
]);
const LEGACY_CACHE = /^coherence-(?:(?:pages|static)-v[12]|shell-v[345])$/;
const staticDestination = {
  js: "script", css: "style", woff: "font", woff2: "font",
  png: "image", jpg: "image", jpeg: "image", webp: "image", svg: "image", ico: "image",
};

function publicResponse(response, url, kind) {
  if (response.status !== 200 || response.type === "opaque" || response.redirected || response.url !== url) return false;
  const control = response.headers.get("Cache-Control") || "";
  const vary = response.headers.get("Vary") || "";
  if (/(?:^|,)\s*(?:private|no-store)\b/i.test(control) ||
      /(?:^|,)\s*(?:\*|cookie|authorization)(?:\s*,|\s*$)/i.test(vary)) return false;
  const mime = (response.headers.get("Content-Type") || "").split(";")[0].toLowerCase().trim();
  if (kind === "document") {
    // Diagnostic policies must not outlive their local evaluation in offline HTML.
    if (response.headers.has("Content-Security-Policy-Report-Only")) return false;
    const csp = response.headers.get("Content-Security-Policy") || "";
    return mime === "text/html" && response.headers.get("X-Coherence-Public-Shell") === "1" &&
      response.headers.get("X-Coherence-CSP") === "2" && !csp.includes("'unsafe-eval'") &&
      !/script-src\s+[^;]*'unsafe-inline'/.test(csp) && /script-src\s+[^;]*'sha256-/.test(csp) &&
      csp.includes("script-src-attr 'none'") && csp.includes("object-src 'none'");
  }
  if (kind === "manifest") return mime === "application/manifest+json" || mime === "application/json";
  if (kind === "image") return mime.startsWith("image/");
  if (kind === "font") return mime.startsWith("font/") || mime === "application/font-woff";
  if (kind === "script") return /^(?:application|text)\/(?:java|ecma)script$/.test(mime);
  return kind === "style" && mime === "text/css";
}

async function fetchPublic(url, cacheName, kind) {
  const response = await fetch(url, { credentials: "omit", cache: "no-store", redirect: "error" });
  if (publicResponse(response, url, kind)) {
    try { await (await caches.open(cacheName)).put(url, response.clone()); }
    catch { /* A storage quota error must not interrupt online navigation. */ }
  }
  return response;
}

self.addEventListener("install", (event) => {
  event.waitUntil(Promise.all([...SHELL_PATHS].map(async (path) => {
    const url = new URL(path, self.location.origin).href;
    const response = await fetchPublic(url, SHELL, "document");
    if (!publicResponse(response, url, "document")) throw new Error("Current public shell policy required");
    // Do not retire a working offline shell if quota prevented caching its replacement.
    if (!await (await caches.open(SHELL)).match(url)) throw new Error("Public shell cache unavailable");
  })).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = (await caches.keys()).filter((name) => LEGACY_CACHE.test(name));
    await Promise.all(names.map((name) => caches.delete(name)));
    await self.clients.claim();
    if (names.length) {
      // Retire old unscoped bundles and permissive cached CSP response headers.
      // IndexedDB drafts and the approved content-addressed asset cache survive.
      const windows = await self.clients.matchAll({ type: "window" });
      for (const client of windows) {
        const url = new URL(client.url);
        if (url.origin === self.location.origin && SHELL_PATHS.has(url.pathname)) {
          void client.navigate(url.href).catch(() => {});
        }
      }
    }
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (/^\/api(?:\/|$)/i.test(url.pathname)) {
    // Bypass the HTTP cache as well as Cache Storage, including old media responses.
    event.respondWith(fetch(request, { cache: "no-store" }));
    return;
  }
  if (request.method !== "GET" || request.headers.has("Authorization") || request.headers.has("Range")) return;

  if (request.mode === "navigate" && request.destination === "document" && SHELL_PATHS.has(url.pathname)) {
    const shell = new URL(url.pathname, self.location.origin).href;
    // Online navigation retains its ordinary response. Only a separate anonymous
    // shell fetch can populate the offline fallback.
    event.waitUntil((async () => {
      if (!await (await caches.open(SHELL)).match(shell)) await fetchPublic(shell, SHELL, "document");
    })().catch(() => {}));
    event.respondWith(fetch(request).catch(async () => {
      const cached = await (await caches.open(SHELL)).match(shell);
      if (cached && publicResponse(cached, shell, "document")) return cached;
      return Response.error();
    }));
    return;
  }
  if (url.search || request.mode === "navigate") return;
  const staticMatch = /^\/_next\/static\/(?:chunks|media)\/[\w.-]+\.(js|css|woff2?|png|jpe?g|webp|svg|ico)$/.exec(url.pathname);
  const approved = PUBLIC_FILES.get(url.pathname) ?? (staticMatch && staticDestination[staticMatch[1]]);
  if (!approved || request.destination !== approved) return;
  event.respondWith((async () => {
    const cached = await (await caches.open(ASSETS)).match(url.href);
    if (cached && publicResponse(cached, url.href, approved)) return cached;
    return fetchPublic(url.href, ASSETS, approved);
  })());
});
