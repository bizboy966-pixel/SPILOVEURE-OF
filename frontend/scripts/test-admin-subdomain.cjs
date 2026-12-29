const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "../..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");
const hostSource = read("frontend/src/adminConsoleHost.ts");
const compiledHost = ts.transpileModule(hostSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const hostModule = { exports: {} };
new Function("exports", "module", compiledHost)(hostModule.exports, hostModule);
const { ADMIN_CONSOLE_HOSTNAME, isAdminConsoleHost, isAllowedAdminConsoleRoute } = hostModule.exports;

assert.equal(ADMIN_CONSOLE_HOSTNAME, "adminbiz.spiloveure.org");
assert.equal(isAdminConsoleHost("adminbiz.spiloveure.org"), true);
assert.equal(isAdminConsoleHost("ADMINBIZ.SPILOVEURE.ORG."), true);
assert.equal(isAdminConsoleHost("spiloveure.org"), false);
assert.equal(isAdminConsoleHost("adminbiz.spiloveure.org.attacker.test"), false);
// Typed by hand, the console address opens nothing of the panel.
assert.equal(isAllowedAdminConsoleRoute(["admin-entry"], false, false), false);
assert.equal(isAllowedAdminConsoleRoute(["(admin)"], false, true), false);
assert.equal(isAllowedAdminConsoleRoute(["(auth)", "login"], false, true), false);
assert.equal(isAllowedAdminConsoleRoute(["(app)", "dashboard"], true, true), false);
assert.equal(isAllowedAdminConsoleRoute(["admin-entry"], false, true), true);
assert.equal(isAllowedAdminConsoleRoute(["(admin)", "fees"], true, false), true);

const subdomainSource = read("frontend/src/siteSubdomainRouting.ts");
const compiledSubdomains = ts.transpileModule(subdomainSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const subdomainModule = { exports: {} };
new Function("exports", "module", compiledSubdomains)(subdomainModule.exports, subdomainModule);
const {
  getUserSubdomainDestination,
  getUserSubdomainHostForRoute,
  getUserSubdomainRedirectUrl,
} = subdomainModule.exports;
assert.equal(getUserSubdomainDestination("chat.spiloveure.org"), "/messenger");
assert.equal(getUserSubdomainDestination("CHAT.SPILOVEURE.ORG."), "/messenger");
assert.equal(getUserSubdomainDestination("retrait.spiloveure.org"), "/(app)/withdrawal");
assert.equal(getUserSubdomainDestination("adminbiz.spiloveure.org"), null);
assert.equal(getUserSubdomainDestination("spiloveure.org"), null);
assert.equal(getUserSubdomainDestination("chat.spiloveure.org.attacker.test"), null);
assert.equal(getUserSubdomainHostForRoute(["(app)", "messenger"]), "chat.spiloveure.org");
assert.equal(getUserSubdomainHostForRoute(["(auth)", "login"]), null);
assert.equal(getUserSubdomainHostForRoute(["account-access"]), null);
const { getMainSiteIdentityUrl, getPostLoginDestination } = subdomainModule.exports;
assert.equal(
  getMainSiteIdentityUrl("https://retrait.spiloveure.org/withdrawal", ["(auth)", "login"], "/login"),
  "https://spiloveure.org/login?next=retrait",
);
assert.equal(
  getMainSiteIdentityUrl("https://chat.spiloveure.org/messenger", ["account-access"], "/account-access?source=chat"),
  "https://spiloveure.org/account-access?source=chat&next=chat",
);
assert.equal(getMainSiteIdentityUrl("https://spiloveure.org/login", ["(auth)", "login"], "/login"), null);
assert.equal(getMainSiteIdentityUrl("https://adminbiz.spiloveure.org/login", ["(auth)", "login"], "/login"), null);
assert.equal(getMainSiteIdentityUrl("https://chat.spiloveure.org/messenger", ["(app)", "messenger"], "/messenger"), null);
assert.equal(getPostLoginDestination("chat"), "/messenger");
assert.equal(getPostLoginDestination("https://attacker.test"), null);
assert.equal(getUserSubdomainHostForRoute(["(app)", "withdrawal"]), "retrait.spiloveure.org");
assert.equal(getUserSubdomainHostForRoute(["(app)", "dashboard"]), null);
assert.equal(
  getUserSubdomainRedirectUrl("https://spiloveure.org/withdrawal?tab=history", "retrait.spiloveure.org"),
  "https://retrait.spiloveure.org/withdrawal?tab=history",
);
assert.equal(
  getUserSubdomainRedirectUrl("https://preview.example.test/messenger", "chat.spiloveure.org"),
  null,
);
assert.equal(
  getUserSubdomainRedirectUrl("https://spiloveure.org/dashboard", "chat.spiloveure.org", "/messenger?conversation=c1"),
  "https://chat.spiloveure.org/messenger?conversation=c1",
);

const rootLayout = read("frontend/app/_layout.tsx");
const appLayout = read("frontend/app/(app)/_layout.tsx");
const index = read("frontend/app/index.tsx");
const login = read("frontend/app/(auth)/login.tsx");
const adminEntry = read("frontend/app/admin-entry.tsx");
const api = read("frontend/src/api.ts");
const withdrawal = read("frontend/app/(app)/withdrawal.tsx");
const bottomNav = read("frontend/src/components/BottomNav.tsx");
const sideMenu = read("frontend/src/components/SideMenu.tsx");
const caddy = read("deploy/hostinger/Caddyfile");
const backendExample = read("deploy/hostinger/backend.env.example");
const backendAuth = read("backend/auth.py");
const backendLogin = read("backend/account_login.py");
const corsPolicy = read("backend/cors_policy.py");
const messenger = read("backend/messenger.py");
const serverSource = read("backend/server.py");

assert.match(rootLayout, /isAdminConsoleHost\(window\.location\.hostname\)/);
assert.match(rootLayout, /isAllowedAdminConsoleRoute\(segments, !!getAdminStepUpToken\(\), hasAdminOpenRequest\(\)\)/);
assert.match(rootLayout, /getUserSubdomainHostForRoute\(segments/);
// Redirecting before the navigator mounts left every subdomain blank.
assert.match(rootLayout, /!navigationReady \|\|/);
assert.match(rootLayout, /getUserSubdomainRedirectUrl\(window\.location\.href/);
assert.match(appLayout, /getUserSubdomainHostForRoute\(segments/);
assert.match(appLayout, /window\.location\.replace\(subdomainRedirectUrl\)/);
assert.match(appLayout, /<ActivityIndicator size="large"/);
assert.match(rootLayout, /window\.location\.replace\(MEMBER_HOME_URL\)/);
assert.match(index, /isAdminConsoleHost\(hostname\)/);
assert.match(index, /window\.location\.replace\(MEMBER_HOME_URL\)/);
assert.match(index, /getUserSubdomainDestination\(hostname\)/);
assert.match(index, /Platform\.OS === "web" && typeof window !== "undefined"/);
assert.match(login, /const userDestination = getUserSubdomainDestination\(hostname\)/);
assert.match(login, /userDestination \|\| "\/\(app\)\/dashboard"/);
assert.match(login, /Platform\.OS === "web" && typeof window !== "undefined"/);
assert.match(login, /if \(userDestination === "\/messenger"\) await clearChatLogoutMarker\(\)/);
assert.match(api, /isAdminConsoleHost\(hostname\)/);
assert.match(api, /getUserSubdomainDestination\(hostname\)/);
assert.match(api, /return window\.location\.origin/);
assert.match(api, /export function getApiBaseUrl/);
const performStart = withdrawal.indexOf("const performSubmission = async (token: string, draft: WithdrawalDraft) => {");
const submitStart = withdrawal.indexOf("const submit = (token: string) => {", performStart);
const submitEnd = withdrawal.indexOf("\n  return (", submitStart);
const submitCatch = withdrawal.indexOf("} catch (e: any) {", performStart);
assert.ok(performStart >= 0 && submitStart > performStart && submitEnd > submitStart, "withdrawal submit flow should remain present");
assert.ok(submitCatch > performStart && submitCatch < submitStart, "withdrawal result handler should remain present");
assert.doesNotMatch(
  withdrawal.slice(performStart, submitEnd),
  /Alert\.alert\(/,
  "web withdrawal feedback must not depend on React Native Alert, which is a no-op on web",
);
assert.match(withdrawal, /testID="withdrawal-submit-feedback"/);
assert.match(withdrawal, /testID="withdrawal-submitting-row"/);
assert.match(withdrawal, /void performSubmission\(token, draft\)/);
assert.match(withdrawal, /submissionPollTimer\.current = setInterval/);
assert.match(withdrawal, /if \(hasPendingHistory\.current\) void refreshHistory\(\);\s*\}, 5000\)/);
assert.match(withdrawal, /ACTIVE_WITHDRAWAL_STATUSES\.has\(String\(h\.status/);
assert.match(
  withdrawal.slice(submitCatch, submitStart),
  /if \(e\?\.status === 409\) \{\s*await Promise\.all\(\[\s*refresh\(\)\.catch\(\(\) => \{\}\),\s*load\(\)\.catch\(\(\) => \{\}\),/,
  "a changed-balance conflict must refresh the wallet before asking the user to retry",
);
assert.match(withdrawal, /auto_dispatched === true/);
assert.doesNotMatch(
  withdrawal.slice(performStart, submitCatch),
  /await (?:refresh|load)\(/,
  "show the pending request without blocking on screen refreshes",
);
const withdrawalRouteStart = serverSource.indexOf('@api.post("/withdrawals")');
const withdrawalRouteEnd = serverSource.indexOf('@api.get("/withdrawals/mine")', withdrawalRouteStart);
const withdrawalRoute = serverSource.slice(withdrawalRouteStart, withdrawalRouteEnd);
assert.ok(
  withdrawalRoute.indexOf("await db.withdrawals.insert_one(wd_doc)") >= 0
    && withdrawalRoute.indexOf("await db.withdrawals.insert_one(wd_doc)")
      < withdrawalRoute.indexOf("dispatch_withdrawal(db, wd_doc)"),
  "the request must be stored before the provider call so the page can show it in progress",
);
assert.match(bottomNav, /getApiBaseUrl\(\)/);
assert.match(bottomNav, /getUserSubdomainRedirectUrl\(window\.location\.href, CHAT_SUBDOMAIN_HOST, route\)/);
assert.doesNotMatch(bottomNav, /process\.env\.EXPO_PUBLIC_BACKEND_URL/);
// The panel opens from the member menu on the main site, behind the second factor.
assert.match(sideMenu, /menu-admin-level-trigger/);
assert.match(sideMenu, /<AdminTwoFactorGate/);
assert.match(sideMenu, /openAdminConsole\(\)/);
assert.match(adminEntry, /user\.role !== "admin"/);
assert.match(adminEntry, /<AdminTwoFactorGate/);
assert.match(adminEntry, /setAdminStepUpToken\(token, expiresIn\)/);
assert.match(adminEntry, /router\.replace\("\/\(admin\)"/);
assert.match(caddy, /\{\$DOMAIN\}, adminbiz\.spiloveure\.org, chat\.spiloveure\.org, retrait\.spiloveure\.org \{/);
assert.match(caddy, /handle \/api\/\*[\s\S]*?reverse_proxy backend:8001[\s\S]*?header_up Host \{http\.request\.host\}/);
assert.match(backendExample, /CORS_ORIGINS=https:\/\/spiloveure\.org,https:\/\/adminbiz\.spiloveure\.org,https:\/\/chat\.spiloveure\.org,https:\/\/retrait\.spiloveure\.org/);
assert.match(corsPolicy, /def user_app_origins/);
assert.match(corsPolicy, /ADMIN_CONSOLE_ORIGIN_HOST = "adminbiz\.spiloveure\.org"/);
assert.match(messenger, /is_user_app_origin\(origin\)/);
assert.doesNotMatch(backendLogin, /is_admin_console_request/);
assert.doesNotMatch(backendAuth, /is_admin_console_request/);
assert.match(backendAuth, /if user\.get\("role"\) != "admin":/);
assert.match(backendAuth, /if not mfa or not mfa\.get\("totp_enabled"\):/);
assert.match(backendAuth, /if not x_admin_step_up:/);

console.log("Admin, Chat, and withdrawal subdomain routing and origin boundaries are verified.");

// The Chat opens in the loaded page only where its access code can be enforced.
{
  const compiled = ts.transpileModule(read("frontend/src/messenger/chatOrigin.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const load = (hostname, cookie) => {
    const module = { exports: {} };
    const fakeRequire = (name) => name === "react-native" ? { Platform: { OS: "web" } }
      : name.endsWith("siteSubdomainRouting") ? subdomainModule.exports : { default: {} };
    new Function("require", "exports", "module", "window", "document", "process", compiled)(
      fakeRequire, module.exports, module,
      { location: { hostname, href: `https://${hostname}/messenger` } }, { cookie }, { env: {} },
    );
    return module.exports;
  };
  assert.equal(load("spiloveure.org", "").chatOpensInPlace(), false);
  assert.equal(load("spiloveure.org", "spv_chat_app=locked").chatOpensInPlace(), false);
  assert.equal(load("spiloveure.org", "a=1; spv_chat_app=open").chatOpensInPlace(), true);
  assert.equal(load("chat.spiloveure.org", "spv_chat_app=open; spv_chat_main=locked").chatMainSiteUrl(),
    "https://spiloveure.org/messenger");
  // Codes on both addresses must not bounce between them.
  assert.equal(load("chat.spiloveure.org", "spv_chat_app=locked; spv_chat_main=locked").chatMainSiteUrl(), null);
  console.log("Chat opening respects the access code.");
}
