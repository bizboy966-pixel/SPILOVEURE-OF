const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const frontendRoot = path.join(__dirname, "..");
const stored = new Map();
let failWrites = false;
const storage = {
  async getItem(key, fallback) {
    const raw = stored.get(key);
    return raw === undefined ? fallback : JSON.parse(raw);
  },
  async setItem(key, value) {
    if (failWrites) return false;
    stored.set(key, JSON.stringify(value));
    return true;
  },
};
const source = fs.readFileSync(path.join(frontendRoot, "src/messenger/chatFolders.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const folderModule = { exports: {} };
vm.runInNewContext(compiled, {
  exports: folderModule.exports,
  module: folderModule,
  require(name) {
    if (name === "@/src/utils/storage") return { storage };
    throw new Error(`Unexpected import: ${name}`);
  },
});
const folders = folderModule.exports;

test("folder data is sanitized and limited to one of each recommendation", () => {
  const parsed = folders.parseChatFolders([
    { id: " unread ", name: " Non lus ", type: "unread", conversationIds: [] },
    { id: "unread-duplicate", name: "Encore non lus", type: "unread", conversationIds: [] },
    { id: "custom-1", name: "Famille", type: "custom", conversationIds: ["a", "a", ""] },
    { id: "custom-1", name: "Doublon", type: "custom", conversationIds: [] },
    { id: "", name: "Invalide", type: "custom", conversationIds: [] },
  ]);
  assert.equal(JSON.stringify(parsed), JSON.stringify([
    { id: "unread", name: "Non lus", type: "unread", conversationIds: [] },
    { id: "custom-1", name: "Famille", type: "custom", conversationIds: ["a"] },
  ]));
});

test("folder matching respects unread, personal, custom, and archived rules", () => {
  const activePrivate = { id: "private-1", kind: "private", unread: 1, archived: false, is_saved: false };
  const saved = { ...activePrivate, id: "saved-1", is_saved: true };
  const group = { id: "group-1", kind: "group", unread: 0, archived: false, is_saved: false };
  const archivedUnread = { ...activePrivate, id: "archived-1", archived: true };

  assert.equal(folders.matchesChatFolder({ id: "unread", name: "Non lus", type: "unread", conversationIds: [] }, activePrivate), true);
  assert.equal(folders.matchesChatFolder({ id: "unread", name: "Non lus", type: "unread", conversationIds: [] }, group), false);
  assert.equal(folders.matchesChatFolder({ id: "personal", name: "Personnel", type: "personal", conversationIds: [] }, activePrivate), true);
  assert.equal(folders.matchesChatFolder({ id: "personal", name: "Personnel", type: "personal", conversationIds: [] }, saved), false);
  assert.equal(folders.matchesChatFolder({ id: "custom", name: "Travail", type: "custom", conversationIds: ["group-1"] }, group), true);
  assert.equal(folders.matchesChatFolder({ id: "custom", name: "Travail", type: "custom", conversationIds: ["archived-1"] }, archivedUnread), false);
});

test("folders persist per account and notify current subscribers", async () => {
  const current = [];
  const unsubscribe = folders.subscribeToChatFolders("account-a", value => current.push(value));
  const selected = [{ id: "folder-1", name: "Travail", type: "custom", conversationIds: ["c1"] }];
  await folders.saveChatFolders("account-a", selected);
  await folders.saveChatFolders("account-b", [{ id: "folder-2", name: "Famille", type: "custom", conversationIds: ["c2"] }]);

  assert.equal(JSON.stringify(await folders.loadChatFolders("account-a")), JSON.stringify(selected));
  assert.equal((await folders.loadChatFolders("account-b"))[0].id, "folder-2");
  assert.equal(current.length, 1);
  unsubscribe();
  await folders.saveChatFolders("account-a", []);
  assert.equal(current.length, 1);
});

test("a failed local save is surfaced instead of reported as successful", async () => {
  failWrites = true;
  await assert.rejects(
    folders.saveChatFolders("account-a", [{ id: "folder-3", name: "Amis", type: "custom", conversationIds: [] }]),
    /enregistrement des dossiers a échoué/i,
  );
  failWrites = false;
});
