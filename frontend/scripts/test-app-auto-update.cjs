const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "src/appUpdate.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const moduleBox = { exports: {} };
vm.runInNewContext(compiled, {
  module: moduleBox,
  exports: moduleBox.exports,
  Promise,
  Boolean,
  String,
});
const updates = moduleBox.exports;

(async () => {
  assert.equal(updates.isNewBuildAvailable("build-a", "build-b"), true);
  assert.equal(updates.isNewBuildAvailable("build-a", "build-a"), false);
  assert.equal(updates.isNewBuildAvailable("", "build-b"), false);
  assert.equal(updates.isNewBuildAvailable("build-a", null), false);

  let request;
  const buildId = await updates.fetchPublishedBuildId(async (url, options) => {
    request = { url, options };
    return { ok: true, json: async () => ({ build_id: "build-b" }) };
  });
  assert.equal(buildId, "build-b");
  assert.equal(request.url, "/build-info.json");
  assert.equal(request.options.cache, "no-store");
  assert.equal(request.options.credentials, "same-origin");

  assert.equal(await updates.fetchPublishedBuildId(async () => ({
    ok: false,
    json: async () => ({ build_id: "ignored" }),
  })), null);
  assert.equal(await updates.fetchPublishedBuildId(async () => {
    throw new Error("offline");
  }), null);

  const dockerfile = fs.readFileSync(path.join(root, "../deploy/hostinger/web.Dockerfile"), "utf8");
  const caddyfile = fs.readFileSync(path.join(root, "../deploy/hostinger/Caddyfile"), "utf8");
  const layout = fs.readFileSync(path.join(root, "app/_layout.tsx"), "utf8");
  assert.match(dockerfile, /EXPO_PUBLIC_BUILD_ID/);
  assert.match(dockerfile, /build-info\.json/);
  assert.match(caddyfile, /build-info\.json/);
  assert.match(caddyfile, /no-store/);
  assert.match(layout, /window\.addEventListener\("pageshow"/);
  assert.match(layout, /document\.addEventListener\("visibilitychange"/);
  assert.match(layout, /window\.location\.reload\(\)/);

  console.log("App auto-update tests passed.");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
