const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const frontendRoot = path.join(__dirname, "..");
const stored = new Map();
const storage = {
  async getItem(key, fallback) {
    const raw = stored.get(key);
    return raw === undefined ? fallback : JSON.parse(raw);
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
const source = fs.readFileSync(path.join(frontendRoot, "src/messenger/offlineCache.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const helperModule = { exports: {} };
vm.runInNewContext(compiled, {
  exports: helperModule.exports,
  module: helperModule,
  require(name) {
    if (name === "@/src/utils/storage") return { storage };
    if (name === "./mediaCache") return { clearPersistentMediaCache: async () => {} };
    throw new Error(`Unexpected import: ${name}`);
  },
  Date,
  JSON,
  Promise,
  Set,
  encodeURIComponent,
});
const cache = helperModule.exports;

const message = (overrides = {}) => ({
  id: "message-1",
  conversation_id: "conversation-1",
  sender_id: "sender-1",
  sender_name: "Membre",
  text: "Texte conservé",
  created_at: new Date().toISOString(),
  deleted: false,
  attachments: [],
  reactions: {},
  pinned: false,
  read_by: [],
  ...overrides,
});

test("local history keeps text but never stores private attachment URLs or one-time content", () => {
  const withMedia = message({
    attachments: [{ id: "private-file", name: "photo.jpg", mime: "image/jpeg", size: 12, url: "https://private.example/signed" }],
  });
  const safe = cache.cacheableMessage(withMedia);
  assert.equal(safe.text, "Texte conservé");
  assert.deepEqual(Array.from(safe.attachments), []);
  assert.equal(safe.offline_attachments, true);
  assert.equal(JSON.stringify(safe).includes("private.example"), false);

  const oneTime = message({
    attachments: [{ id: "one-time", name: "vocal.ogg", mime: "audio/ogg", size: 4, url: "private", view_once: true }],
  });
  assert.equal(cache.cacheableMessage(oneTime), null);
  assert.equal(cache.cacheableMessage(message({ expires_at: "2000-01-01T00:00:00Z" })), null);
});

test("conversation snapshots strip profile and conversation media URLs", () => {
  const [safe] = cache.cacheableConversations([{
    id: "conversation-1",
    photo: "https://private.example/group-photo",
    member_profiles: [{ id: "member-1", username: "membre", avatar: "https://private.example/avatar" }],
    last_message: message({
      attachments: [{ id: "f", name: "doc.pdf", mime: "application/pdf", size: 1, url: "https://private.example/doc" }],
    }),
  }]);
  assert.equal(safe.photo, "");
  assert.equal(safe.member_profiles[0].avatar, "");
  assert.deepEqual(Array.from(safe.last_message.attachments), []);
  assert.equal(JSON.stringify(safe).includes("private.example"), false);
});

test("message history and outgoing retries are isolated by Chat account", async () => {
  const sent = message({ id: "pending:stable-id", client_id: "stable-id", sender_id: "account-a" });
  await cache.saveCachedMessages("account-a", "conversation-1", [sent]);
  await cache.saveCachedMessages("account-b", "conversation-1", [message({ text: "Autre compte" })]);
  assert.equal((await cache.getCachedMessages("account-a", "conversation-1"))[0].text, "Texte conservé");
  assert.equal((await cache.getCachedMessages("account-b", "conversation-1"))[0].text, "Autre compte");

  const queued = {
    message: { ...sent, attachments: [], offline_attachments: true },
    payload: { text: "Texte conservé", client_id: "stable-id", attachments: [{ id: "private-file" }] },
    queued_at: Date.now(),
    retryable: true,
  };
  await cache.saveQueuedMessage("account-a", queued);
  await cache.saveQueuedMessage("account-a", { ...queued, error: "Réponse interrompue." });
  assert.equal((await cache.getQueuedMessages("account-a", "conversation-1")).length, 1);
  assert.equal((await cache.getQueuedMessages("account-a"))[0].payload.client_id, "stable-id");
  assert.equal(JSON.stringify((await cache.getQueuedMessages("account-a"))[0]).includes("private.example"), false);
  assert.equal((await cache.getQueuedMessages("account-b")).length, 0);
  await cache.removeQueuedMessage("account-a", "stable-id");
  assert.equal((await cache.getQueuedMessages("account-a")).length, 0);
});

test("session revocation clears cached data until a new Chat session is verified", async () => {
  await cache.saveCachedMessages("revoked-account", "conversation-1", [message()]);
  await cache.addPendingRead("revoked-account", "conversation-1");
  await cache.clearChatOfflineCache("revoked-account");
  assert.equal(await cache.getCachedMessages("revoked-account", "conversation-1"), null);
  assert.deepEqual(Array.from(await cache.getPendingReads("revoked-account")), []);

  await cache.activateChatOfflineCache("revoked-account");
  assert.equal(await cache.getCachedMessages("revoked-account", "conversation-1"), null);
});

test("web and mobile use persistent JSON storage, and retries keep the server idempotency contract", () => {
  for (const file of ["src/utils/storage/index.ts", "src/utils/storage/index.web.ts"]) {
    const source = fs.readFileSync(path.join(frontendRoot, file), "utf8");
    assert.match(source, /AsyncStorage\.setItem\(key, JSON\.stringify\(value\)\)/);
    assert.match(source, /AsyncStorage\.getItem\(key\)/);
  }
  const core = fs.readFileSync(path.join(frontendRoot, "../backend/messenger_core.py"), "utf8");
  const backend = fs.readFileSync(path.join(frontendRoot, "../backend/messenger.py"), "utf8");
  const thread = fs.readFileSync(path.join(frontendRoot, "src/messenger/ConversationThread.tsx"), "utf8");
  assert.match(core, /\[\("conversation_id", 1\), \("sender_id", 1\), \("client_id", 1\)\], unique=True/);
  assert.match(backend, /previous = await db\.spv_messages\.find_one\(key\)[\s\S]{0,120}if previous:\s+return clean\(previous\)/);
  assert.match(thread, /payload:\s*\{[\s\S]{0,100}client_id/);
});

test("conversation cache loads before the network and unread state updates locally", () => {
  const thread = fs.readFileSync(path.join(frontendRoot, "src/messenger/ConversationThread.tsx"), "utf8");
  const conversationHook = fs.readFileSync(path.join(frontendRoot, "src/messenger/useConversations.ts"), "utf8");
  const screen = fs.readFileSync(path.join(frontendRoot, "src/messenger/MessengerScreen.tsx"), "utf8");
  assert.ok(thread.indexOf("getCachedMessages(userId") < thread.indexOf("messengerApi.messages(conversation.id"));
  assert.match(thread, /saveQueuedMessage\(userId, queued\)/);
  assert.match(thread, /window\.addEventListener\("online", onOnline\)/);
  assert.match(conversationHook, /getCachedConversations\(userId, archived\)/);
  assert.match(conversationHook, /markConversationReadLocal/);
  assert.match(screen, /if \(selected\?\.id\) markConversationReadLocal\(selected\.id\)/);
  assert.match(screen, /error && !items\.length/);
});
