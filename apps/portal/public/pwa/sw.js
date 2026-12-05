const PROFILE = new URL(self.location.href).searchParams.get("profile") || "";
const VALID_PROFILE = /^[a-z0-9-]+$/.test(PROFILE);
const VERSION = "v1";
const CACHE_PREFIX = "portal-personal-pwa:";
const CACHE = `${CACHE_PREFIX}${VERSION}:${PROFILE}`;
const HOME = `/pwa/${PROFILE}`;

self.addEventListener("install", (event) => {
  if (!VALID_PROFILE) return;
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll([HOME, `${HOME}/manifest.webmanifest`, `${HOME}/icon-192.png`, `${HOME}/icon-512.png`]))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith(CACHE_PREFIX) && key.endsWith(`:${PROFILE}`) && key !== CACHE)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (!VALID_PROFILE || event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/") || url.pathname.startsWith("/login")) return;

  if (event.request.mode === "navigate" && (url.pathname === HOME || url.pathname.startsWith(`${HOME}/`))) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response.ok && response.type === "basic") {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE).then((cache) => cache.put(HOME, copy)));
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE);
          return (await cache.match(event.request)) || (await cache.match(HOME)) || Response.error();
        })
    );
    return;
  }

  const isStaticAsset = url.pathname.startsWith("/_next/static/") || url.pathname.startsWith(`${HOME}/`);
  if (!isStaticAsset) return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(event.request);
      if (cached) return cached;
      const response = await fetch(event.request);
      if (response.ok && response.type === "basic") await cache.put(event.request, response.clone());
      return response;
    })
  );
});
