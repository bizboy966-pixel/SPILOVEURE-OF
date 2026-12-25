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
const marketplaceLikes = loadTs("src/marketplace/marketplaceLikes.ts");
const links = loadTs("src/messenger/userLinks.ts");
const marketplace = read("app/(app)/marketplace.tsx");
const messenger = read("src/messenger/MessengerScreen.tsx");
const bottomNav = read("src/components/BottomNav.tsx");
const assertLikeState = (actual, expected) => {
  assert.equal(JSON.stringify(actual), JSON.stringify(expected));
};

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
  assert.match(marketplace, /\{mainUser \? <BottomNav bottomInsetOverride=\{parentSafeAreaIncludesBottom \? 0 : undefined\} onHeightChange=/);
  assert.match(marketplace, /onPress=\{\(\) => void toggleLike\(item\)\}/);
  assert.match(marketplace, /toggleLike\(listing, true\)/);
  assert.doesNotMatch(marketplace, /busy=\{socialBusy\[`like:/);
});

test("Marketplace keeps its snapping media canvas black and empty states light", () => {
  assert.match(marketplace, /<ScreenContainer style=\{\{ flex: 1, backgroundColor: "transparent" \}\}>/);
  assert.match(marketplace, /contentContainerStyle=\{\{ flexGrow: 1, backgroundColor: "#000" \}\}/);
  assert.match(marketplace, /loadingState: \{[^}]*backgroundColor: "#fff"/);
  assert.match(marketplace, /emptyState: \{[^}]*backgroundColor: "#fff"/);
  assert.match(marketplace, /feedArea: \{ flex: 1, backgroundColor: "#000"[^}]*\}/);
  assert.match(marketplace, /viewportRoot: \{ flex: 1, minHeight: 0, backgroundColor: "#000" \}/);
  assert.match(marketplace, /mediaSlide: \{[^}]*backgroundColor: "#000"[^}]*alignItems: "center", justifyContent: "center"/);
  assert.match(marketplace, /emptyTitle: \{ color: theme\.colors\.textPrimary/);
  assert.match(marketplace, /emptyText: \{ color: theme\.colors\.textSecondary/);
});

test("Marketplace media swipes horizontally while each listing remains its own vertical page", () => {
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
  assert.match(marketplace, /numberOfLines=\{detailsExpanded \? 5 : 2\}[\s\S]*?testID=\{`mk-desc-/);
  assert.match(marketplace, /contentFit="contain"\s+contentPosition="center"/);
  assert.match(marketplace, /objectFit: "contain", objectPosition: "center"/);
  assert.match(marketplace, /pagingEnabled[\s\S]*?snapToInterval=\{pageHeight\}[\s\S]*?disableIntervalMomentum/);
});

test("Marketplace ends the feed at the measured navigation without an extra blank strip", () => {
  assert.match(marketplace, /onHeightChange=\{height => \{/);
  assert.match(marketplace, /const clearance = height > 0 \? height : 0/);
  assert.doesNotMatch(marketplace, /height \+ 24/);
  assert.match(marketplace, /styles\.feedArea, \{ marginBottom: bottomNavHeight \}/);
  assert.match(bottomNav, /position: "absolute", left: 0, right: 0, bottom: 0,\s*paddingHorizontal: 14,\s*paddingTop: 10,\s*paddingBottom: 10/);
  assert.match(marketplace, /snapToInterval=\{pageHeight\}/);
  assert.match(marketplace, /itemVisiblePercentThreshold: 80/);
  assert.match(marketplace, /getItemLayout=\{\(_, index\) => \(\{ length: pageHeight, offset: pageHeight \* index, index \}\)\}/);
  assert.match(marketplace, /feedPage: \{[^}]*maxWidth: 680[^}]*alignSelf: "center"/);
});

test("Marketplace keeps its blue header and floating bottom navigation", () => {
  assert.match(marketplace, /header: \{[^}]*backgroundColor: theme\.colors\.primary/);
  assert.match(marketplace, /const MARKETPLACE_HEADER_HEIGHT = 58/);
  assert.match(marketplace, /bottomBlueBand: \{[^}]*height: MARKETPLACE_HEADER_HEIGHT, backgroundColor: theme\.colors\.primary/);
  assert.match(marketplace, /header: \{ height: MARKETPLACE_HEADER_HEIGHT,/);
  assert.doesNotMatch(marketplace, /<BottomNav[^>]*variant=/);
  assert.match(marketplace, /feedArea: \{[^}]*borderBottomWidth: StyleSheet\.hairlineWidth/);
  assert.match(marketplace, /feedArea: \{[^}]*borderBottomColor: theme\.colors\.primary/);
  assert.match(marketplace, /styles\.feedArea, \{ marginBottom: bottomNavHeight \}/);
  assert.match(marketplace, /contentFit="contain"\s+contentPosition="center"/);
  assert.match(marketplace, /objectFit: "contain", objectPosition: "center"/);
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
  assert.match(marketplace, /label="Partager"[\s\S]*?compact=\{compactActions\}/);
  assert.match(marketplace, /actionLabelCompact: \{ fontSize: 8 \}/);
});

test("Marketplace profile and social actions stay in a right-side vertical rail", () => {
  assert.match(marketplace, /actionRail: \{ position: "absolute", right: 8, bottom: 18, width: 56, flexDirection: "column"/);
  assert.match(marketplace, /const compactActions = pageHeight < 500/);
  assert.match(marketplace, /actionRailCompact: \{ bottom: 18, gap: 4 \}/);
  assert.match(marketplace, /actionButtonCompact: \{ minHeight: 0 \}/);
  assert.match(marketplace, /actionIconCompact: \{ width: 32, height: 32 \}/);
  assert.match(marketplace, /sellerAvatarWrap/);
  for (const action of ["like", "comments", "chat", "share"]) {
    assert.match(marketplace, new RegExp(`testID=\\{\\x60mk-${action}-`));
  }
});

test("Marketplace product summary and full images stay visible above the bottom navigation", () => {
  assert.match(marketplace, /listingDetails: \{ position: "absolute", left: 0, right: 72, bottom: 18,/);
  assert.match(marketplace, /actionRail: \{ position: "absolute", right: 8, bottom: 18, width: 56/);
  assert.doesNotMatch(marketplace, /listingDetails: \{[^}]*backgroundColor/);
  assert.match(marketplace, /mediaStage: \{ flex: 1, minHeight: 220,/);
  assert.match(marketplace, /contentFit="contain"/);
  assert.match(marketplace, /objectFit: "contain"/);
  assert.match(marketplace, /mediaCount: \{ marginLeft: "auto", marginTop: 12,/);
  assert.doesNotMatch(marketplace, /mediaStageExpanded/);
  assert.match(marketplace, /detailsExpanded \? "Voir moins" : "Voir plus"/);
  assert.match(marketplace, /numberOfLines=\{detailsExpanded \? 5 : 2\}[\s\S]*?testID=\{`mk-desc-/);
});

test("Shared listing URL identifies the selected product", () => {
  const url = flow.marketplaceListingUrl("listing-45", "https://spiloveure.org");
  assert.equal(url, "https://spiloveure.org/marketplace?listing_id=listing-45");
  assert.match(flow.marketplaceShareMessage("Laptop", 320000, "FCFA", url), /listing_id=listing-45/);
});

test("A single like updates the heart and count before the API responds", async () => {
  let resolveRequest;
  const changes = [];
  let requestCount = 0;
  const controller = marketplaceLikes.createMarketplaceLikeController({
    request: () => {
      requestCount += 1;
      return new Promise(resolve => { resolveRequest = resolve; });
    },
    onChange: (_id, state) => changes.push(state),
    onError: error => { throw error; },
  });
  const listing = { id: "listing-1", liked_by_me: false, likes_count: 4 };

  const request = controller.toggle(listing);
  assertLikeState(changes[0], { liked_by_me: true, likes_count: 5 });
  assert.equal(requestCount, 1);

  resolveRequest({ liked_by_me: true, likes_count: 5 });
  assert.equal(await request, true);
  assertLikeState(changes.at(-1), { liked_by_me: true, likes_count: 5 });
});

test("Double taps like a listing once and never start concurrent requests", async () => {
  let resolveRequest;
  let requestCount = 0;
  const controller = marketplaceLikes.createMarketplaceLikeController({
    request: () => {
      requestCount += 1;
      return new Promise(resolve => { resolveRequest = resolve; });
    },
    onChange: () => {},
    onError: error => { throw error; },
  });
  const listing = { id: "listing-2", liked_by_me: false, likes_count: 1 };

  const first = controller.toggle(listing, true);
  const second = controller.toggle(listing, true);
  assert.equal(await second, false);
  assert.equal(requestCount, 1);
  resolveRequest({ liked_by_me: true, likes_count: 2 });
  assert.equal(await first, true);

  assert.equal(await controller.toggle(listing, true), false);
  assert.equal(requestCount, 1);
});

test("A slow like stays optimistic and ignores another heart tap", async () => {
  let resolveRequest;
  let requestCount = 0;
  const changes = [];
  const controller = marketplaceLikes.createMarketplaceLikeController({
    request: () => {
      requestCount += 1;
      return new Promise(resolve => { resolveRequest = resolve; });
    },
    onChange: (_id, state) => changes.push(state),
    onError: error => { throw error; },
  });
  const listing = { id: "listing-3", liked_by_me: false, likes_count: 0 };

  const first = controller.toggle(listing);
  assert.equal(await controller.toggle(listing), false);
  assertLikeState(changes, [{ liked_by_me: true, likes_count: 1 }]);
  assert.equal(requestCount, 1);
  assertLikeState(controller.sync([{ ...listing }])[0], {
    id: "listing-3", liked_by_me: true, likes_count: 1,
  });

  resolveRequest({ liked_by_me: true, likes_count: 1 });
  assert.equal(await first, true);
});

test("A failed like restores confirmed values, reports an error, and can retry", async () => {
  const changes = [];
  const errors = [];
  let requestCount = 0;
  const controller = marketplaceLikes.createMarketplaceLikeController({
    request: async () => {
      requestCount += 1;
      if (requestCount === 1) throw new Error("Connexion interrompue");
      return { liked_by_me: true, likes_count: 8 };
    },
    onChange: (_id, state) => changes.push(state),
    onError: error => errors.push(error),
  });
  const listing = { id: "listing-4", liked_by_me: false, likes_count: 7 };

  assert.equal(await controller.toggle(listing), false);
  assertLikeState(changes, [
    { liked_by_me: true, likes_count: 8 },
    { liked_by_me: false, likes_count: 7 },
  ]);
  assert.equal(errors[0].message, "Connexion interrompue");

  assert.equal(await controller.toggle(listing), true);
  assertLikeState(changes.at(-1), { liked_by_me: true, likes_count: 8 });
  assert.equal(requestCount, 2);
});
