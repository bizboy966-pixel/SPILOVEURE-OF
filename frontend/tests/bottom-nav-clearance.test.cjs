const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const frontendRoot = path.join(__dirname, "..");
const read = (relativePath) =>
  fs.readFileSync(path.join(frontendRoot, relativePath), "utf8");

test("floating navigation includes device safe-area space in its actual position", () => {
  const nav = read("src/components/BottomNav.tsx");
  const sizing = read("src/components/floatingBottomNavStyles.ts");
  const layout = read("app/(app)/_layout.tsx");
  const clearance = read("src/components/BottomNavClearance.tsx");

  assert.match(nav, /useSafeAreaInsets/);
  assert.match(nav, /bottom:\s*bottomInset/);
  assert.match(nav, /layout\.height\)\s*\+\s*bottomInset/);
  assert.match(nav, /const measuredHeight = docked \? height - bottomInset : height/);
  assert.match(nav, /register\(navMeasurementKey,\s*measuredHeight\)/);
  assert.match(nav, /bottomInsetOverride\?: number/);
  assert.match(sizing, /export function floatingBottomNavBottomInset[\s\S]*Platform\.OS\s*===\s*"web"\s*\?\s*34/);
  assert.match(sizing, /FLOATING_NAV_WEB_VISUAL_BOTTOM_INSET\s*=\s*6/);
  assert.match(sizing, /export function floatingBottomNavVisualBottomInset[\s\S]*Platform\.OS\s*===\s*"web"[\s\S]*FLOATING_NAV_WEB_VISUAL_BOTTOM_INSET/);
  assert.match(nav, /floatingBottomNavVisualBottomInset\(insets\.bottom\)/);
  assert.match(sizing, /FLOATING_NAV_WEB_CONTENT_GAP\s*=\s*40/);
  assert.match(sizing, /floatingBottomNavContentGap\(\)[\s\S]*Platform\.OS\s*===\s*"web"\s*\?\s*FLOATING_NAV_WEB_CONTENT_GAP/);
  assert.match(sizing, /FLOATING_NAV_ESTIMATED_HEIGHT[\s\S]*FLOATING_NAV_CONTENT_GAP/);
  assert.match(clearance, /height \+ floatingBottomNavContentGap\(\)/);
  assert.match(layout, /<BottomNavClearanceProvider>[\s\S]*<Stack/);
});

test("scrolling screens with the shared bottom navigation reserve its clearance", () => {
  const screens = [
    "app/(app)/dashboard.tsx",
    "app/(app)/profile.tsx",
    "app/(app)/tasks.tsx",
    "app/(app)/tasks-more.tsx",
    "app/(app)/notifications.tsx",
    "app/(app)/services-all.tsx",
  ];

  for (const screenPath of screens) {
    const source = read(screenPath);
    assert.match(source, /<BottomNav\b/, `${screenPath} should keep the shared navigation`);
    assert.match(source, /useBottomNavContentPadding\(\)/, `${screenPath} should use the measured bar height`);
    assert.match(source, /paddingBottom:\s*(?:user\s*\?\s*)?bottomNavPadding/, `${screenPath} should apply the calculated spacing`);
  }

  const marketplace = read("app/(app)/marketplace.tsx");
  assert.match(marketplace, /<BottomNav[\s\S]{0,160}onHeightChange=/);
  assert.match(marketplace, /bottomInsetOverride=\{parentSafeAreaIncludesBottom \? 0 : undefined\}/);
  assert.match(marketplace, /setBottomNavHeight\(previous\s*=>\s*previous\s*===\s*clearance\s*\?\s*previous\s*:\s*clearance\)/);
});

test("short screens with the shared navigation can scroll their content above it", () => {
  for (const screenPath of [
    "app/(app)/coupons.tsx",
    "src/components/ComingSoonScreen.tsx",
  ]) {
    const source = read(screenPath);
    assert.match(source, /<ScrollView/);
    assert.match(source, /useBottomNavContentPadding\(\)/);
    assert.match(source, /paddingBottom:\s*bottomNavPadding/);
    assert.match(source, /<BottomNav\s*\/>/);
  }
});

test("screens without the shared navigation do not inherit its extra clearance", () => {
  for (const screenPath of [
    "app/(app)/withdrawal.tsx",
    "app/(app)/wallet.tsx",
    "app/(app)/settings.tsx",
  ]) {
    const source = read(screenPath);
    assert.doesNotMatch(source, /<BottomNav\b/);
    assert.doesNotMatch(source, /floatingBottomNavContentPadding/);
    assert.match(source, /paddingBottom:\s*60/);
  }
});
