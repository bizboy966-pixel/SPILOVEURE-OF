const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const read = relative =>
  fs.readFileSync(path.join(__dirname, "..", relative), "utf8");

test("dismissing an operating-system Chat notification closes its matching in-app banner", () => {
  const worker = read("public/offline-sw-core.js");
  const bootstrap = read("src/components/ChatPushBootstrap.tsx");

  assert.match(worker, /addEventListener\("notificationclose"/);
  assert.match(worker, /type: "SPV_CHAT_NOTIFICATION_DISMISSED"/);
  assert.match(worker, /conversation_id: data\.conversation_id/);
  assert.match(worker, /message_id: data\.message_id/);
  assert.match(bootstrap, /addEventListener\("message", onServiceWorkerMessage\)/);
  assert.match(bootstrap, /notice\.conversation_id !== data\.conversation_id \|\| notice\.message_id !== data\.message_id/);
  assert.match(bootstrap, /dismissedNotifications\.has\(`\$\{chat\.id\}:\$\{messageId\}`\)/);
  assert.match(bootstrap, /testID="chat-notification-close"/);
});
