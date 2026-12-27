const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require(require.resolve("typescript", { paths: [path.join(__dirname, "..")] }));

function load(file) {
  const source = fs.readFileSync(path.join(__dirname, "../src", file), "utf8");
  const mod = { exports: {} };
  new Function("exports", "module", ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText)(mod.exports, mod);
  return mod.exports;
}
const { syncHistory, mergeRecent } = load("messenger/historySync.ts");
const { connectionNotice } = load("connectionNotice.ts");
const { swipeDismisses } = load("swipeToDismiss.ts");

const msg = (n) => ({ id: `m${String(n).padStart(4, "0")}`, created_at: new Date(1e12 + n * 1000).toISOString() });
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => msg(a + i));
const server = (all, calls = [], failFrom = 99) => async (before) => {
  calls.push(before);
  if (calls.length >= failFrom) throw new Error("offline");
  const rows = before ? all.filter((m) => m.id < before) : all;
  return { items: rows.slice(-50), has_more: rows.length > 50 };
};
const ids = (rows) => rows.map((m) => m.id);

test("a longer local history is confirmed, never cut to one page", async () => {
  const calls = [];
  const result = await syncHistory(range(1, 120), server(range(1, 125), calls));
  assert.equal(calls.length, 3);
  assert.deepEqual(ids(result.items), ids(range(1, 125)));
});

test("a connection lost half way keeps the older local messages", async () => {
  const result = await syncHistory(range(1, 120), server(range(1, 122), [], 2));
  assert.deepEqual(ids(result.items), ids(range(1, 122)));
});

test("messages deleted on the server leave the device", async () => {
  const all = range(1, 80).filter((m) => m.id !== "m0010");
  const result = await syncHistory(range(1, 80), server(all));
  assert.deepEqual(ids(result.items), ids(all));
  assert.deepEqual((await syncHistory(range(1, 5), server([]))).items, []);
});

test("a preloaded page never creates a hole", () => {
  assert.equal(mergeRecent(range(1, 100), range(80, 129), true).length, 129);
  assert.deepEqual(ids(mergeRecent(range(1, 10), range(200, 249), true)), ids(range(200, 249)));
});

test("connection notices follow changes only", () => {
  assert.equal(connectionNotice("online", "online"), null);
  assert.equal(connectionNotice("online", "weak"), "weak");
  assert.equal(connectionNotice("weak", "weak"), null);
  assert.equal(connectionNotice("weak", "offline"), "offline");
  assert.equal(connectionNotice("offline", "online"), "restored");
});

test("a banner closes on a swipe up, left or right only", () => {
  assert.equal(swipeDismisses(0, -60), "up");
  assert.equal(swipeDismisses(-90, 5), "left");
  assert.equal(swipeDismisses(90, -5), "right");
  assert.equal(swipeDismisses(0, 80), null);
  assert.equal(swipeDismisses(5, -5), null);
});
