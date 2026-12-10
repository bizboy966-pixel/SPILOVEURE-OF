/* Shared SPILOVEURE offline-shell service-worker runtime.
 * API responses (including authenticated, financial and Chat requests) are
 * deliberately excluded from this cache.
 */
const STATIC_CACHE = "spiloveure-offline-static-v2";
const STATIC_PREFIX = "spiloveure-offline-static-";
const MAX_STATIC_ENTRIES = 160;
const MAX_STATIC_BYTES = 32 * 1024 * 1024;
const MAX_STATIC_ASSET_BYTES = 8 * 1024 * 1024;

function isCacheableShellUrl(url) {
  if (url.origin !== self.location.origin) return false;
  if (url.pathname === "/") return true;
  if (/^\/_expo\/static\/[a-zA-Z0-9/_.,@+-]+$/.test(url.pathname)) return true;
  return /^\/(offline-sw-core\.js|manifest(?:-support)?\.webmanifest|favicon\.ico|apple-touch-icon\.png|icon-(?:192|512)(?:-maskable)?\.png)$/.test(url.pathname);
}

function isAppNavigation(request, url) {
  if (request.mode !== "navigate" || url.origin !== self.location.origin) return false;
  if (/^\/(api|uploads|telecharger|download|firebase-messaging-sw\.js|sw\.js)(\/|$)/.test(url.pathname)) return false;
  return !/\.[a-zA-Z0-9]{1,8}$/.test(url.pathname);
}

async function trimCache(cache) {
  const keys = await cache.keys();
  let bytes = 0;
  const sizes = [];
  for (const key of keys) {
    const response = await cache.match(key);
    const size = Number(response?.headers.get("content-length") || 0);
    sizes.push({ key, size });
    bytes += size;
  }
  while (sizes.length > MAX_STATIC_ENTRIES || bytes > MAX_STATIC_BYTES) {
    const oldest = sizes.shift();
    if (!oldest) break;
    bytes -= oldest.size;
    await cache.delete(oldest.key);
  }
}

async function storeShellResponse(request, response) {
  if (!response || !response.ok || response.type === "opaque") return false;
  const path = new URL(
    typeof request === "string" ? request : request.url,
    self.location.origin,
  ).pathname;
  let size = Number(response.headers.get("content-length") || (path === "/" ? 512 * 1024 : 0));
  if (!size) {
    try { size = (await response.clone().blob()).size; } catch { return false; }
  }
  if (size <= 0 || size > MAX_STATIC_ASSET_BYTES) return false;
  const cache = await caches.open(STATIC_CACHE);
  const cacheRequest = typeof request === "string"
    ? new Request(new URL(request, self.location.origin).href)
    : request;
  await cache.put(cacheRequest, response.clone());
  await trimCache(cache);
  return true;
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    try {
      const response = await fetch("/", { cache: "reload" });
      await storeShellResponse("/", response);
    } catch { /* First install can happen while the network is unavailable. */ }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => (key.startsWith(STATIC_PREFIX) && key !== STATIC_CACHE) || key.startsWith("spiloveure-shell-"))
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  if (isAppNavigation(request, url)) {
    event.respondWith((async () => {
      try {
        const response = await fetch(request, { cache: "no-store" });
        if (response.ok && url.pathname === "/") await storeShellResponse("/", response);
        return response;
      } catch {
        const cache = await caches.open(STATIC_CACHE);
        const shell = await cache.match(new URL("/", self.location.origin).href);
        if (shell) return shell;
        return new Response(
          "<!doctype html><html lang=\"fr\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>Connexion nécessaire</title><body><main><h1>Connexion nécessaire</h1><p>Cette page n’a pas encore été chargée. Connectez-vous à Internet puis réessayez.</p></main></body></html>",
          { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } },
        );
      }
    })());
    return;
  }

  if (!isCacheableShellUrl(url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(STATIC_CACHE);
    try {
      const response = await fetch(request, { cache: "no-store" });
      await storeShellResponse(request, response);
      return response;
    } catch {
      const cached = await cache.match(request);
      return cached || new Response("", { status: 504, statusText: "Network error" });
    }
  })());
});

self.addEventListener("message", (event) => {
  if (event?.data?.type === "SKIP_WAITING") {
    event.waitUntil(self.skipWaiting());
    return;
  }
  if (event?.origin && event.origin !== self.location.origin) return;
  if (event?.data?.type !== "CACHE_URLS" || !Array.isArray(event.data.urls)) return;

  const { urls, requestId } = event.data;
  event.waitUntil((async () => {
    const allowed = urls
      .map((value) => {
        try { return new URL(value, self.location.origin); } catch { return null; }
      })
      .filter((url) => url && isCacheableShellUrl(url))
      .slice(0, MAX_STATIC_ENTRIES);
    let loaded = 0;
    for (const url of allowed) {
      try {
        const request = new Request(url.href, { credentials: "same-origin" });
        const response = await fetch(request);
        if (await storeShellResponse(request, response)) loaded += 1;
        event.source?.postMessage({
          type: "CACHE_PROGRESS",
          requestId,
          loaded,
          total: allowed.length,
          percent: allowed.length ? Math.round((loaded / allowed.length) * 100) : 100,
          url: url.href,
        });
      } catch { /* Keep warming the remaining shell assets. */ }
    }
    event.source?.postMessage({ type: "CACHE_DONE", requestId });
  })());
});
