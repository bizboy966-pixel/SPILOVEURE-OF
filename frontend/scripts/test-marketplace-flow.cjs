/* global __dirname */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const read = relative => fs.readFileSync(path.join(__dirname, "..", relative), "utf8");

function loadTs(relative) {
  const source = read(relative);
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const moduleBox = { exports: {} };
  vm.runInNewContext(compiled, {
    module: moduleBox,
    exports: moduleBox.exports,
    URL,
    URLSearchParams,
    window: { location: { origin: "https://spiloveure.org" } },
  });
  return moduleBox.exports;
}

const flow = loadTs("src/marketplace/marketplaceFlow.ts");
const links = loadTs("src/messenger/userLinks.ts");
const marketplace = read("app/(app)/marketplace.tsx");
const messenger = read("src/messenger/MessengerScreen.tsx");
const bottomNav = read("src/components/BottomNav.tsx");

test("Marketplace contact verification returns to the selected seller action", () => {
  const target = flow.marketplaceReturnRoute("save", "seller-23", "listing-45");
  assert.equal(
    links.safeMessengerReturnTo(target),
    "/marketplace?marketplaceAction=save&sellerId=seller-23&listingId=listing-45",
  );
  assert.equal(
    links.safeMessengerReturnTo("/marketplace?marketplaceAction=chat&sellerId=seller-23&listingId=listing-45&redirect=https://bad.test"),
    "/messenger",
  );
});

test("Chat route opens the exact unique conversation and retains listing context", () => {
  const route = flow.marketplaceConversationRoute("conversation-9", "listing-45");
  assert.equal(route, "/messenger?conversation=conversation-9&marketplaceListingId=listing-45");
  assert.match(messenger, /messengerApi\.conversation\(conversationParam\)/);
  assert.match(messenger, /setSelected\(conversation\)/);
});

test("Marketplace interactions remain wired with its bottom navigation", () => {
  for (const token of [
    "/messenger/contacts/", "/like`", "/comments`",
    "marketplaceShareMessage(", "marketplaceConversationRoute(",
    "testID={`mk-contact-add-", "testID=\"mk-contact-save\"",
    "testID={`mk-like-", "testID={`mk-comments-", "testID={`mk-share-",
  ]) {
    assert.ok(marketplace.includes(token), `Missing Marketplace interaction: ${token}`);
  }
  assert.match(marketplace, /import \{ BottomNav \} from "@\/src\/components\/BottomNav"/);
  assert.match(marketplace, /\{mainUser \? <BottomNav onHeightChange=/);
});

test("Marketplace empty states and the area beneath the floating navigation stay light", () => {
  assert.match(marketplace, /<ScreenContainer style=\{\{ flex: 1, backgroundColor: theme\.colors\.background \}\}>/);
  assert.match(marketplace, /contentContainerStyle=\{\{ flexGrow: 1, backgroundColor: "#050914" \}\}/);
  assert.match(marketplace, /loadingState: \{[^}]*backgroundColor: "#fff"/);
  assert.match(marketplace, /emptyState: \{[^}]*backgroundColor: "#fff"/);
  assert.match(marketplace, /feedArea: \{ flex: 1, backgroundColor: "#050914" \}/);
  assert.match(marketplace, /viewportRoot: \{ flex: 1, minHeight: 0, backgroundColor: "#fff" \}/);
  assert.match(marketplace, /emptyTitle: \{ color: theme\.colors\.textPrimary/);
  assert.match(marketplace, /emptyText: \{ color: theme\.colors\.textSecondary/);
});

test("Marketplace media swipes horizontally and details stay folded until requested", () => {
  assert.match(marketplace, /<ScrollView[\s\S]*?horizontal[\s\S]*?pagingEnabled[\s\S]*?nestedScrollEnabled/);
  assert.match(marketplace, /onScroll=\{event => \{[\s\S]*?mediaIdxRef\.current\[item\.id\] = nextIndex/);
  assert.match(marketplace, /onMomentumScrollEnd=\{event =>/);
  assert.match(marketplace, /testID=\{`mk-media-carousel-/);
  assert.match(marketplace, /media\.length > 1 && \([\s\S]*?mediaCount/);
  assert.doesNotMatch(marketplace, /mk-media-(?:prev|next)-/);
  assert.doesNotMatch(marketplace, /mediaNav:/);
  assert.match(marketplace, /const \[expanded, setExpanded\] = useState<Record<string, boolean>>\(\{\}\)/);
  assert.match(marketplace, /const detailsExpanded = Boolean\(expanded\[item\.id\]\)/);
  assert.match(marketplace, /detailsExpanded \? "Voir moins" : "Voir plus"/);
  assert.match(marketplace, /\{detailsExpanded && \([\s\S]*?testID=\{`mk-desc-/);
});

test("Marketplace feed reserves the measured navigation and snaps one full listing at a time", () => {
  assert.match(marketplace, /onHeightChange=\{height => \{/);
  assert.match(marketplace, /const clearance = height > 0 \? height : 0/);
  assert.match(marketplace, /styles\.feedArea, \{ marginBottom: bottomNavHeight \}/);
  assert.match(bottomNav, /position: "absolute", left: 0, right: 0, bottom: 0,\s*paddingHorizontal: 14,\s*paddingTop: 10,\s*paddingBottom: 10/);
  assert.match(marketplace, /snapToInterval=\{pageHeight\}/);
  assert.match(marketplace, /itemVisiblePercentThreshold: 80/);
  assert.match(marketplace, /getItemLayout=\{\(_, index\) => \(\{ length: pageHeight, offset: pageHeight \* index, index \}\)\}/);
  assert.match(marketplace, /feedPage: \{[^}]*maxWidth: 680[^}]*alignSelf: "center"/);
});

test("Marketplace plays only the active listing audio or video and exposes sound fallbacks", () => {
  assert.match(marketplace, /if \(audio && \(id !== activeId \|\| activeKind !== "image"\)\) \{/);
  assert.match(marketplace, /if \(video && \(id !== activeId \|\| activeKind !== "video"\)\) video\.pause\(\)/);
  assert.match(marketplace, /audio\.play\(\)\.then\(\(\) => \{/);
  assert.match(marketplace, /testID=\{`mk-video-sound-\$\{item\.id\}`\}/);
  assert.match(marketplace, /audioAutoplayBlocked === item\.id \? "Activer musique"/);
  assert.match(marketplace, /preload=\{isActiveListing \? "auto" : "none"\}/);
});

test("Marketplace audio stops on listing changes, page exits, and app backgrounding", () => {
  assert.match(marketplace, /useFocusEffect\(useCallback\(\(\) => \(\) => \{\s*stopAllListingAudio\(\);/);
  assert.match(marketplace, /AppState\.addEventListener\("change", state => \{\s*if \(state !== "active"\) stopAllListingAudio\(\);/);
  assert.match(marketplace, /document\.addEventListener\("visibilitychange", stopWhenHidden\)/);
  assert.match(marketplace, /window\.addEventListener\("pagehide", stopAllListingAudio\)/);
  assert.match(marketplace, /window\.addEventListener\("spv-capacitor-app-state", stopWhenNativeAppBackgrounds\)/);
  assert.match(marketplace, /if \(isActive === false\) stopAllListingAudio\(\)/);
  assert.match(marketplace, /audio\.pause\(\);\s*audio\.currentTime = 0;/);
  assert.match(marketplace, /if \(audio && \(id !== activeId \|\| activeKind !== "image"\)\) \{/);
  assert.match(marketplace, /if \(generation !== audioPlaybackGenerationRef\.current \|\| audio\.paused\) return;/);
  assert.match(marketplace, /if \(video && \(id !== activeId \|\| activeKind !== "video"\)\) video\.pause\(\)/);
});

test("Marketplace users can reply to a comment thread", () => {
  assert.match(marketplace, /parent_comment_id: parentCommentId/);
  assert.match(marketplace, /testID=\{`mk-comment-reply-/);
  assert.match(marketplace, /comment\.replies\.map\(reply =>/);
  assert.match(marketplace, /Répondre à \$\{replyTarget\.username\}/);
  assert.match(marketplace, /testID=\{replyTarget \? "mk-reply-send" : "mk-comment-send"\}/);
});

test("Comment authors, listing owners, and admins see deletion controls", () => {
  assert.match(marketplace, /mainUser\.role === "admin"/);
  assert.match(marketplace, /commentsTarget\?\.seller_id === mainUser\.id/);
  assert.match(marketplace, /comment\.user_id === mainUser\.id/);
  assert.match(marketplace, /testID=\{`mk-comment-delete-\$\{comment\.id\}`\}/);
  assert.match(marketplace, /testID=\{`mk-comment-delete-\$\{reply\.id\}`\}/);
  assert.match(marketplace, /api\.delete<\{ deleted_count\?: number \}>/);
  assert.match(marketplace, /comments\/\$\{encodeURIComponent\(comment\.id\)\}/);
  assert.match(marketplace, /Les réponses associées seront également supprimées/);
});

test("Only the Marketplace share action is raised above the bottom navigation", () => {
  assert.match(marketplace, /label="Partager"[\s\S]*?lifted/);
  assert.match(marketplace, /actionButtonLifted: \{ transform: \[\{ translateY: -10 \}\] \}/);
});

test("Marketplace profile and social actions stay in a right-side vertical rail", () => {
  assert.match(marketplace, /actionRail: \{ position: "absolute", right: 8, bottom: 10, width: 56, flexDirection: "column"/);
  assert.match(marketplace, /const compactActions = pageHeight < 500/);
  assert.match(marketplace, /actionRailCompact: \{ bottom: 10, gap: 4 \}/);
  assert.match(marketplace, /actionButtonCompact: \{ minHeight: 0 \}/);
  assert.match(marketplace, /actionIconCompact: \{ width: 32, height: 32 \}/);
  assert.match(marketplace, /sellerAvatarWrap/);
  for (const action of ["like", "comments", "chat", "share"]) {
    assert.match(marketplace, new RegExp(`testID=\\{\\x60mk-${action}-`));
  }
});

test("Marketplace product summary sits at the bottom without a separate background", () => {
  assert.match(marketplace, /listingDetails: \{ position: "absolute", left: 0, right: 72, bottom: 10,/);
  assert.match(marketplace, /actionRail: \{ position: "absolute", right: 8, bottom: 10, width: 56/);
  assert.doesNotMatch(marketplace, /listingDetails: \{[^}]*backgroundColor/);
  assert.match(marketplace, /mediaStage: \{ flex: 1, minHeight: 220,/);
  assert.match(marketplace, /contentFit="cover"/);
  assert.match(marketplace, /objectFit: "cover"/);
  assert.doesNotMatch(marketplace, /mediaStageExpanded/);
  assert.match(marketplace, /detailsExpanded \? "Voir moins" : "Voir plus"/);
  assert.match(marketplace, /\{detailsExpanded && \([\s\S]*?testID=\{`mk-desc-/);
});

test("Shared listing URL identifies the selected product", () => {
  const url = flow.marketplaceListingUrl("listing-45", "https://spiloveure.org");
  assert.equal(url, "https://spiloveure.org/marketplace?listing_id=listing-45");
  assert.match(flow.marketplaceShareMessage("Laptop", 320000, "FCFA", url), /listing_id=listing-45/);
});
