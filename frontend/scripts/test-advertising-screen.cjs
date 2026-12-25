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

test("campaign media imports have no fixed 100 MiB cap and reuse chat editing tools", () => {
  const screen = read("frontend/app/(app)/ad-create.tsx");
  const backend = read("backend/ads.py");
  const sessions = read("backend/upload_sessions.py");
  const composer = read("frontend/src/messenger/MediaComposer.tsx");
  const videoEditing = read("frontend/src/messenger/videoEditing.ts");
  const translations = read("frontend/src/i18n/translations.ts");

  assert.match(screen, /validateUploadFile\(f, accepted\)/);
  assert.doesNotMatch(screen, /UPLOAD_LIMITS\.direct|maximum 100 Mo|100 Mo\./);
  assert.match(screen, /\/user\/uploads\/sessions/);
  assert.match(screen, /\/chunks\/\$\{index\}/);
  assert.match(screen, /\/complete/);
  assert.match(screen, /videoOutputLimitBytes=\{null\}/);
  assert.match(screen, /<MediaComposer/);
  assert.match(screen, /<MediaLightbox/);
  assert.match(screen, /mediaLightbox\.openAt/);
  assert.doesNotMatch(screen, /🖼|🎥|📝/);
  assert.match(backend, /enforce_configured_max=False/);
  assert.match(backend, /UploadCapacityError/);
  assert.match(sessions, /enforce_configured_max: bool = True/);
  assert.match(composer, /allowAdditionalFiles\?: boolean/);
  assert.match(composer, /showCaption\?: boolean/);
  assert.match(videoEditing, /maxOutputBytes: number \| null/);
  assert.match(translations, /"ads\.form_title_poster": "Nouvelle affiche publicitaire"/);
  assert.match(translations, /"ads\.form_title_video": "Nouvelle vidéo publicitaire"/);
});
