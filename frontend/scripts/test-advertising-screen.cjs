const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");

test("campaign screen uses icon-only headings and preserves its three creation routes", () => {
  const screen = read("frontend/app/(app)/advertising.tsx");
  const dashboard = read("frontend/app/(app)/dashboard.tsx");
  const services = read("frontend/app/(app)/services-all.tsx");
  const translations = read("frontend/src/i18n/translations.ts");

  assert.doesNotMatch(screen, /🎥|🖼|🎯|📣/);
  assert.match(screen, /ad_campaign\.title/);
  assert.match(screen, /icon: "videocam-outline"/);
  assert.match(screen, /icon: "image-outline"/);
  assert.match(screen, /icon: "clipboard-outline"/);
  assert.match(screen, /megaphone-outline/);
  assert.match(screen, /router\.push\("\/\(app\)\/ad-create" as any\)/);
  assert.match(screen, /router\.push\("\/\(app\)\/ad-create\?type=poster" as any\)/);
  assert.match(screen, /router\.push\("\/\(app\)\/special-task-create" as any\)/);
  assert.match(dashboard, /label: "Campagne", icon: "megaphone"/);
  assert.match(services, /label: "Campagne", icon: "megaphone"/);
  assert.match(translations, /"dashboard\.service\.ad_space": "Campagne"/);
  assert.match(translations, /"services_all\.ad_space": "Campagne"/);
  assert.match(translations, /"ad_campaign\.task_title": "Créer une tâche publicitaire spéciale"/);
  assert.match(translations, /"ad_campaign\.title": "Campaign"/);
});
