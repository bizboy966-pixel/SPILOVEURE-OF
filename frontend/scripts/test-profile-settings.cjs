const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = name => fs.readFileSync(path.join(__dirname, "../src/messenger", name), "utf8");

test("account profile does not display the APK download card", () => {
  const profile = fs.readFileSync(path.join(__dirname, "../app/(app)/profile.tsx"), "utf8");
  assert.doesNotMatch(profile, /ApkDownloadCard/);
  assert.match(profile, /<ProfileHeaderCard user=\{user\} \/>/);
  assert.match(profile, /profile-invite-card/);
});

test("profile menu exposes the existing settings screens with real SPILOVEURE styling", () => {
  const home = read("ProfileSettingsHome.tsx");
  for (const section of [
    "Appareils connectés", "Compte", "Confidentialité", "Paramètres des échanges",
    "Notifications", "Stockage et données", "Dossiers d’échanges", "Langue de l’application",
  ]) assert.ok(home.includes(`target: "${section}"`), `missing profile section: ${section}`);
  assert.match(home, /profile-settings-row-\$\{section\.slug\}/);
  assert.match(home, /onOpen\(target\)/);
});

test("nested settings show only the active page navigation header", () => {
  const profile = read("ChatProfilePanel.tsx");
  const settings = read("ProfileSettingsPanel.tsx");
  const storage = read("DataStorageSettingsPanel.tsx");
  assert.match(profile, /!settingsSubsectionOpen\s*\?\s*\(/);
  assert.match(profile, /onNestedSectionChange=\{setSettingsSubsectionOpen\}/);
  assert.match(settings, /onNestedSectionChange\?\.\(next !== null\)/);
  assert.match(settings, /!storageNestedPageOpen\s*\?\s*<View/);
  assert.match(settings, /onNestedPageChange=\{setStorageNestedPageOpen\}/);
  assert.match(storage, /onNestedPageChange\?\.\(next !== "overview"\)/);
  assert.match(storage, /const navigationBack = \(\) => navigateToPage\("overview"\)/);
});

test("proxy settings describe SPILOVEURE HTTPS without Telegram-specific terminology", () => {
  const panel = read("DataStorageSettingsPanel.tsx");
  const settings = read("ProfileSettingsPanel.tsx");
  assert.match(panel, /Les paramètres proxy ne sont pas disponibles avec la connexion HTTPS sécurisée de SPILOVEURE/);
  assert.match(settings, /Les paramètres proxy ne sont pas disponibles avec la connexion HTTPS sécurisée de SPILOVEURE/);
  assert.doesNotMatch(`${panel}\n${settings}`, /Telegram|MTProto/i);
});

test("sessions, personal data, privacy and existing notification controls remain functional", () => {
  const panel = read("ProfileSettingsPanel.tsx");
  assert.match(panel, /\/identity\/chat\/sessions/);
  assert.match(panel, /api\.delete\(`\/identity\/chat\/sessions/);
  assert.match(panel, /api\.patch<Settings>\("\/messenger\/settings"/);
  assert.match(panel, /<NotificationSettingsPanel userId=\{user\.id\}/);
  assert.match(panel, /action\("Réinitialiser le mot de passe"/);
  assert.match(panel, /profile-settings-action-\$\{title\.normalize\("NFD"\)/);
  assert.match(panel, /SPV@\{user\.username\}/);
});

test("device settings can disconnect the current account and remote sessions", () => {
  const panel = read("ProfileSettingsPanel.tsx");
  const devices = read("ConnectedDevicesSettingsPanel.tsx");
  assert.match(panel, /<ConnectedDevicesSettingsPanel/);
  assert.match(panel, /const otherSessions = sessions\.filter\(session => !session\.current\)/);
  assert.match(panel, /api\.delete\(`\/identity\/chat\/sessions\/\$\{encodeURIComponent\(session\.id\)\}/);
  assert.match(panel, /if \(target\?\.current\)/);
  assert.match(panel, /removeAccountFromDevice\(id, user\.id\)/);
  assert.match(devices, /currentSession = sessions\.find\(\(session\) => session\.current\)/);
  assert.match(devices, /testID="revoke-current-session-button"/);
  assert.match(devices, /testID="close-other-sessions-button"/);
  assert.match(devices, /QR n’est pas encore disponible/);
  assert.match(devices, /accessibilityState=\{\{ disabled: true \}\}/);
  const privacy = read("PrivacySecuritySettings.tsx");
  assert.match(privacy, /const disconnectSession = async \(session: Session\)/);
  assert.match(privacy, /testID=\{`privacy-session-revoke-\$\{session\.id\}`\}/);
});

test("profile settings content clears the fixed navigation and masks the email", () => {
  const home = read("ProfileSettingsHome.tsx");
  const panel = read("ProfileSettingsPanel.tsx");
  assert.match(home, /paddingBottom:\s*120/);
  assert.match(panel, /detailContent:\s*\{\s*paddingBottom:\s*120\s*\}/);
  assert.match(panel, /local\.slice\(0,\s*3\)/);
  assert.match(panel, /@\$\{domain\}/);
  assert.match(panel, /maskEmail\(user\.email\)/);
});

test("lists, private broadcasts, appearance and accessibility have real persisted controls", () => {
  const panel = read("ProfileSettingsPanel.tsx");
  const lists = read("ChatListsManager.tsx");
  assert.match(panel, /<ChatListsManager mode="lists"/);
  assert.match(panel, /<ChatListsManager mode="broadcasts"/);
  assert.match(panel, /\/messenger\/storage/);
  assert.match(panel, /default_disappearing_seconds/);
  assert.match(lists, /\/messenger\/lists/);
  assert.match(lists, /window\.confirm\(prompt\)/);
  assert.match(lists, /Chaque destinataire recevra un message privé distinct/);
});

test("native-only sound and phone-number changes are described honestly", () => {
  const panel = read("ProfileSettingsPanel.tsx");
  const notifications = read("NotificationSettingsPanel.tsx");
  const translations = fs.readFileSync(path.join(__dirname, "../src/i18n/translations.ts"), "utf8");
  assert.match(panel, /n’est pas encore disponible/);
  assert.match(notifications, /chat\.notifications\.sound_web_note/);
  assert.match(panel, /chat\.notifications\.browser_scope_desc/);
  assert.match(translations, /"chat\.notifications\.browser_scope_desc": "These settings control browser alerts/);
  assert.match(panel, /vérification nécessaire pour remplacer le numéro/);
  assert.doesNotMatch(panel, /Cette page ne supprime aucun message ni fichier/);
  assert.doesNotMatch(panel, /delete\([^)]*message/);
});

test("language choice persists locally and the user can navigate back", () => {
  const panel = read("ProfileSettingsPanel.tsx");
  const language = read("LanguageSettingsPanel.tsx");
  const i18n = fs.readFileSync(path.join(__dirname, "../src/i18n/index.tsx"), "utf8");
  const appLayout = fs.readFileSync(path.join(__dirname, "../app/(app)/_layout.tsx"), "utf8");
  const settingsRoute = fs.readFileSync(path.join(__dirname, "../app/(app)/settings.tsx"), "utf8");
  assert.match(panel, /section === "Langue de l’application" \? <LanguageSettingsPanel onBack=\{\(\) => setSection\(null\)\}/);
  assert.match(language, /setLang\(value\)/);
  assert.match(language, /testID=\{`profile-language-\$\{value\}`\}/);
  assert.match(language, /profile-language-toggle-search/);
  assert.match(language, /profile-language-search/);
  assert.match(language, /const languages: Lang\[\] = \["fr", "en"\]/);
  assert.match(language, /La traduction des messages n’est pas encore disponible/);
  assert.match(i18n, /setHasLocalPreference\(true\)/);
  assert.match(i18n, /const dict = DICTIONARIES\[lang\]/);
  assert.match(appLayout, /if \(!languageReady \|\| loading \|\| hasLocalPreference\) return;/);
  assert.doesNotMatch(settingsRoute, /Sync user's stored preference with the i18n context/);
  assert.match(language, /KeyboardAvoidingView/);
  assert.match(language, /paddingBottom: 150/);
  assert.match(panel, /Retour aux paramètres du profil/);
});

test("main account settings require OTPs for email, phone, and password changes", () => {
  const settings = fs.readFileSync(path.join(__dirname, "../app/(app)/settings.tsx"), "utf8");
  assert.match(settings, /\/identity\/profile-security\/email\/request-old/);
  assert.match(settings, /\/identity\/profile-security\/email\/verify-old/);
  assert.match(settings, /\/identity\/profile-security\/email\/request-new/);
  assert.match(settings, /\/identity\/profile-security\/email\/verify-new/);
  assert.match(settings, /\/identity\/profile-security\/phone\/request/);
  assert.match(settings, /\/identity\/profile-security\/phone\/verify/);
  assert.match(settings, /\/identity\/password-reset\/request/);
  assert.match(settings, /\/identity\/password-reset\/confirm/);
  assert.doesNotMatch(settings, /\/auth\/update-profile|current_password|settings-old-pwd/);
  assert.doesNotMatch(settings, /SupportRow|settings\.support|\/settings\/support/);
  assert.match(settings, /settings-language-btn/);
});
