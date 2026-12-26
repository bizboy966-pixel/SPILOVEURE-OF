const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("main app menu no longer opens the admin panel", () => {
  const menu = read("src/components/SideMenu.tsx");
  assert.doesNotMatch(menu, /testID="menu-admin"/);
  assert.doesNotMatch(menu, /t\("menu\.admin"\)/);
  assert.doesNotMatch(menu, /menu-admin-level-trigger|AdminTwoFactorGate|setAdminStepUpToken/);
  const entry = read("app/admin-entry.tsx");
  assert.match(entry, /<AdminTwoFactorGate/);
  assert.match(entry, /setAdminStepUpToken\(token, expiresIn\)/);
});

test("the verification modal supports setup, TOTP and one-time backup codes", () => {
  const modal = read("src/components/admin/AdminTwoFactorGate.tsx");
  for (const text of ["/auth/admin-2fa/status", "/auth/admin-2fa/setup", "/auth/admin-2fa/confirm", "/auth/admin-2fa/verify", "backup_codes", "admin-2fa-username", "admin-2fa-code"]) {
    assert.ok(modal.includes(text), `${text} must be part of the 2FA flow`);
  }
  assert.match(modal, /Copier les codes/);
});

test("admin entry uses the subdomain and still requires a step-up token", () => {
  const layout = read("app/(admin)/_layout.tsx");
  const login = read("app/(auth)/login.tsx");
  const rootRoute = read("app/index.tsx");
  const rootLayout = read("app/_layout.tsx");
  const appLayout = read("app/(app)/_layout.tsx");
  assert.match(layout, /getAdminStepUpToken/);
  assert.match(layout, /else if \(!hasStepUp\) router\.replace\("\/\(app\)\/dashboard"\)/);
  assert.match(login, /isAdminConsoleHost\(hostname\) \? "\/admin-entry" : "\/\(app\)\/dashboard"/);
  assert.match(rootRoute, /user\.role === "admin"\) router\.replace\("\/\(auth\)\/login"/);
  assert.match(rootLayout, /segments\[0\] === "\(admin\)" && !onAdminConsole/);
  assert.match(appLayout, /user\.role === "admin"\) return false/);
  assert.match(appLayout, /user\.role !== "admin" && user\.auth_flow_version/);
});

test("API attaches the step-up proof and expires it in memory", () => {
  const api = read("src/api.ts");
  assert.match(api, /X-Admin-Step-Up/);
  assert.match(api, /_adminStepUpExpiresAt/);
  assert.match(api, /ADMIN_2FA_REQUIRED/);
  assert.match(api, /isAdminRequest\(path\) \? getAdminStepUpToken\(\) : null/);
});
