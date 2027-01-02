const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");

test("pending users get four nav destinations and no paid missions card", () => {
  const nav = read("frontend/src/components/BottomNav.tsx");
  const tasks = read("frontend/app/(app)/tasks.tsx");
  const layout = read("frontend/app/(app)/_layout.tsx");
  const activationGuard = read("frontend/src/components/ActivationGuard.tsx");
  const landingStyles = read("frontend/src/components/landing-redesign/landingStyles.ts");
  const pendingNav = nav.split("const PendingBottomNav")[1].split("const ActiveBottomNav")[0];

  for (const id of ["bottom-nav-home", "bottom-nav-activation", "bottom-nav-tasks", "bottom-nav-history"]) {
    assert.ok(nav.includes(`testID="${id}"`), `missing pending nav item ${id}`);
  }
  assert.match(pendingNav, /style=\{styles\.item\}[\s\S]{0,180}accessibilityLabel="Activation"/);
  assert.match(pendingNav, /<Ionicons name="lock-closed" size=\{22\} color=\{activationActive/);
  assert.match(pendingNav, /style=\{\[styles\.bar, styles\.pendingBar\]\}/);
  assert.match(nav, /pendingBar:\s*\{\s*borderRadius:\s*28\s*\}/);
  assert.match(landingStyles, /loginAction:\s*\{[^}]*borderRadius:\s*28/);
  assert.match(landingStyles, /registerAction:\s*\{[^}]*borderRadius:\s*28/);
  assert.doesNotMatch(pendingNav, /styles\.centreSlot|styles\.centreBtn|styles\.centreLabel/);
  assert.match(nav, /router\.push\("\/\(app\)\/tasks" as any\)/);
  assert.match(tasks, /MAIN_CARDS\.filter\(\(card\) => card\.key !== "missions"\)/);
  assert.match(tasks, /Vous pouvez aimer et commenter, sans rémunération/);
  assert.match(tasks, /Publicité rémunérée/);
  assert.match(tasks, /paiement suit la validation admin/);
  assert.match(layout, /"ads", "tasks", "tasks-more", "task-earnings"/);
  assert.match(activationGuard, /"\/\(app\)\/ads"/);
  assert.match(activationGuard, /"\/\(app\)\/tasks-more"/);
  assert.match(activationGuard, /"\/\(app\)\/task-earnings"/);
  assert.doesNotMatch(activationGuard, /"\/\(app\)\/missions"/);
});

test("pending users can browse Marketplace but cannot publish ads or listings", () => {
  const layout = read("frontend/app/(app)/_layout.tsx");
  const activationGuard = read("frontend/src/components/ActivationGuard.tsx");
  const dashboard = read("frontend/app/(app)/dashboard.tsx");
  const home = read("frontend/src/components/UnactivatedHomeSections.tsx");
  const marketplace = read("frontend/app/(app)/marketplace.tsx");
  const ads = read("frontend/app/(app)/ads.tsx");
  const backend = read("backend/marketplace.py");

  assert.match(layout, /"task-earnings", "marketplace"/);
  assert.match(activationGuard, /"\/\(app\)\/marketplace"/);
  assert.match(dashboard, /onMarketplacePress=\{\(\) => guardedNavigate\("\/\(app\)\/marketplace"\)\}/);
  assert.match(home, /testID="unactivated-service-marketplace"/);
  assert.match(home, /<View style=\{styles\.servicesGrid\}>[\s\S]*?testID="unactivated-service-marketplace"/);
  assert.match(home, /width: "23%",[\s\S]*aspectRatio: 0\.9,[\s\S]*backgroundColor: theme\.colors\.surface/);
  assert.match(home, /<Ionicons name="cart" size=\{22\} color="#F59E0B" \/>/);
  assert.doesNotMatch(home, /marketplaceDescription|chevron-forward" size=\{20\}/);
  assert.doesNotMatch(home, /slideCount|\/ 06/);
  assert.match(marketplace, /!isPending \? \([\s\S]*?testID="mk-create"/);
  assert.match(ads, /!isPending \? \([\s\S]*?testID="ads-create"/);
  assert.match(backend, /async def public_feed[\s\S]*?user=Depends\(get_current_user\)/);
  assert.match(backend, /async def toggle_listing_like[\s\S]*?user=Depends\(get_current_user\)/);
  assert.match(backend, /async def add_listing_comment[\s\S]*?user=Depends\(get_current_user\)/);
});

test("campaign history reads are allowed for onboarding accounts and share the standard fixed nav", () => {
  const policy = read("backend/identity_policy.py");
  const identityTests = read("backend/tests/test_identity.py");
  const history = read("frontend/app/(app)/campaign-history.tsx");
  const nav = read("frontend/src/components/BottomNav.tsx");

  assert.match(policy, /method == "GET" and path in \("\/api\/ads\/mine", "\/api\/special-tasks\/mine"\)/);
  assert.match(identityTests, /for path in \("\/api\/ads\/mine", "\/api\/special-tasks\/mine"\):[\s\S]*?assert onboarding_path_allowed\(path, "GET"\)[\s\S]*?assert not onboarding_path_allowed\(path, "POST"\)/);
  assert.match(history, /api\.get<\{ items: Campaign\[\] \}>\("\/ads\/mine"\)/);
  assert.match(history, /api\.get<\{ items: Campaign\[\] \}>\("\/special-tasks\/mine"\)/);
  assert.match(history, /<View style=\{styles\.safe\}>[\s\S]*?<BottomNav \/>[\s\S]*?<\/View>\s*\);/);
  assert.match(history, /<SafeAreaView edges=\{\["top"\]\} style=\{styles\.headerSafeArea\}>/);
  assert.match(nav, /<PendingBottomNav \{\.\.\.props\} \/>[\s\S]*?<ActiveBottomNav \{\.\.\.props\} \/>/);
});

test("pending users receive the community invite once per account session", () => {
  const layout = read("frontend/app/(app)/_layout.tsx");
  const popup = read("frontend/src/components/CommunityPopup.tsx");
  assert.match(layout, /const canShowCommunityPopup = isActivated \|\| isPending/);
  assert.match(layout, /canShowCommunityPopup && announcementsDone && <CommunityPopup/);
  assert.match(popup, /function hasSeen\(userId: string\)/);
  assert.match(popup, /getItem\(`\$\{SESSION_KEY\}:\$\{userId\}`\)/);
  assert.match(popup, /setItem\(`\$\{SESSION_KEY\}:\$\{userId\}`, "1"\)/);
});

test("pending menu exposes only special-task earnings and withdrawal asks for activation", () => {
  const menu = read("frontend/src/components/SideMenu.tsx");
  const earnings = read("frontend/app/(app)/task-earnings.tsx");

  assert.match(menu, /const isPending = user\?\.role !== "admin" && user\?\.status === "pending"/);
  assert.match(menu, /menu\.task_earnings/);
  assert.match(menu, /path: "\/\(app\)\/task-earnings"/);
  assert.match(menu, /!isPending \? \(/);
  assert.match(earnings, /showModal\("Activez votre compte pour retirer les gains de tâches spéciales\."\)/);
  assert.match(earnings, /api\.get<EarningsResponse>\("\/special-tasks\/earnings"\)/);
  assert.match(earnings, /task-earnings-tab-history/);
});

test("special-task proof waits for admin approval and admin can review it", () => {
  const taskPage = read("frontend/app/(app)/tasks-more.tsx");
  const backend = read("backend/special_tasks.py");
  const admin = read("frontend/src/adminScreens/AdminHome.tsx");
  const ads = read("backend/ads.py");

  assert.match(taskPage, /r\.review_required \|\| r\.status === "pending_admin_review"/);
  assert.match(backend, /completion_status = "pending_admin_review" if requires_admin_review else "approved"/);
  assert.match(backend, /@admin\.post\(\s*"\/special-task-completions\/\{completion_id\}\/approve"/);
  assert.match(admin, /admin-special-task-proof-approve-/);
  assert.match(admin, /admin-special-task-proof-reject-/);
  assert.match(ads, /reward = None if _is_unactivated_user\(user\) else await _credit_reactor/);
  assert.match(ads, /async def add_comment[\s\S]*?user=Depends\(get_current_user\)/);
});
