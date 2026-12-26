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

for (const segments of [
  ["admin-entry"],
  ["(admin)", "index"],
  ["(admin)", "fees"],
  ["(auth)", "login"],
  ["(auth)", "forgot-password"],
]) {
  assert.equal(isAllowedAdminConsoleRoute(segments), true, segments.join("/"));
}
for (const segments of [
  ["index"],
  ["(app)", "dashboard"],
  ["(auth)", "register"],
  ["marketplace"],
]) {
  assert.equal(isAllowedAdminConsoleRoute(segments), false, segments.join("/"));
}

const rootLayout = read("frontend/app/_layout.tsx");
const index = read("frontend/app/index.tsx");
const login = read("frontend/app/(auth)/login.tsx");
const adminEntry = read("frontend/app/admin-entry.tsx");
const api = read("frontend/src/api.ts");
const sideMenu = read("frontend/src/components/SideMenu.tsx");
const caddy = read("deploy/hostinger/Caddyfile");
const backendExample = read("deploy/hostinger/backend.env.example");
const backendAuth = read("backend/auth.py");
const backendLogin = read("backend/account_login.py");
const adminConsole = read("backend/admin_console.py");

assert.match(rootLayout, /isAdminConsoleHost\(window\.location\.hostname\)/);
assert.match(rootLayout, /isAllowedAdminConsoleRoute\(segments\)/);
assert.match(rootLayout, /router\.replace\("\/admin-entry"/);
assert.match(index, /isAdminConsoleHost\(hostname\)/);
assert.match(index, /router\.replace\("\/admin-entry"/);
assert.match(login, /isAdminConsoleHost\(hostname\) \? "\/admin-entry" : "\/\(app\)\/dashboard"/);
assert.match(api, /isAdminConsoleHost\(window\.location\.hostname\)/);
assert.match(api, /return window\.location\.origin/);
assert.match(api, /export function getApiBaseUrl/);
assert.doesNotMatch(sideMenu, /AdminTwoFactorGate|menu-admin-level-trigger/);
assert.match(rootLayout, /segments\[0\] === "\(admin\)" && !onAdminConsole/);
assert.match(adminEntry, /user\.role !== "admin"/);
assert.match(adminEntry, /<AdminTwoFactorGate/);
assert.match(adminEntry, /setAdminStepUpToken\(token, expiresIn\)/);
assert.match(adminEntry, /router\.replace\("\/\(admin\)"/);
assert.match(caddy, /\{\$DOMAIN\}, adminbiz\.spiloveure\.org \{/);
assert.match(caddy, /handle \/api\/\*[\s\S]*?reverse_proxy backend:8001[\s\S]*?header_up Host \{http\.request\.host\}/);
assert.match(backendExample, /CORS_ORIGINS=https:\/\/spiloveure\.org,https:\/\/adminbiz\.spiloveure\.org/);
assert.match(backendLogin, /user\.get\("role"\) == "admin" and not is_admin_console_request\(request, require_origin=True\)/);
assert.match(adminConsole, /ADMIN_CONSOLE_HOSTNAME = "adminbiz\.spiloveure\.org"/);
assert.match(backendAuth, /user\.get\("role"\) == "admin" and not is_admin_console_request\(request\)/);
assert.match(backendAuth, /if user\.get\("role"\) != "admin":/);
assert.match(backendAuth, /if not mfa or not mfa\.get\("totp_enabled"\):/);
assert.match(backendAuth, /if not x_admin_step_up:/);

console.log("Admin subdomain routing and existing admin protections are verified.");
