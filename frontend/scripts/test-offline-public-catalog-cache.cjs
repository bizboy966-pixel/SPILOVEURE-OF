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
  async removeItem(key) {
    stored.delete(key);
    return true;
  },
};
const source = fs.readFileSync(path.join(__dirname, "../src/media/publicCatalogCache.ts"), "utf8");
const javascript = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const compiledModule = { exports: {} };
const context = vm.createContext({
  exports: compiledModule.exports,
  module: compiledModule,
  process: { env: {} },
  console,
  Date,
  JSON,
  String,
  Set,
  Map,
  Promise,
  require(name) {
    if (name === "expo-image") return { Image: { prefetch: async () => true } };
    if (name === "react-native") return { Platform: { OS: "web" } };
    if (name === "@/src/api") return { resolveMediaUrl: (url) => url };
    if (name === "@/src/utils/storage") return { storage };
    throw new Error(`Unexpected import: ${name}`);
  },
});
vm.runInContext(javascript, context);

(async () => {
  const cache = compiledModule.exports;
  cache.rememberOfflineCatalogOwner("account-one");
  assert.equal(await cache.getOfflineCatalogOwner(), "account-one");
  cache.setPublicCatalog("account-one", "formations", [{
    id: "formation-1",
    title: "Formation publique",
    description: "Texte public",
    image_url: "/cover.jpg",
    balance: 9000,
    created_by: "admin@example.test",
  }]);
  await new Promise((resolve) => setTimeout(resolve, 0));

  const own = await cache.getStoredPublicCatalog("account-one", "formations");
  assert.equal(own[0].title, "Formation publique");
  assert.deepEqual(Object.keys(own[0]).sort(), ["description", "id", "image_url", "title"]);
  assert.equal(await cache.getStoredPublicCatalog("account-two", "formations"), null);

  cache.setPublicCatalog("account-one", "ebooks", [{
    id: "ebook-1",
    title: "E-book public",
    pdf_url: "/book.pdf",
    wallet_address: "private",
  }]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const ebook = await cache.getStoredPublicCatalog("account-one", "ebooks");
  assert.deepEqual(Object.keys(ebook[0]).sort(), ["id", "pdf_url", "title"]);
  await cache.clearOfflineCatalogOwner();
  assert.equal(await cache.getOfflineCatalogOwner(), null, "sign-out must remove the offline account pointer");
  console.log("Offline public catalog cache tests passed.");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
