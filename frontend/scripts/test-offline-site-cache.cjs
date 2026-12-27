const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const origin = "https://app.test";
const listeners = new Map();
const cacheStores = new Map();
let online = true;
let shellVersion = "shell-v1";
let fetchCount = 0;
const fetchRequests = [];

class MemoryCache {
  constructor() { this.entries = new Map(); }
  async put(request, response) {
    const key = typeof request === "string" ? new URL(request, origin).href : request.url;
    this.entries.set(key, response.clone());
  }
  async match(request) {
    const key = typeof request === "string" ? new URL(request, origin).href : request.url;
    return this.entries.get(key)?.clone();
  }
  async keys() {
    return Array.from(this.entries.keys()).map((url) => new Request(url));
  }
  async delete(request) {
    const key = typeof request === "string" ? new URL(request, origin).href : request.url;
    return this.entries.delete(key);
  }
}

const caches = {
  async open(name) {
    if (!cacheStores.has(name)) cacheStores.set(name, new MemoryCache());
    return cacheStores.get(name);
  },
  async keys() { return Array.from(cacheStores.keys()); },
  async delete(name) { return cacheStores.delete(name); },
};

const self = {
  location: { origin },
  clients: { claim: async () => {} },
  skipWaiting: async () => {},
  addEventListener(name, listener) {
    const list = listeners.get(name) || [];
    list.push(listener);
    listeners.set(name, list);
  },
};

let stalled = false;

async function networkFetch(input, init = {}) {
  fetchCount += 1;
  if (stalled) await new Promise((resolve) => setTimeout(resolve, 200));
  if (!online) throw new Error("offline");
  const url = new URL(typeof input === "string" ? input : input.url, origin);
  fetchRequests.push({ pathname: url.pathname, cache: init.cache });
  const text = url.pathname === "/" ? shellVersion : `asset:${url.pathname}`;
  return new Response(text, {
    status: 200,
    headers: { "content-length": String(Buffer.byteLength(text)), "content-type": "text/plain" },
  });
}

const context = vm.createContext({
  self, caches, fetch: networkFetch, Request, Response, URL, Promise, Number, Array,
  String, RegExp, Math, Buffer, Error, clearTimeout,
  // The navigation waiting time is shortened for the slow-network check.
  setTimeout: (callback) => setTimeout(callback, 20),
});
const runtimePath = path.join(__dirname, "../public/offline-sw-core.js");
vm.runInContext(fs.readFileSync(runtimePath, "utf8"), context);

async function dispatch(name, event) {
  for (const listener of listeners.get(name) || []) listener(event);
  await Promise.all(event.waiters || []);
  return event.responsePromise ? await event.responsePromise : undefined;
}

function serviceEvent(request) {
  const event = { request, waiters: [], waitUntil(promise) { this.waiters.push(promise); } };
  event.respondWith = (promise) => { event.responsePromise = promise; };
  return event;
}

function navigationRequest(url) {
  return { url, method: "GET", mode: "navigate" };
}

(async () => {
  cacheStores.set("spiloveure-offline-static-v1", new MemoryCache());
  cacheStores.set("spiloveure-shell-old", new MemoryCache());
  cacheStores.set("spiloveure-chat-user-1", new MemoryCache());
  await dispatch("install", { waiters: [], waitUntil(p) { this.waiters.push(p); } });
  await dispatch("activate", { waiters: [], waitUntil(p) { this.waiters.push(p); } });
  assert(!cacheStores.has("spiloveure-offline-static-v1"), "old offline cache should be removed on update");
  assert(!cacheStores.has("spiloveure-shell-old"), "previous full shell downloads should be removed");
  assert(cacheStores.has("spiloveure-chat-user-1"), "Chat's separate offline cache must be preserved");

  const root = await (await caches.open("spiloveure-offline-static-v2")).match(`${origin}/`);
  assert.equal(await root.text(), "shell-v1", "first visit should save the current app shell");

  online = false;
  let response = await dispatch("fetch", serviceEvent(navigationRequest(`${origin}/account/history`)));
  assert.equal(response.status, 200, "an unvisited app route should reopen the cached shell");
  assert.equal(await response.text(), "shell-v1");

  response = await dispatch("fetch", serviceEvent(new Request(`${origin}/api/withdrawals`, { mode: "cors" })));
  assert.equal(response, undefined, "private/financial API requests must bypass the global cache");

  online = true;
  const progressMessages = [];
  const messageEvent = {
    origin,
    data: { type: "CACHE_URLS", requestId: "warm-shell", urls: [
      `${origin}/`, `${origin}/api/wallet`, "https://other.test/_expo/static/private.js",
    ] },
    source: { postMessage(message) { progressMessages.push(message); } },
    waiters: [],
    waitUntil(promise) { this.waiters.push(promise); },
  };
  await dispatch("message", messageEvent);
  assert.equal(progressMessages.at(-1).type, "CACHE_DONE");
  assert(progressMessages.some((message) => message.type === "CACHE_PROGRESS" && message.url === `${origin}/`));
  assert.equal(await (await caches.open("spiloveure-offline-static-v2")).match(`${origin}/api/wallet`), undefined);

  online = false;
  response = await dispatch("fetch", serviceEvent(navigationRequest(`${origin}/new-route`)));
  assert.equal(response.status, 200, "known shell should serve app routes offline");
  await (await caches.open("spiloveure-offline-static-v2")).delete(`${origin}/`);
  response = await dispatch("fetch", serviceEvent(navigationRequest(`${origin}/first-visit`)));
  assert.equal(response.status, 503, "missing shell must clearly require a connection");
  assert.match(await response.text(), /Connexion nécessaire/);

  online = true;
  shellVersion = "shell-v2";
  await dispatch("fetch", serviceEvent(navigationRequest(`${origin}/`)));
  assert(
    fetchRequests.some((request) => request.pathname === "/" && request.cache === "no-store"),
    "online app navigation should bypass the browser HTTP cache",
  );
  await dispatch("fetch", serviceEvent(new Request(`${origin}/_expo/static/js/web/app.js`)));
  assert(
    fetchRequests.some((request) => request.pathname === "/_expo/static/js/web/app.js" && request.cache === "no-store"),
    "online app bundles should bypass the browser HTTP cache",
  );
  const hashed = `${origin}/_expo/static/js/web/entry-${"a".repeat(32)}.js`;
  await dispatch("fetch", serviceEvent(new Request(hashed)));
  const before = fetchCount;
  response = await dispatch("fetch", serviceEvent(new Request(hashed)));
  assert.equal(response.status, 200);
  assert.equal(fetchCount, before, "a hashed bundle must not be downloaded twice");

  online = false;
  response = await dispatch("fetch", serviceEvent(navigationRequest(`${origin}/another-route`)));
  assert.equal(await response.text(), "shell-v2", "a network visit should replace the old shell");

  online = true;
  for (let i = 0; i < 165; i += 1) {
    await dispatch("fetch", serviceEvent(new Request(`${origin}/_expo/static/assets/item-${i}.js`)));
  }
  const assetCache = await caches.open("spiloveure-offline-static-v2");
  assert((await assetCache.keys()).length <= 160, "static cache must remain bounded");

  // A network too slow to answer opens the stored page instead of staying blank.
  await dispatch("fetch", serviceEvent(navigationRequest(`${origin}/`)));
  shellVersion = "shell-v3";
  stalled = true;
  response = await dispatch("fetch", serviceEvent(navigationRequest(`${origin}/dashboard`)));
  assert.equal(await response.text(), "shell-v2");
  stalled = false;

  console.log("Offline service worker tests passed.");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
