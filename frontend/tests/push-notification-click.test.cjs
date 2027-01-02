const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const coreSource = fs.readFileSync(path.join(root, "public/offline-sw-core.js"), "utf8");
const messagingSource = fs.readFileSync(path.join(root, "public/firebase-messaging-sw.js"), "utf8");

function makeWorker() {
  const listeners = {};
  const opened = [];
  const shown = [];
  const windows = [];
  let backgroundHandler;
  const self = {
    location: { origin: "https://app.example.test" },
    __SPV_NOTIFICATION_CLICK_BOUND__: false,
    registration: {
      showNotification: async (title, options) => shown.push({ title, options }),
    },
    addEventListener: (name, callback) => { listeners[name] = callback; },
    skipWaiting: async () => {},
    clients: null,
  };
  const clients = {
    matchAll: async () => windows,
    openWindow: async (url) => { opened.push(url); return { url }; },
    claim: async () => {},
  };
  self.clients = clients;
  const context = vm.createContext({
    URL,
    Promise,
    Request,
    Response,
    fetch: async () => new Response("", { status: 200 }),
    caches: { keys: async () => [], open: async () => ({}) },
    setTimeout,
    clearTimeout,
    self,
    clients,
    firebase: {
      initializeApp: () => {},
      messaging: () => ({ onBackgroundMessage: (callback) => { backgroundHandler = callback; } }),
    },
    importScripts: (...urls) => {
      if (urls.includes("/offline-sw-core.js")) vm.runInContext(coreSource, context);
    },
  });
  vm.runInContext(messagingSource, context);

  return {
    listeners, opened, shown, windows,
    async show(payload) { await backgroundHandler(payload); },
    async click(data) {
      let completion;
      const event = {
        notification: { data, close() {} },
        waitUntil(promise) { completion = promise; },
      };
      listeners.notificationclick(event);
      await completion;
    },
  };
}

test("background content push keeps the direct link and opens it from a closed site", async () => {
  const worker = makeWorker();
  const link = "/community?announcement_id=announcement-42";
  await worker.show({
    notification: { title: "Nouvelle annonce", body: "À lire" },
    data: { kind: "official_announcement", link },
  });

  assert.equal(worker.shown.length, 1);
  assert.equal(worker.shown[0].options.data.url, link);
  await worker.click(worker.shown[0].options.data);
  assert.deepEqual(worker.opened, ["https://app.example.test/community?announcement_id=announcement-42"]);
});

test("clicking a push navigates an already-open site to the exact item", async () => {
  const worker = makeWorker();
  let focused = false;
  const existing = {
    url: "https://app.example.test/dashboard",
    async navigate(url) { this.url = url; return this; },
    async focus() { focused = true; },
  };
  worker.windows.push(existing);

  await worker.click({ url: "/ads?ad_id=ad-7", kind: "ad_published", ad_id: "ad-7" });

  assert.equal(existing.url, "https://app.example.test/ads?ad_id=ad-7");
  assert.equal(focused, true);
  assert.deepEqual(worker.opened, []);
});

test("a special task option push keeps its destination query", async () => {
  const worker = makeWorker();
  await worker.click({
    url: "/special-task-create?option=video",
    kind: "special_task_option",
    action_type: "video",
  });
  assert.deepEqual(worker.opened, [
    "https://app.example.test/special-task-create?option=video",
  ]);
});

test("a special task push opens and highlights its task id", async () => {
  const worker = makeWorker();
  await worker.click({
    url: "/tasks-more?task=task-19",
    kind: "special_task_new",
    task_id: "task-19",
  });
  assert.deepEqual(worker.opened, [
    "https://app.example.test/tasks-more?task=task-19",
  ]);
});
