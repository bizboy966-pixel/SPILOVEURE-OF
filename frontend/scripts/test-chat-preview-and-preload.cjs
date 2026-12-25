const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const frontendRoot = path.join(__dirname, "..");

function loadTs(relative) {
  const source = fs.readFileSync(path.join(frontendRoot, relative), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(compiled, { module: mod, exports: mod.exports, Math, Number, String, encodeURIComponent });
  return mod.exports;
}

const preview = loadTs("src/messenger/messagePreview.ts");
const conversationListPosition = loadTs("src/messenger/conversationListPosition.ts");

const baseConversation = (last_message, overrides = {}) => ({
  id: "conv-1",
  kind: "private",
  title: "Andres01",
  members: ["u1", "u2"],
  admins: [],
  owner_id: "u1",
  created_at: "2026-12-09T09:00:00Z",
  updated_at: "2026-12-09T09:19:00Z",
  last_message,
  unread: 1,
  muted: false,
  archived: false,
  pinned: false,
  draft: "",
  member_profiles: [],
  ...overrides,
});

const baseMessage = (overrides = {}) => ({
  id: "msg-1",
  conversation_id: "conv-1",
  sender_id: "u2",
  sender_name: "Andres01",
  text: "",
  created_at: "2026-12-09T09:19:00Z",
  deleted: false,
  attachments: [],
  reactions: {},
  pinned: false,
  read_by: [],
  ...overrides,
});

test("Chat list shows mic icon, Vocal label, and duration for voice messages instead of Pièce jointe", () => {
  const voice75 = preview.getConversationPreview(baseConversation(baseMessage({
    attachments: [{ id: "a1", name: "voice.ogg", mime: "audio/ogg", size: 1000, url: "/f/a1", duration_seconds: 75 }],
  })));
  assert.equal(voice75.label, "Vocal 1:15");
  assert.equal(voice75.icon, "mic");

  const voice9 = preview.getConversationPreview(baseConversation(baseMessage({
    attachments: [{ id: "a2", name: "voice.webm", mime: "audio/webm", size: 800, url: "/f/a2", duration_seconds: 9 }],
  })));
  assert.equal(voice9.label, "Vocal 0:09");
  assert.equal(voice9.icon, "mic");

  const voiceUnknown = preview.getConversationPreview(baseConversation(baseMessage({
    attachments: [{ id: "a3", name: "voice.m4a", mime: "audio/mp4", size: 800, url: "/f/a3" }],
  })));
  assert.equal(voiceUnknown.label, "Vocal");
  assert.equal(voiceUnknown.icon, "mic");
});

test("Chat list shows Photo and camera icon for image messages instead of Pièce jointe", () => {
  const photo = preview.getConversationPreview(baseConversation(baseMessage({
    attachments: [{ id: "p1", name: "img.jpg", mime: "image/jpeg", size: 2048, url: "/f/p1" }],
  })));
  assert.equal(photo.label, "Photo");
  assert.equal(photo.icon, "camera-outline");

  const viewOncePhoto = preview.getConversationPreview(baseConversation(baseMessage({
    attachments: [{ id: "p2", name: "img.png", mime: "image/png", size: 2048, url: "/f/p2", view_once: true }],
  })));
  assert.equal(viewOncePhoto.label, "Photo éphémère");
  assert.equal(viewOncePhoto.icon, "camera-outline");
});

test("Offline cached attachment summaries preserve Vocal duration and Photo labels without URLs", () => {
  const cachedVoice = preview.getConversationPreview(baseConversation(baseMessage({
    offline_attachments: true,
    offline_attachment_preview: { kind: "voice", duration_seconds: 42 },
  })));
  assert.equal(cachedVoice.label, "Vocal 0:42");
  assert.equal(cachedVoice.icon, "mic");

  const cachedPhoto = preview.getConversationPreview(baseConversation(baseMessage({
    offline_attachments: true,
    offline_attachment_preview: { kind: "photo" },
  })));
  assert.equal(cachedPhoto.label, "Photo");
  assert.equal(cachedPhoto.icon, "camera-outline");
});

test("outgoing conversation previews identify the current user", () => {
  const message = baseMessage({ sender_id: "u1", text: "Bonjour" });
  const outgoing = preview.getConversationPreview(baseConversation(message), "u1");
  assert.equal(outgoing.sender, "Vous");
  assert.equal(outgoing.label, "Bonjour");

  const incoming = preview.getConversationPreview(baseConversation(message), "u2");
  assert.equal(incoming.sender, undefined);
});

test("outgoing conversation checks match actual sent, delivered, and read receipts", () => {
  const message = baseMessage({ sender_id: "u1" });
  const status = preview.getOutgoingReceiptStatus;
  assert.equal(status(message, ["u1", "u2"], "u1"), "sent");
  assert.equal(status({ ...message, delivered_by: ["u2"] }, ["u1", "u2"], "u1"), "delivered");
  assert.equal(status({ ...message, read_by: ["u2"] }, ["u1", "u2"], "u1"), "read");
  assert.equal(status(message, ["u1", "u2"], "u1", { u2: "2026-12-09T09:20:00Z" }), "read");
  assert.equal(status(message, ["u1", "u2"], "u1", { u2: "2026-12-09T09:18:00Z" }), "sent");
  assert.equal(status({ ...message, id: "pending:local" }, ["u1", "u2"], "u1"), "pending");
  assert.equal(status(message, ["u1", "u2"], "u2"), null);
});

test("conversation list positions are isolated by account, filter, archive state, and search", () => {
  const position = loadTs("src/messenger/conversationListPosition.ts");
  const key = position.getConversationListScrollStorageKey;
  const activeAll = key("u1", "Tous", false, "");
  assert.notEqual(activeAll, key("u2", "Tous", false, ""));
  assert.notEqual(activeAll, key("u1", "Messages privés", false, ""));
  assert.notEqual(activeAll, key("u1", "Tous", true, ""));
  assert.notEqual(activeAll, key("u1", "Tous", false, "Alice"));
  assert.equal(position.normalizeConversationListScrollOffset(120.5), 120.5);
  assert.equal(position.normalizeConversationListScrollOffset(-3), 0);
  assert.equal(position.normalizeConversationListScrollOffset(Number.NaN), 0);
});

test("conversation reading anchors restore the same message-relative position after history grows", () => {
  const scrollPosition = loadTs("src/messenger/conversationScrollPosition.ts");
  const initialLayouts = new Map([
    ["m1", 100],
    ["m2", 240],
    ["m3", 400],
  ]);
  const anchor = scrollPosition.findConversationScrollAnchor(initialLayouts, 275);
  assert.equal(anchor.message_id, "m2");
  assert.equal(anchor.offset, 35);
  assert.equal(anchor.at_bottom, false);
  assert.equal(scrollPosition.getConversationScrollY(anchor, initialLayouts), 275);

  const layoutsAfterOlderHistoryLoads = new Map([
    ["older", 0],
    ["m1", 160],
    ["m2", 300],
    ["m3", 460],
  ]);
  assert.equal(scrollPosition.getConversationScrollY(anchor, layoutsAfterOlderHistoryLoads), 335);
  assert.equal(scrollPosition.findConversationScrollAnchor(new Map(), 50), null);
});

test("Chat list restores per-context scroll and keeps its floating tabs and central home logo", () => {
  const screen = fs.readFileSync(path.join(frontendRoot, "src/messenger/MessengerScreen.tsx"), "utf8");
  assert.match(screen, /storage\.getItem<ConversationListScrollState>\(/);
  assert.match(screen, /storage\.setItem\(pending\.key, pending\.scrollState\)/);
  assert.match(screen, /ref=\{conversationListScrollRef\}/);
  assert.match(screen, /onScroll=\{saveConversationListScroll\}/);
  assert.match(screen, /scrollToOffset\(\{ offset, animated: false \}\)/);
  assert.match(screen, /onScrollBeginDrag=\{markConversationListUserScroll\}/);
  assert.match(screen, /conversationListUserScrolledKey\.current !== conversationListScrollKey/);
  assert.match(screen, /onContentSizeChange=\{restoreConversationListScroll\}/);
  assert.match(screen, /paddingBottom: 220 \+ bottomInset/);
  assert.match(screen, /onMessageSent=\{handleMessageSent\}/);
  assert.match(screen, /last_message: message, updated_at: message\.created_at/);
  assert.match(screen, /preview\.sender \? `\$\{preview\.sender\} : `/);
  assert.match(screen, /messenger-conversation-receipt-/);
  for (const tab of ["Échanges", "Contacts", "Actus", "Profil"]) {
    assert.match(screen, new RegExp(`key: "${tab}"`));
  }
  assert.match(screen, /messenger-tab-\$\{item\.key\}/);
  assert.match(screen, /onPress=\{goHome\}[^>]*accessibilityLabel="Retour à l’accueil"/);
  assert.match(screen, /bottomBar: floatingBottomNavStyles\.bar/);
  assert.match(screen, /centerLogo: floatingBottomNavStyles\.centerButton/);
  assert.match(screen, /newsBadge/);
  assert.match(screen, /useWindowDimensions\(\)/);
});

test("conversation list starts at the top unless a manual position was saved", () => {
  assert.match(conversationListPosition.getConversationListScrollStorageKey("user", "Tous", false, ""), /spv_messenger_scroll_v2/);
  assert.equal(
    JSON.stringify(conversationListPosition.normalizeConversationListScrollState({ offset: 640, userScrolled: true })),
    JSON.stringify({ offset: 640, userScrolled: true }),
  );
  assert.equal(
    JSON.stringify(conversationListPosition.normalizeConversationListScrollState({ offset: 640, userScrolled: false })),
    JSON.stringify({ offset: 0, userScrolled: false }),
  );
});

test("Chat navigation stays vertically centered and leaves room for the raised new-chat button", () => {
  const screen = fs.readFileSync(path.join(frontendRoot, "src/messenger/MessengerScreen.tsx"), "utf8");
  const transition = fs.readFileSync(path.join(frontendRoot, "src/messenger/NavigationTransition.tsx"), "utf8");
  const mainNav = fs.readFileSync(path.join(frontendRoot, "src/components/BottomNav.tsx"), "utf8");
  const sharedNav = fs.readFileSync(path.join(frontendRoot, "src/components/floatingBottomNavStyles.ts"), "utf8");
  const styles = screen.slice(screen.indexOf("const styles = StyleSheet.create"));

  assert.match(styles, /bottomBar:\s*floatingBottomNavStyles\.bar/);
  assert.match(styles, /navItem:\s*floatingBottomNavStyles\.item/);
  assert.match(styles, /centerLogoWrap:\s*floatingBottomNavStyles\.centerSlot/);
  assert.match(styles, /centerLogo:\s*floatingBottomNavStyles\.centerButton/);
  assert.match(styles, /fab:\s*\{[^}]*width:\s*42,\s*height:\s*42/);
  assert.match(screen, /camera-outline" size=\{22\}/);
  assert.match(screen, /message-plus-outline" size=\{22\}/);
  assert.match(mainNav, /bar:\s*floatingBottomNavStyles\.bar/);
  assert.match(mainNav, /centreSlot:\s*floatingBottomNavStyles\.centerSlot/);
  assert.match(mainNav, /centreBtn:\s*floatingBottomNavStyles\.centerButton/);
  assert.match(sharedNav, /borderRadius:\s*theme\.radius\.xl/);
  assert.match(sharedNav, /marginTop:\s*-34/);
  assert.match(sharedNav, /width:\s*60,\s*height:\s*60,\s*borderRadius:\s*30/);
  assert.match(sharedNav, /borderWidth:\s*5,\s*borderColor:\s*theme\.colors\.surface/);
  assert.match(sharedNav, /fontSize:\s*10,\s*fontWeight:\s*"900"(?:\s+as const)?,\s*color:\s*theme\.colors\.primary,\s*marginTop:\s*4/);
  assert.match(screen, /centerLogoLabel\}>Accueil<\/Text>/);
  assert.match(transition, /chatLogoLabel\}>Accueil<\/Text>/);
  assert.match(styles, /fab:\s*\{[^}]*bottom:\s*102,\s*width:\s*42,\s*height:\s*42/);
  assert.match(screen, /useSafeAreaInsets\(\)/);
  assert.match(screen, /contentContainerStyle=\{\{ paddingBottom: 220 \+ bottomInset \}\}[\s\S]{0,80}testID="messenger-conversation-list"/);
  assert.match(screen, /style=\{\[styles\.fab,\s*\{ bottom: 102 \+ bottomInset \}\]\}/);
  assert.match(screen, /style=\{\[styles\.bottomDock,\s*\{ bottom: 10 \+ bottomInset \}\]\}/);

  for (const tab of ["Échanges", "Contacts", "Actus", "Profil"]) {
    assert.match(screen, new RegExp(`key: "${tab}"`));
    assert.match(screen, new RegExp(`messenger-tab-\\$\\{item\\.key\\}`));
  }
  assert.match(screen, /accessibilityLabel="Retour à l’accueil"/);
  assert.match(screen, /onPress=\{\(\) => openCreate\(\)\}/);
  assert.match(screen, /accessibilityLabel="Nouvelle conversation"/);

  assert.match(transition, /mainBar:\s*\{\s*\.\.\.floatingBottomNavStyles\.bar,\s*height:\s*76\s*\}/);
  assert.match(transition, /chatBar:\s*\{\s*\.\.\.floatingBottomNavStyles\.bar,\s*height:\s*76\s*\}/);
  assert.match(transition, /taskSlot:\s*floatingBottomNavStyles\.centerSlot/);
  assert.match(transition, /task:\s*floatingBottomNavStyles\.centerButton/);
  assert.match(transition, /chatLogoWrap:\s*floatingBottomNavStyles\.centerSlot/);
  assert.match(transition, /chatLogo:\s*floatingBottomNavStyles\.centerButton/);
  for (const label of ["Échanges", "Contacts", "Actus", "Profil"]) {
    assert.ok(transition.includes(`>${label}</Text>`), `transition overlay keeps ${label}`);
  }
});

test("ConversationThread hydrates synchronously from memory cache or last_message and syncs on reconnect", () => {
  const thread = fs.readFileSync(path.join(frontendRoot, "src/messenger/ConversationThread.tsx"), "utf8");
  const hook = fs.readFileSync(path.join(frontendRoot, "src/messenger/useConversations.ts"), "utf8");
  const screen = fs.readFileSync(path.join(frontendRoot, "src/messenger/MessengerScreen.tsx"), "utf8");

  assert.match(thread, /getMemoryCachedMessages\(userId, conversation\.id\)/);
  assert.match(thread, /conversation\.last_message && !conversation\.last_message\.deleted/);
  assert.match(thread, /useState\(\(\) => initialCachedMessages\.length === 0\)/);
  assert.match(thread, /onOnline[\s\S]{0,120}loadMessages\(undefined, "merge"\)/);
  assert.match(hook, /preloadConversations\(userId, visibleRows\)/);
  assert.match(screen, /getConversationPreview\(item, user\?\.id\)/);
  assert.doesNotMatch(screen, /"Pièce jointe"/);
});

test("conversation thread restores reading anchors, follows only the bottom, and jumps to older pinned messages", () => {
  const thread = fs.readFileSync(path.join(frontendRoot, "src/messenger/ConversationThread.tsx"), "utf8");

  assert.match(thread, /if \(!nearBottom\.current\) return;\s*scroll\.current\?\.scrollToEnd\(\{ animated: true \}\)/);
  assert.match(thread, /AppState\.addEventListener\("change"/);
  assert.match(thread, /document\.addEventListener\("visibilitychange"/);
  assert.match(thread, /while \(!loadedMessages\.some\(message => message\.id === position\.message_id\) && hasOlder/);
  assert.match(thread, /onPress=\{\(\) => void jumpToPinnedMessage\(pinnedMessage\.id\)\}/);
  assert.match(thread, /pinnedMessageBanner: \{ minHeight: 44/);
  assert.match(thread, /pinnedMessageBanner: \{[^}]*marginTop: 5[^}]*paddingHorizontal: 10/);
});

test("Chat list supports long-press multi-selection and top-bar deletion with confirmation", () => {
  const screen = fs.readFileSync(path.join(frontendRoot, "src/messenger/MessengerScreen.tsx"), "utf8");
  const apiSource = fs.readFileSync(path.join(frontendRoot, "src/messenger/api.ts"), "utf8");
  const offline = fs.readFileSync(path.join(frontendRoot, "src/messenger/offlineCache.ts"), "utf8");

  assert.match(screen, /onLongPress=\{selectable \? \(\) => \{[\s\S]{0,120}toggleSelectConversation\(item\.id\)/);
  assert.match(screen, /if \(selectable && selectionActive\) \{[\s\S]{0,80}toggleSelectConversation\(item\.id\)/);
  assert.match(screen, /testID="messenger-selection-delete"/);
  assert.match(screen, /name="trash-outline"/);
  assert.match(screen, /testID="messenger-delete-confirm-modal"/);
  assert.match(screen, /messengerApi\.deleteConversation\(target\.id\)/);
  assert.match(screen, /removeCachedConversationMessages\(user\.id, target\.id\)/);
  assert.match(apiSource, /deleteConversation:\s*\(id: string\)/);
  assert.match(offline, /export async function removeCachedConversationMessages/);
});

test("Pinned conversations stay above unread conversations; remaining unread ordering is preserved", () => {
  const order = loadTs("src/messenger/conversationOrder.ts");
  const list = [
    baseConversation(undefined, { id: "read-newest", unread: 0, updated_at: "2026-12-09T12:00:00Z" }),
    baseConversation(undefined, { id: "unread-older", unread: 1, updated_at: "2026-12-09T10:00:00Z" }),
    baseConversation(undefined, { id: "unread-newer", unread: 3, updated_at: "2026-12-09T11:00:00Z" }),
    baseConversation(undefined, { id: "read-older", unread: 0, updated_at: "2026-12-09T09:00:00Z" }),
    baseConversation(undefined, { id: "pinned-read", pinned: true, unread: 0, updated_at: "2026-12-08T09:00:00Z" }),
  ];

  const sortedBefore = order.sortConversations(list);
  assert.deepEqual(Array.from(sortedBefore, item => item.id), [
    "pinned-read",
    "unread-newer",
    "unread-older",
    "read-newest",
    "read-older",
  ]);

  // After opening/reading the top conversation, it drops below all remaining unread discussions.
  const afterOpeningFirst = Array.from(sortedBefore, item => item.id === "unread-newer" ? { ...item, unread: 0 } : item);
  const sortedAfter = order.sortConversations(afterOpeningFirst);
  assert.deepEqual(Array.from(sortedAfter, item => item.id), [
    "pinned-read",
    "unread-older",
    "read-newest",
    "unread-newer",
    "read-older",
  ]);
});

test("Pin changes render optimistically and roll back if the server rejects them", () => {
  const screen = fs.readFileSync(path.join(frontendRoot, "src/messenger/MessengerScreen.tsx"), "utf8");
  assert.match(screen, /const runPreference = async \(item: Conversation, key: "muted" \| "archived" \| "pinned"\)[\s\S]{0,900}setItems\(current => applyOptimisticValue\(current, nextValue\)\)/);
  assert.match(screen, /await messengerApi\.patchConversation\(item\.id, \{ \[key\]: nextValue \}\)/);
  assert.match(screen, /catch \(e: any\) \{[\s\S]{0,180}applyOptimisticValue\(\[\.\.\.current\.filter\(row => row\.id !== item\.id\), existing\], previousValue\)/);
});

test("Pending messages show a spinning clock icon without En attente de connexion text or checkmarks", () => {
  const thread = fs.readFileSync(path.join(frontendRoot, "src/messenger/ConversationThread.tsx"), "utf8");
  assert.match(thread, /function PendingClockIcon/);
  assert.match(thread, /name="time-outline"/);
  assert.match(thread, /if \(isPending && !isFailed\)[\s\S]{0,160}<PendingClockIcon/);
  assert.doesNotMatch(thread, /En attente de connexion/);
});

test("Voice messages show the sender photo and compact playback controls", () => {
  const voice = fs.readFileSync(path.join(frontendRoot, "src/components/VoiceMessage.tsx"), "utf8");
  const thread = fs.readFileSync(path.join(frontendRoot, "src/messenger/ConversationThread.tsx"), "utf8");
  assert.match(voice, /width:\s*30,\s*height:\s*40/);
  assert.match(voice, /avatarWrap:/);
  assert.match(voice, /const isDownloading = !src && loading/);
  assert.match(voice, /tint === "own" && senderAvatar\}\s*\{playControl\}\s*<View style=\{styles\.middle\}>/);
  assert.match(voice, /tint !== "own" && senderAvatar/);
  assert.match(voice, /height:\s*20/);
  assert.match(voice, /styles\.progressDot/);
  assert.match(voice, /setListened\(true\)/);
  assert.match(thread, /message\.sender_id === userId \? ownPhoto : otherPhoto/);
  assert.match(thread, /avatarUrl=\{voiceAvatar\}/);
  assert.match(thread, /avatarUrl=\{avatarUrl\}/);
});

test("Conversation header uses separate matching pills and composer matches the mic height", () => {
  const thread = fs.readFileSync(path.join(frontendRoot, "src/messenger/ConversationThread.tsx"), "utf8");
  assert.match(thread, /threadHead:\s*\{[^}]*height:\s*60[^}]*backgroundColor:\s*"transparent"[^}]*gap:\s*8/);
  assert.match(thread, /backButton:\s*\{[^}]*width:\s*50,\s*height:\s*50/);
  assert.match(thread, /identityPill:\s*\{[^}]*height:\s*50/);
  assert.match(thread, /headerActionPill:\s*\{[^}]*width:\s*92,\s*height:\s*50/);
  assert.match(thread, /composer:\s*\{[^}]*minHeight:\s*48[^}]*alignItems:\s*"center"/);
  assert.match(thread, /composerInputBar:\s*\{[^}]*minHeight:\s*48[^}]*paddingVertical:\s*2/);
  assert.match(thread, /recordButton:\s*\{ width: 48, height: 48/);
  const presence = loadTs("src/messenger/presenceFormat.ts");
  const now = new Date(2026, 11, 9, 10, 0, 0);
  const todayAt730 = new Date(2026, 11, 9, 7, 30, 0).toISOString();
  const yesterdayAt1845 = new Date(2026, 11, 8, 18, 45, 0).toISOString();
  assert.match(presence.formatLastSeen(todayAt730, now), /^En ligne aujourd’hui à 07:30$/);
  assert.match(presence.formatLastSeen(yesterdayAt1845, now), /^En ligne hier à 18:45$/);
});

test("Media and voice notes cache persistently with download progress and clean bubble corners", () => {
  const mediaCache = fs.readFileSync(path.join(frontendRoot, "src/messenger/mediaCache.ts"), "utf8");
  const apiSource = fs.readFileSync(path.join(frontendRoot, "src/messenger/api.ts"), "utf8");
  const mediaComp = fs.readFileSync(path.join(frontendRoot, "src/messenger/ProtectedMessageMedia.tsx"), "utf8");
  const viewer = fs.readFileSync(path.join(frontendRoot, "src/messenger/ProtectedAttachmentViewer.tsx"), "utf8");
  const thread = fs.readFileSync(path.join(frontendRoot, "src/messenger/ConversationThread.tsx"), "utf8");

  assert.match(mediaCache, /const DB_NAME = "spv_messenger_media_v1"/);
  assert.match(mediaCache, /export async function saveMediaBlob/);
  assert.match(mediaCache, /export async function getPersistentMediaUrl/);
  assert.match(apiSource, /readBlobWithProgress/);
  assert.match(apiSource, /saveMediaBlob\(uploaded\.id, file\)/);
  assert.match(apiSource, /saveMediaBlob\(completed\.id, file\)/);
  assert.match(mediaComp, /getMemoryCachedMediaUrl\(file\.id\)/);
  assert.match(mediaComp, /messenger-media-progress-/);
  assert.match(viewer, /loadedUrl \|\| \(!file\.view_once \? getMemoryCachedMediaUrl\(file\.id\)/);
  assert.doesNotMatch(thread, /bubbleTail/);
});

test("Chat filter bar, floating bottom bar, and message context menu use compact dimensions", () => {
  const screen = fs.readFileSync(path.join(frontendRoot, "src/messenger/MessengerScreen.tsx"), "utf8");
  const menu = fs.readFileSync(path.join(frontendRoot, "src/messenger/MessageContextMenu.tsx"), "utf8");
  assert.match(screen, /filters:\s*\{[^}]*minHeight:\s*42/);
  assert.match(screen, /bottomBar:\s*floatingBottomNavStyles\.bar/);
  assert.match(screen, /fab:\s*\{[^}]*width:\s*42,\s*height:\s*42/);
  assert.match(screen, /workspace:\s*\{[^}]*paddingBottom:\s*0/);
  assert.match(menu, /isSticker \? 168 : 196/);
  assert.match(menu, /minHeight:\s*38/);
});

test("Emoji picker has backspace button, media viewer is fullscreen, and system Back steps back one layer", () => {
  const thread = fs.readFileSync(path.join(frontendRoot, "src/messenger/ConversationThread.tsx"), "utf8");
  const viewer = fs.readFileSync(path.join(frontendRoot, "src/messenger/ProtectedAttachmentViewer.tsx"), "utf8");
  const profileViewer = fs.readFileSync(path.join(frontendRoot, "src/messenger/ProfilePhotoViewer.tsx"), "utf8");
  const backHook = fs.readFileSync(path.join(frontendRoot, "src/messenger/useBackNavigation.ts"), "utf8");
  const screen = fs.readFileSync(path.join(frontendRoot, "src/messenger/MessengerScreen.tsx"), "utf8");

  assert.match(thread, /testID="messenger-picker-backspace"/);
  assert.match(thread, /deleteBackwardInComposer/);
  assert.match(thread, /const MemoEmojiKeyboard = React\.memo\(EmojiKeyboard\)/);
  assert.doesNotMatch(thread, /selection=\{composerSelection\}/);
  assert.match(screen, /filters:\s*\{[^\n]*borderRadius:\s*16[^\n]*shadowOpacity:\s*0\.08/);
  assert.match(viewer, /testID="messenger-media-fullscreen-viewer"/);
  assert.match(viewer, /testID="messenger-media-viewer-back"/);
  assert.match(viewer, /fullMedia:\s*\{\s*width:\s*"100%",\s*height:\s*"100%"\s*\}/);
  assert.match(profileViewer, /useBackLayer\(!!photo,\s*onClose\)/);
  assert.match(backHook, /window\.addEventListener\("popstate"/);
  assert.match(backHook, /BackHandler\.addEventListener\("hardwareBackPress"/);
  assert.match(screen, /useBackLayer\(!!selected/);
});

test("View-once toggle and clear badge work across media, voices, and files", () => {
  const composer = fs.readFileSync(path.join(frontendRoot, "src/messenger/MediaComposer.tsx"), "utf8");
  const media = fs.readFileSync(path.join(frontendRoot, "src/messenger/ProtectedMessageMedia.tsx"), "utf8");
  const thread = fs.readFileSync(path.join(frontendRoot, "src/messenger/ConversationThread.tsx"), "utf8");

  assert.match(composer, /testID="messenger-media-view-once"/);
  assert.match(composer, /Envoyer en vue unique/);
  const footerStart = composer.indexOf('<View style={styles.footer}>');
  const onceToggle = composer.indexOf('testID="messenger-media-view-once"');
  const sendButton = composer.indexOf('testID="messenger-media-confirm"');
  assert.ok(footerStart >= 0 && onceToggle > footerStart && onceToggle < sendButton, "View-once belongs beside the caption in the bottom bar.");
  assert.match(composer, /composerFiles\.every\(file => file\.type\.startsWith\("image\/"\) \|\| file\.type\.startsWith\("audio\/"\)\)/);
  assert.match(media, /messenger-media-once-open-/);
  assert.match(media, /Ouvrable 1 seule fois/);
  assert.match(media, /① Vue unique/);
  assert.match(thread, /Vocal · Vue unique/);
  assert.match(thread, /Écouter 1 seule fois/);
  assert.match(thread, /Vue unique · 1 seule ouverture/);
  assert.match(thread, /messenger-voice-once-badge-/);
});

test("Emoji-only messages render real Noto animated WebP emojis instead of scaling/blinking", () => {
  const animated = loadTs("src/messenger/animatedEmoji.ts");
  const thread = fs.readFileSync(path.join(frontendRoot, "src/messenger/ConversationThread.tsx"), "utf8");

  assert.equal(animated.notoAnimatedEmojiUrl("🔥"), "https://fonts.gstatic.com/s/e/notoemoji/latest/1f525/512.webp");
  assert.equal(animated.notoAnimatedEmojiUrl("😊"), "https://fonts.gstatic.com/s/e/notoemoji/latest/1f60a/512.webp");
  assert.equal(animated.notoAnimatedEmojiUrl("❤️"), "https://fonts.gstatic.com/s/e/notoemoji/latest/2764/512.webp");
  assert.equal(animated.notoAnimatedEmojiUrl("😂"), "https://fonts.gstatic.com/s/e/notoemoji/latest/1f602/512.webp");
  assert.match(thread, /function AnimatedEmojiGlyph/);
  assert.match(thread, /notoAnimatedEmojiUrl\(emoji\)/);
  assert.match(thread, /testID="messenger-animated-emoji"/);
});

test("Marketplace locks mobile web viewport and applies CSS scroll-snap per listing", () => {
  const marketplace = fs.readFileSync(path.join(frontendRoot, "app/(app)/marketplace.tsx"), "utf8");
  assert.match(marketplace, /window\.visualViewport/);
  assert.match(marketplace, /scrollSnapType:\s*"y mandatory"/);
  assert.match(marketplace, /scrollSnapAlign:\s*"start"/);
  assert.match(marketplace, /scrollSnapStop:\s*"always"/);
  assert.match(marketplace, /feedAreaClip:\s*\{\s*minHeight:\s*0,\s*overflow:\s*"hidden"\s*\}/);
});
