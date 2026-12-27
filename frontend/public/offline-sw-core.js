/* Shared SPILOVEURE offline-shell service-worker runtime.
 * API responses (including authenticated, financial and Chat requests) are
 * deliberately excluded from this cache.
 */
const STATIC_CACHE = "spiloveure-offline-static-v2";
const STATIC_PREFIX = "spiloveure-offline-static-";
const MAX_STATIC_ENTRIES = 160;
const NAVIGATION_WAIT_MS = 4000;
const MAX_STATIC_BYTES = 32 * 1024 * 1024;
const MAX_STATIC_ASSET_BYTES = 8 * 1024 * 1024;

function isCacheableShellUrl(url) {
  if (url.origin !== self.location.origin) return false;
  if (url.pathname === "/") return true;
  if (/^\/_expo\/static\/[a-zA-Z0-9/_.,@+-]+$/.test(url.pathname)) return true;
  return /^\/(offline-sw-core\.js|manifest(?:-support)?\.webmanifest|favicon\.ico|apple-touch-icon\.png|icon-(?:192|512)(?:-maskable)?\.png)$/.test(url.pathname);
}

// Files whose name carries a content hash never change: serve them from the
// device without waiting for the network.
function isHashedAssetUrl(url) {
  if (url.origin !== self.location.origin) return false;
  if (!/^\/(_expo\/static|assets)\//.test(url.pathname)) return false;
  return /[.-][0-9a-f]{32}\.[a-z0-9]+$/i.test(url.pathname);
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
      const cachedShell = async () => {
        const cache = await caches.open(STATIC_CACHE);
        return cache.match(new URL("/", self.location.origin).href);
      };
      const network = (async () => {
        const response = await fetch(request, { cache: "no-store" });
        if (response.ok && url.pathname === "/") await storeShellResponse("/", response);
        return response;
      })();
      // Keep downloading the current page even if the stored one is shown first.
      event.waitUntil(network.catch(() => {}));
      let timer;
      try {
        // A very weak connection must not keep the screen blank: after a few
        // seconds the stored page opens while the network answer is awaited.
        const slow = new Promise((resolve) => {
          timer = setTimeout(resolve, NAVIGATION_WAIT_MS);
        });
        const first = await Promise.race([network, slow]);
        if (first) return first;
        return (await cachedShell()) || await network;
      } catch {
        const shell = await cachedShell();
        if (shell) return shell;
        return new Response(
          "<!doctype html><html lang=\"fr\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>Connexion nécessaire</title><body><main><h1>Connexion nécessaire</h1><p>Cette page n’a pas encore été chargée. Connectez-vous à Internet puis réessayez.</p></main></body></html>",
          { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } },
        );
      } finally {
        clearTimeout(timer);
      }
    })());
    return;
  }

  if (isHashedAssetUrl(url)) {
    event.respondWith((async () => {
      const cache = await caches.open(STATIC_CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      try {
        const response = await fetch(request);
        // A missing file is answered with the HTML page: never keep that.
        if (!/text\/html/i.test(response.headers.get("content-type") || "")) {
          await storeShellResponse(request, response);
        }
        return response;
      } catch {
        return new Response("", { status: 504, statusText: "Network error" });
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

if (!self.__SPV_NOTIFICATION_CLICK_BOUND__) {
  self.__SPV_NOTIFICATION_CLICK_BOUND__ = true;
  self.addEventListener("notificationclose", (event) => {
    const data = event.notification.data || {};
    if (data.kind !== "chat" || !data.conversation_id || !data.message_id) return;
    event.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      for (const win of wins) {
        win.postMessage({
          type: "SPV_CHAT_NOTIFICATION_DISMISSED",
          conversation_id: data.conversation_id,
          message_id: data.message_id,
        });
      }
    }));
  });
  self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const data = event.notification.data || {};
    if (data.kind === "chat" && event.action === "unread" && data.conversation_id) {
      event.waitUntil((async () => {
        try {
          const response = await fetch(`/api/messenger/conversations/${encodeURIComponent(data.conversation_id)}/unread`, {
            method: "POST", credentials: "include",
            headers: { "Content-Type": "application/json" }, body: "{}",
          });
          if (response.ok) return;
        } catch {}
        await clients.openWindow(`/messenger?conversation=${encodeURIComponent(data.conversation_id)}&notificationAction=unread`);
      })());
      return;
    }
    const url = (data && data.url) || "/messenger";
    let target;
    try {
      target = new URL(url, self.location.origin);
      if (target.origin !== self.location.origin) return;
      if (data.kind === "chat" && event.action === "reply") target.searchParams.set("notificationAction", "reply");
    } catch { return; }
    event.waitUntil(
      clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
        for (const w of wins) {
          if (w.url === target.href && "focus" in w) return w.focus();
        }
        for (const w of wins) {
          if (w.url.startsWith(self.location.origin) && "focus" in w) {
            if ("navigate" in w) {
              return w.navigate(target.href).then(() => w.focus()).catch(() => w.focus());
            }
            return w.focus();
          }
        }
        if (clients.openWindow) return clients.openWindow(target.href);
      })
    );
  });
}
