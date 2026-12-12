const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = relative => fs.readFileSync(path.join(__dirname, "..", relative), "utf8");

test("tapping a message phone checks Chat membership and keeps long-press copy", () => {
  const thread = read("frontend/src/messenger/ConversationThread.tsx");
  const screen = read("frontend/src/messenger/MessengerScreen.tsx");
  const api = read("frontend/src/messenger/api.ts");
  assert.match(thread, /onLookupPhone\?\.\(entity\.copyValue\)/);
  assert.match(thread, /onLongPress=\{event => \{[\s\S]*?copyEntityValue\(copyValue, toastLabel\)/);
  assert.match(screen, /Ce numéro n’est pas sur SPILOVEURE Chat\./);
  assert.match(screen, /createConversation\(\{\s*kind: "private",\s*member_ids: \[match\.person\.id\]/);
  assert.match(api, /\/messenger\/phones\/lookup\?phone=/);
});

test("Android phonebook sync uses live membership matches and explains contact handling", () => {
  const panel = read("frontend/src/messenger/CommunityPanels.tsx");
  const bridge = read("frontend/src/messenger/phoneContacts.ts");
  assert.match(panel, /messengerApi\.matchPhones/);
  assert.match(panel, /requestPhoneContactsPermission/);
  assert.match(panel, /Les numéros sont comparés au serveur[\s\S]*ne sont pas conservés par le serveur/);
  assert.match(bridge, /getPlatform\?\.\(\) !== "android"/);
});

test("official Android contacts account exposes the SPILOVEURE Chat action and deep link", () => {
  const manifest = read("tools/capacitor-android/android/app/src/main/AndroidManifest.xml");
  const contacts = read("tools/capacitor-android/android/app/src/main/res/xml/contacts.xml");
  const authenticator = read("tools/capacitor-android/android/app/src/main/res/xml/authenticator.xml");
  const syncAdapter = read("tools/capacitor-android/android/app/src/main/res/xml/sync_adapter.xml");
  const native = read("tools/capacitor-android/android/app/src/main/java/com/spilivere/app/PhoneContactsPlugin.java");
  const sync = read("tools/capacitor-android/android/app/src/main/java/com/spilivere/app/ContactsSyncService.java");
  assert.match(manifest, /android\.accounts\.AccountAuthenticator/);
  assert.match(manifest, /android\.content\.SyncAdapter/);
  assert.match(manifest, /vnd\.android\.cursor\.item\/vnd\.com\.spilivere\.app\.chat/);
  assert.match(contacts, /android:icon="@mipmap\/ic_launcher"/);
  assert.match(authenticator, /com\.spilivere\.app/);
  assert.match(syncAdapter, /com\.android\.contacts/);
  assert.match(native, /AccountManager\.get\(getContext\(\)\)/);
  assert.match(native, /ContentResolver\.requestSync/);
  assert.match(sync, /ContactsContract\.RawContacts/);
  assert.match(native, /notifyListeners\("openChat"/);
});
