const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");

test("Chat account management exposes bounded add, active switch, and individual removal", () => {
  const backend = read("backend/identity.py");
  const core = read("backend/identity_core.py");
  const panel = read("frontend/src/messenger/ProfileSettingsPanel.tsx");
  assert.match(core, /MAX_CHAT_ACCOUNTS\s*=\s*4/);
  assert.match(backend, /@router\.get\("\/chat\/accounts"\)/);
  assert.match(backend, /@router\.post\("\/chat\/accounts", status_code=201\)/);
  assert.match(backend, /@router\.post\("\/chat\/accounts\/\{session_id\}\/activate"\)/);
  assert.match(backend, /@router\.delete\("\/chat\/accounts\/\{session_id\}"\)/);
  assert.match(panel, /testID="chat-account-add"/);
  assert.match(panel, /testID=\{`chat-account-switch-\$\{account\.user\.id\}`\}/);
  assert.match(panel, /testID=\{`chat-account-remove-\$\{account\.user\.id\}`\}/);
  assert.match(panel, /accounts\.length >= 4/);
});

test("Chat account login never saves a password or changes the main session", () => {
  const backend = read("backend/identity.py");
  const panel = read("frontend/src/messenger/ProfileSettingsPanel.tsx");
  const identity = read("frontend/src/chat/ChatContext.tsx");
  assert.match(backend, /returned main token is deliberately discarded/);
  assert.match(backend, /authenticated = await login_account/);
  assert.match(panel, /secureTextEntry/);
  assert.match(panel, /setAccountPassword\(""\)/);
  assert.doesNotMatch(panel, /secureSet\([^)]*accountPassword|storage\.setItem\([^)]*accountPassword/);
  assert.match(identity, /activateAccount:\s*\(sessionId:\s*string\)/);
  assert.match(identity, /await clearChatOfflineCache\(userId\)/);
});

test("switching accounts isolates user state and restarts real-time notifications", () => {
  const context = read("frontend/src/chat/ChatContext.tsx");
  const conversations = read("frontend/src/messenger/useConversations.ts");
  const push = read("frontend/src/components/ChatPushBootstrap.tsx");
  const messenger = read("frontend/src/messenger/MessengerScreen.tsx");
  assert.match(context, /setUser\(null\);\s*setLoading\(true\)/);
  assert.match(context, /await activateChatOfflineCache\(chatUser\.id\)/);
  assert.match(conversations, /useEffect\(\(\) => \{\s*if \(!currentUserId/);
  assert.match(conversations, /if \(stopped\) return;/);
  assert.match(push, /\}, \[user\?\.id, loading, router\]\)/);
  assert.match(messenger, /setActiveNotificationConversation\(null\)/);
  assert.match(messenger, /setSelectedMessageId\(null\)/);
});

