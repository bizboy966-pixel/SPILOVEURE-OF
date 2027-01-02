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
  const unactivatedHome = read("frontend/src/components/UnactivatedHomeSections.tsx");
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
  assert.doesNotMatch(screen, /Voir mes campagnes lancées|adv-campaign-history/);
  assert.match(dashboard, /label: "Campagne publicitaire", icon: "megaphone".*route: "\/\(app\)\/advertising"/);
  assert.match(services, /label: "Campagne publicitaire", icon: "megaphone".*route: "\/\(app\)\/advertising"/);
  assert.match(unactivatedHome, /testID="unactivated-campaign-card"[\s\S]*?<Text style={styles\.marketplaceTitle} numberOfLines=\{2\}>Campagne publicitaire<\/Text>/);
  assert.match(translations, /"dashboard\.service\.ad_space": "Campagne publicitaire"/);
  assert.match(translations, /"services_all\.ad_space": "Campagne publicitaire"/);
  assert.match(translations, /"dashboard\.service\.ad_space": "Advertising campaign"/);
  assert.match(translations, /"services_all\.ad_space": "Advertising campaign"/);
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
  assert.doesNotMatch(backend, /MAX_UPLOAD_BYTES|enforce_configured_max/);
  assert.match(backend, /UploadCapacityError/);
  assert.doesNotMatch(sessions, /MAX_CONTENT_UPLOAD_BYTES/);
  assert.match(sessions, /STORAGE_FULL_MESSAGE/);
  assert.match(composer, /allowAdditionalFiles\?: boolean/);
  assert.match(composer, /showCaption\?: boolean/);
  assert.match(videoEditing, /maxOutputBytes: number \| null/);
  assert.match(translations, /"ads\.form_title_poster": "Nouvelle affiche publicitaire"/);
  assert.match(translations, /"ads\.form_title_video": "Nouvelle vidéo publicitaire"/);
});

test("campaign wizard captures an ad name, all countries and custom durations", () => {
  const screen = read("frontend/app/(app)/ad-create.tsx");
  const feed = read("frontend/app/(app)/ads.tsx");
  const backend = read("backend/ads.py");
  const translations = read("frontend/src/i18n/translations.ts");

  assert.match(screen, /testID="adcreate-title"/);
  assert.match(screen, /title: title\.trim\(\)/);
  assert.equal((screen.match(/testID="adcreate-description"/g) || []).length, 1);
  assert.match(screen, /api\.get<\{ countries: PlatformCountry\[\] \}>\("\/config"/);
  assert.match(screen, /adcreate-country-save/);
  assert.match(screen, /adcreate-country-option-/);
  assert.match(screen, /gender-male/);
  assert.match(screen, /gender-female/);
  assert.match(screen, /gender-male-female/);
  assert.match(screen, /20, 25, 30, 35/);
  assert.match(screen, /adcreate-duration-custom-input/);
  assert.ok(screen.includes('value.replace(/\\D/g, "")'));
  assert.match(screen, /days >= 2/);
  assert.match(backend, /duration_days: int = Field\(\.\.\., ge=2, le=365\)/);
  assert.match(backend, /_require_ad_audience\(a, user\)/);
  assert.match(feed, /styles\.adTitle/);
  assert.match(translations, /"ads\.gender_male": "Masculin"/);
});

test("purchase payment uses country and operator pickers with OTP instructions", () => {
  const payment = read("frontend/app/(app)/purchase-payment.tsx");
  const translations = read("frontend/src/i18n/translations.ts");

  assert.match(payment, /purchase-country-picker-open/);
  assert.match(payment, /purchase-operator-picker-open/);
  assert.match(payment, /purchase-country-search/);
  assert.match(payment, /Orange Money au Burkina Faso/);
  assert.match(payment, /Code USSD à composer/);
  assert.match(payment, /purchase-phone/);
  assert.match(payment, /purchase-otp/);
  assert.doesNotMatch(payment, /· Biz-transPay|· IziChange|` · \$\{o\.gateway\}`/);
  assert.match(translations, /"purchase\.provider": "Opérateur ou moyen de paiement"/);
});
