const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const vm = require("node:vm");

const stored = new Map();
const storage = {
  async getItem(key, fallback) {
    if (!stored.has(key)) return fallback;
    try { return JSON.parse(stored.get(key)); } catch { return fallback; }
  },
  async setItem(key, value) {
    stored.set(key, JSON.stringify(value));
    return true;
  },
};
let network = async () => new Response(JSON.stringify({ countries: ["TG"] }), { status: 200 });
const browserWindow = {
  location: {
    hostname: "spiloveure.org",
    origin: "https://spiloveure.org",
  },
};
const source = fs.readFileSync(path.join(__dirname, "../src/api.ts"), "utf8");
const javascript = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const compiledModule = { exports: {} };
const context = vm.createContext({
  exports: compiledModule.exports,
  module: compiledModule,
  process: { env: { EXPO_PUBLIC_BACKEND_URL: "https://spiloveure.org" } },
  console,
  Date,
  JSON,
  String,
  Set,
  Promise,
  fetch: (...args) => network(...args),
  Response,
  window: browserWindow,
  require(name) {
    if (name === "@/src/utils/storage") return { storage };
    if (name === "@/src/testBuildSafety") return { assertIsolatedTestRequest() {} };
    if (name === "@/src/adminConsoleHost") {
      return { isAdminConsoleHost: host => host === "adminbiz.spiloveure.org" };
    }
    if (name === "@/src/siteSubdomainRouting") {
      return {
        getUserSubdomainDestination: host => ({
          "chat.spiloveure.org": "/messenger",
          "retrait.spiloveure.org": "/(app)/withdrawal",
        })[String(host || "").toLowerCase().replace(/\.$/, "")] || null,
      };
    }
    if (name === "react-native") return { Platform: { OS: "web" } };
    if (name === "./multipartUpload") return { sendMultipartUpload: async () => { throw new Error("Not used by this test"); } };
    throw new Error(`Unexpected import: ${name}`);
  },
});
vm.runInContext(javascript, context);

(async () => {
  const api = compiledModule.exports.api;
  const getApiBaseUrl = compiledModule.exports.getApiBaseUrl;
  assert.equal(getApiBaseUrl(), "https://spiloveure.org");
  browserWindow.location.hostname = "adminbiz.spiloveure.org";
  browserWindow.location.origin = "https://adminbiz.spiloveure.org";
  assert.equal(getApiBaseUrl(), "https://adminbiz.spiloveure.org");
  browserWindow.location.hostname = "chat.spiloveure.org";
  browserWindow.location.origin = "https://chat.spiloveure.org";
  assert.equal(getApiBaseUrl(), "https://chat.spiloveure.org");
  browserWindow.location.hostname = "retrait.spiloveure.org";
  browserWindow.location.origin = "https://retrait.spiloveure.org";
  assert.equal(getApiBaseUrl(), "https://retrait.spiloveure.org");
  browserWindow.location.hostname = "spiloveure.org";
  browserWindow.location.origin = "https://spiloveure.org";

  const first = await api.get("/config", { auth: false });
  assert.deepEqual(first, { countries: ["TG"] });

  network = async () => { throw new TypeError("offline"); };
  const stalePublicData = await api.get("/config", { auth: false });
  assert.deepEqual(stalePublicData, { countries: ["TG"] }, "allowlisted public data should work offline");

  await assert.rejects(api.get("/config"), "authenticated reads must not use the public cache");
  await assert.rejects(api.get("/wallet", { auth: false }), "private data must not use the public cache");
  await assert.rejects(api.get("/features", { auth: false }), "uncached public data must still require a connection");

  network = async () => new Response(JSON.stringify({ detail: "Unauthorized" }), { status: 401 });
  await assert.rejects(
    api.get("/config", { auth: false }),
    (error) => error?.status === 401,
    "an HTTP error must not be hidden by stale data",
  );
  console.log("Offline public API cache tests passed.");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
