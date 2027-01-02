const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const root = path.join(__dirname, "..");
const popup = fs.readFileSync(path.join(root, "src/components/LoginAnnouncementPopup.tsx"), "utf8");
const announcementLinks = fs.readFileSync(path.join(root, "src/components/announcementLinks.ts"), "utf8");
const announcementCache = fs.readFileSync(path.join(root, "src/announcements/cache.ts"), "utf8");
const backgroundSync = fs.readFileSync(path.join(root, "src/components/OfflinePublicContentSync.tsx"), "utf8");
const layout = fs.readFileSync(path.join(root, "app/(app)/_layout.tsx"), "utf8");
const backend = fs.readFileSync(path.join(root, "../backend/server.py"), "utf8");

function loadAnnouncementLinkParser() {
  const compiled = ts.transpileModule(announcementLinks, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, { module, exports: module.exports });
  return module.exports.splitAnnouncementMessage;
}

function loadAnnouncementCache() {
  const stored = new Map();
  let resolveResponse;
  let requests = 0;
  const response = new Promise(resolve => { resolveResponse = resolve; });
  const storage = {
    async getItem(key, fallback) {
      return stored.has(key) ? stored.get(key) : fallback;
    },
    async setItem(key, value) {
      stored.set(key, value);
      return true;
    },
  };
  const compiled = ts.transpileModule(announcementCache, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    Date,
    JSON,
    Map,
    Promise,
    encodeURIComponent,
    require(name) {
      if (name === "@/src/api") {
        return { api: { get: path => {
          assert.equal(path, "/announcements");
          requests++;
          return response;
        } } };
      }
      if (name === "@/src/utils/storage") return { storage };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  return {
    cache: module.exports,
    stored,
    resolveResponse,
    requestCount: () => requests,
  };
}

test("announcement messages preserve plain text and split HTTP(S) links cleanly", () => {
  const split = loadAnnouncementLinkParser();
  const cases = [
    ["https://example.com/path", [{ type: "link", value: "https://example.com/path" }]],
    [
      "Visitez https://example.com/a(b),\nPuis 👋 https://secure.example.org.",
      [
        { type: "text", value: "Visitez " },
        { type: "link", value: "https://example.com/a(b)" },
        { type: "text", value: ",\nPuis 👋 " },
        { type: "link", value: "https://secure.example.org" },
        { type: "text", value: "." },
      ],
    ],
    ["Aucun lien ici\n🙂", [{ type: "text", value: "Aucun lien ici\n🙂" }]],
  ];

  for (const [message, expected] of cases) {
    assert.deepEqual(JSON.parse(JSON.stringify(split(message))), expected);
  }
});

test("announcement links open safely and support long-press clipboard feedback", () => {
  assert.match(popup, /window\.open\(parsed\.href,\s*"_blank",\s*"noopener,noreferrer"\)/);
  assert.match(popup, /Linking\.openURL\(parsed\.href\)/);
  assert.match(popup, /parsed\.protocol !== "http:" && parsed\.protocol !== "https:"/);
  assert.match(popup, /onLongPress=\{\(\) => void copyAnnouncementLink\(part\.value\)\}/);
  assert.match(popup, /Clipboard\.setStringAsync\(url\)/);
  assert.match(popup, /Lien copié dans le presse-papiers\./);
  assert.match(popup, /accessibilityLiveRegion="polite"/);
});

test("login announcement popup loads the existing active-announcements endpoint", () => {
  assert.match(announcementCache, /api\.get<unknown>\("\/announcements"\)/);
  assert.match(popup, /preloadAnnouncements\(userId\)/);
  assert.match(popup, /if \(result\.length === 0\) finish\(\)/);
});

test("announcements are cached per account and preloaded without blocking the page", () => {
  assert.match(announcementCache, /CACHE_KEY_PREFIX/);
  assert.match(announcementCache, /encodeURIComponent\(userId\)/);
  assert.match(announcementCache, /CACHE_TTL_MS/);
  assert.match(backgroundSync, /preloadAnnouncements\(userId\)/);
  assert.match(popup, /getCachedAnnouncements\(userId\)/);
  assert.match(popup, /window\.addEventListener\("online"/);
  assert.match(popup, /const visible = !completed && announcements\.length > 0/);
  assert.doesNotMatch(popup, /Chargement des annonces|login-announcement-loading/);
});

test("announcement preloads are deduplicated and cache only public announcement fields per account", async () => {
  const harness = loadAnnouncementCache();
  const firstRequest = harness.cache.preloadAnnouncements("user-a");
  const secondRequest = harness.cache.preloadAnnouncements("user-a");
  await Promise.resolve();
  assert.equal(harness.requestCount(), 1);

  harness.resolveResponse([
    {
      id: "notice-1",
      title: "Important",
      message: "Message public",
      priority: "importante",
      email: "private@example.invalid",
    },
    { id: "notice-old", message: "Désactivée", active: false },
    { id: "notice-expired", message: "Expirée", ends_at: "2000-01-01T00:00:00Z" },
  ]);

  const [first, second] = await Promise.all([firstRequest, secondRequest]);
  assert.deepEqual(JSON.parse(JSON.stringify(first)), [
    { id: "notice-1", title: "Important", message: "Message public", priority: "importante" },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(second)), JSON.parse(JSON.stringify(first)));
  assert.deepEqual(
    JSON.parse(JSON.stringify(await harness.cache.getCachedAnnouncements("user-a"))),
    JSON.parse(JSON.stringify(first)),
  );
  assert.equal(await harness.cache.getCachedAnnouncements("user-b"), null);
  assert.equal(JSON.stringify(first).includes("private@example.invalid"), false);
});

test("each announcement is fully readable in a bounded, scrollable modal", () => {
  assert.match(popup, /<Modal\s+transparent/);
  assert.match(popup, /maxHeight: "100%"/);
  assert.match(popup, /minHeight: 0/);
  assert.match(popup, /<ScrollView[\s\S]*?testID="login-announcement-message-scroll"/);
  assert.match(
    popup,
    /testID="login-announcement-message"[\s\S]*?splitAnnouncementMessage\(announcement\.message\)/,
  );
  assert.doesNotMatch(popup, /numberOfLines=\{[^}]+\}[\s\S]*?announcement\.message/);
});

test("announcement heading is centered and compact while the message can use available space", () => {
  assert.match(popup, /headerCounter:\s*\{\s*width: 40/);
  assert.match(popup, /headerIconSlot:\s*\{\s*width: 40/);
  assert.match(popup, /headerLabel:\s*\{[^}]*textAlign: "center"/);
  assert.match(popup, /heading:\s*\{[^}]*alignItems: "center"/);
  assert.match(
    popup,
    /title:\s*\{[^}]*fontSize: 18,[\s\S]*?textAlign: "center"/,
  );
  assert.match(
    popup,
    /messageScroll:\s*\{[^}]*flexGrow: 1,[\s\S]*?minHeight: 0/,
  );
  assert.match(
    popup,
    /<View style=\{styles\.footer\}>[\s\S]*?testID="login-announcement-thanks"/,
  );
});

test("Merci advances through the announcement queue and closes only after the last item", () => {
  assert.match(popup, /currentIndex \+ 1 < announcements\.length/);
  assert.match(popup, /testID="login-announcement-thanks"/);
  assert.match(popup, /accessibilityLabel="Merci"/);
  assert.match(popup, /onPress=\{acknowledge\}/);
  assert.doesNotMatch(popup, /sessionStorage|AsyncStorage|secureSet/);
});

test("a fresh authenticated session fetches announcements once and waits before other popups", () => {
  assert.match(layout, /<LoginAnnouncementPopup\s+key=\{user\.id\}\s+userId=\{user\.id\}/);
  assert.match(layout, /onDone=\{\(\) => setAnnouncementsDone\(true\)\}/);
  assert.match(layout, /\}, \[user\?\.id\]\)/);
  assert.match(layout, /user && inAppGroup && \([\s\S]*?<LoginAnnouncementPopup/);
  assert.match(layout, /const canShowCommunityPopup = isActivated \|\| isPending/);
  assert.match(layout, /canShowCommunityPopup && announcementsDone && <CommunityPopup/);
  assert.match(layout, /isActivated && announcementsDone && <SupportGroupPopup/);
  assert.match(layout, /announcementsDone && <PushBootstrap/);
  assert.match(layout, /announcementsDone && <NotificationToaster/);
});

test("inactive, future, expired, or deleted announcements are excluded by the existing API", () => {
  assert.match(backend, /@api\.get\("\/announcements"\)[\s\S]*?db\.announcements\.find\(\s*\{"active": True\}/);
  assert.match(backend, /if a\.get\("starts_at"\) and a\["starts_at"\] > now:\s+continue/);
  assert.match(backend, /if a\.get\("ends_at"\) and a\["ends_at"\] < now:\s+continue/);
  assert.match(backend, /@admin_router\.delete\("\/announcements\/\{aid\}"\)[\s\S]*?db\.announcements\.delete_one/);
});
