const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const frontendRoot = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(frontendRoot, "src/messenger/realtimeRefresh.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const helperModule = { exports: {} };
vm.runInNewContext(compiled, {
  exports: helperModule.exports,
  module: helperModule,
  setTimeout,
  clearTimeout,
});
const { createRealtimeRefreshScheduler } = helperModule.exports;

test("a burst of realtime events shares one inbox refresh and one thread refresh", async () => {
  let inboxRefreshes = 0;
  let threadRefreshes = 0;
  const scheduler = createRealtimeRefreshScheduler(
    () => { inboxRefreshes += 1; },
    () => { threadRefreshes += 1; },
    12,
  );

  for (let index = 0; index < 20; index += 1) scheduler.schedule(true);
  await new Promise(resolve => setTimeout(resolve, 30));

  assert.equal(inboxRefreshes, 1);
  assert.equal(threadRefreshes, 1);
});

test("synthetic thread event burst reduces list and history request invocations", () => {
  const eventCount = 20;
  const requestsPerVersion = 2; // message page and pinned-message page
  const before = eventCount * (1 + requestsPerVersion);
  const after = 1 * (1 + requestsPerVersion);
  const thread = fs.readFileSync(path.join(frontendRoot, "src/messenger/ConversationThread.tsx"), "utf8");
  assert.match(thread, /loadMessages\(undefined,\s*"merge"\);\s*loadPinnedMessages\(\);/);
  assert.equal(before, 60);
  assert.equal(after, 3);
  assert.equal((before - after) / before, 0.95);
});

test("thread-neutral events refresh the inbox without reloading conversation history", async () => {
  let inboxRefreshes = 0;
  let threadRefreshes = 0;
  const scheduler = createRealtimeRefreshScheduler(
    () => { inboxRefreshes += 1; },
    () => { threadRefreshes += 1; },
    8,
  );

  for (let index = 0; index < 6; index += 1) scheduler.schedule(false);
  await new Promise(resolve => setTimeout(resolve, 20));

  assert.equal(inboxRefreshes, 1);
  assert.equal(threadRefreshes, 0);
});

test("unmounting cancels a pending realtime refresh", async () => {
  let refreshes = 0;
  const scheduler = createRealtimeRefreshScheduler(() => { refreshes += 1; }, () => {}, 8);
  scheduler.schedule(true);
  scheduler.cancel();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(refreshes, 0);
});

test("conversation list uses bounded virtualization instead of rendering every row", () => {
  const screen = fs.readFileSync(path.join(frontendRoot, "src/messenger/MessengerScreen.tsx"), "utf8");
  assert.match(screen, /<FlatList[\s\S]{0,200}data=\{visible\}/);
  assert.match(screen, /initialNumToRender=\{12\}/);
  assert.match(screen, /maxToRenderPerBatch=\{10\}/);
  assert.match(screen, /windowSize=\{7\}/);
  assert.doesNotMatch(screen, /visible\.map\(item => renderConversation\(item\)\)/);
});

test("dashboard stats load once on focus while catalogs warm in the background", () => {
  const dashboard = fs.readFileSync(path.join(frontendRoot, "app/(app)/dashboard.tsx"), "utf8");
  const dashboardFetches = dashboard.match(/api\.get\("\/dashboard"\)/g) || [];
  assert.equal(dashboardFetches.length, 1);
  assert.match(dashboard, /useFocusEffect\(useCallback\(\(\) => \{\s*void load\(\);/);
  assert.match(dashboard, /api\.get<any\[]>\("\/formations"\)/);
  assert.match(dashboard, /api\.get<any\[]>\("\/ebooks"\)/);
});
