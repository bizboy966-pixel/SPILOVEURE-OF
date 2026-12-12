const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { transformSync } = require("esbuild");
const root = path.resolve(__dirname, "../../..");
const read = p => fs.readFileSync(path.join(root, p), "utf8");
const local = p => read(`tools/capacitor-android/${p}`);

function transport(nativeHttp, fallback = async () => new Response("local")) {
  const box = { exports: {} };
  vm.runInNewContext(transformSync(local("transport.js"), { format: "cjs" }).code, {
    module: box, exports: box.exports,
    Request, Response, Headers, URL, Blob, FormData, DOMException,
    FileReader: class {
      async readAsDataURL(blob) {
        this.result = `data:${blob.type};base64,${Buffer.from(await blob.arrayBuffer()).toString("base64")}`;
        this.onload();
      }
    },
  });
  const target = { fetch: fallback };
  box.exports.installApiTransport(target, nativeHttp);
  return target.fetch;
}

test("official Capacitor identity matches Expo package and embeds the frontend", () => {
  const config = JSON.parse(local("capacitor.config.json"));
  const expo = JSON.parse(read("frontend/app.json"));
  const gradle = local("android/app/build.gradle");
  assert.equal(config.appId, expo.expo.android.package);
  assert.equal(config.appId, "com.spilivere.app");
  assert.equal(config.appName, "SPILOVEURE");
  assert.equal(config.webDir, "www");
  assert.equal(config.server.url, undefined);
  assert.equal(config.server.hostname, "spiloveure.org");
  assert.equal(config.server.androidScheme, "https");
  assert.equal(config.server.cleartext, false);
  assert.equal(config.android.allowMixedContent, false);
  assert.equal(config.plugins.CapacitorHttp.enabled, true);
  assert.ok(gradle.includes(`applicationId "${config.appId}"`));
  assert.ok(gradle.includes('versionCode 23'));
  assert.ok(gradle.includes('versionName "1.1.22"'));
  assert.equal(JSON.parse(local("package.json")).version, "1.1.22");
  assert.equal(JSON.parse(local("package.json")).scripts["apk:build"], "node ./build-official.cjs");
  assert.match(read("tools/capacitor-android/package.json"), /"apk:release": "node \.\/release-official\.cjs"/);
  assert.match(read("tools/capacitor-android/package.json"), /"apk:debug": "[^"]*assembleDebug/);
  for (const key of ["ANDROID_KEYSTORE_BASE64", "ANDROID_KEYSTORE_PASSWORD"]) {
    assert.ok(gradle.includes(key), `${key} release signing configuration`);
  }
  assert.ok(gradle.includes("validateOfficialReleaseSigning"));
});

test("training video protection is wired to Android and hides the direct download action", () => {
  const main = local("android/app/src/main/java/com/spilivere/app/MainActivity.java");
  const plugin = local("android/app/src/main/java/com/spilivere/app/ScreenProtectionPlugin.java");
  const runtime = local("runtime.js");
  const frontend = read("frontend/app/(app)/formations.tsx");
  assert.match(main, /registerPlugin\(ScreenProtectionPlugin\.class\)/);
  assert.match(plugin, /FLAG_SECURE/);
  assert.match(runtime, /registerPlugin\("ScreenProtection"\)/);
  assert.match(frontend, /controlsList="nodownload noremoteplayback"/);
  assert.match(frontend, /Suivre la formation/);
});

test("VPS test build verifies and saves the signed APK without publishing it", () => {
  const buildScript = local("build-official.cjs");
  const compose = read("deploy/hostinger/docker-compose.android.yml");
  const dockerfile = read("deploy/hostinger/android-builder.Dockerfile");
  assert.match(buildScript, /inspectReleaseApk\(APK_PATH\)/);
  assert.match(buildScript, /COPYFILE_EXCL/);
  assert.match(buildScript, /ANDROID_KEYSTORE_BASE64/);
  assert.match(buildScript, /OFFICIAL_SIGNER_SHA256/);
  assert.doesNotMatch(buildScript, /publishVerifiedApk|\/releases\/publish/);
  assert.match(compose, /android-builder/);
  assert.match(compose, /ANDROID_KEYSTORE_PASSWORD/);
  assert.match(compose, /generated-artifacts\/spiloveure/);
  assert.match(dockerfile, /platforms;android-35/);
  assert.match(dockerfile, /build-tools;35\.0\.0/);
});

test("the official release command validates before publishing and debug artifacts are rejected", async () => {
  const release = require("../release-official.cjs");
  assert.throws(() => release.assertReleaseMetadata({
    packageName: "com.spilivere.app",
    version: "1.2.0",
    versionCode: 20,
    debuggable: true,
  }), /APK debug/);
  assert.throws(() => release.assertReleaseMetadata({
    packageName: "com.spilivere.app.preview",
    version: "1.2.0",
    versionCode: 20,
    debuggable: false,
  }), /Identifiant Android/);
  assert.throws(() => release.assertReleaseMetadata({
    packageName: "com.spilivere.app",
    version: "1.1.16",
    versionCode: 20,
    debuggable: false,
  }, { apk_version: "1.1.17", apk_version_code: 18 }), /doit dépasser/);

  let uploads = 0;
  await assert.rejects(release.publishVerifiedApk({
    apkPath: __filename,
    metadata: {
      packageName: "com.spilivere.app",
      version: "1.2.0",
      versionCode: 20,
      debuggable: true,
    },
    env: { ANDROID_RELEASE_TOKEN: "test-only" },
    fetchImpl: async () => { uploads += 1; throw new Error("must not upload"); },
  }), /APK debug/);
  assert.equal(uploads, 0);
});

test("Capacitor bundles Ionicons and uses Android's real APK download progress", () => {
  const iconFonts = read("frontend/src/hooks/use-icon-fonts.ts");
  const card = read("frontend/src/components/ApkDownloadCard.tsx");
  const runtime = local("runtime.js");
  const nativePlugin = local("android/app/src/main/java/com/spilivere/app/ApkInstallerPlugin.java");
  const activity = local("android/app/src/main/java/com/spilivere/app/MainActivity.java");
  assert.match(iconFonts, /EXPO_PUBLIC_CAPACITOR_NATIVE[\s\S]*BUNDLED_IONICONS_FONT/);
  assert.ok(fs.existsSync(path.join(root, "frontend/assets/fonts/Ionicons.ttf")));
  assert.match(card, /downloadApkInBrowser/);
  assert.match(card, /getDownloadStatus/);
  assert.match(card, /staleNativeRelease/);
  assert.match(runtime, /registerPlugin\("ApkInstaller"\)/);
  assert.match(activity, /registerPlugin\(ApkInstallerPlugin\.class\)/);
  assert.match(nativePlugin, /DownloadManager/);
  assert.match(nativePlugin, /VISIBILITY_VISIBLE_NOTIFY_COMPLETED/);
  assert.match(nativePlugin, /spiloveure\.org/);
});

test("official APK launcher resources keep the full logo inside the icon mask", () => {
  const iconSource = path.join(root, "tools/capacitor-android/branding/app-icon-source.png");
  const launcherXml = local("android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml");
  const roundXml = local("android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml");
  const backgroundResource = "tools/capacitor-android/android/app/src/main/res/drawable-nodpi/launcher_background_art.png";
  const background = path.join(root, backgroundResource);
  const generator = local("generate-icon-assets.sh");
  assert.ok(fs.existsSync(iconSource));
  assert.match(launcherXml, /@drawable\/launcher_background_art/);
  assert.match(roundXml, /@drawable\/launcher_background_art/);
  assert.match(launcherXml, /@mipmap\/ic_launcher_foreground/);
  assert.match(roundXml, /@mipmap\/ic_launcher_foreground/);
  assert.match(generator, /magick "\$SOURCE" -resize 1024x1024/);
  assert.match(generator, /xc:none/);
  assert.match(generator, /magick "\$SOURCE" -resize "\$\{legacy_size\}x\$\{legacy_size\}/);
  assert.doesNotMatch(generator, /floodfill|make_foreground_content/);
  assert.doesNotMatch(generator, /gaussian-blur|blur/);
  assert.ok(fs.existsSync(background), "illustrated launcher background");
  const backgroundPng = fs.readFileSync(background);
  assert.equal(backgroundPng.readUInt32BE(16), 1024);
  assert.equal(backgroundPng.readUInt32BE(20), 1024);
  const densities = [
    ["mdpi", 108, 48],
    ["hdpi", 162, 72],
    ["xhdpi", 216, 96],
    ["xxhdpi", 324, 144],
    ["xxxhdpi", 432, 192],
  ];
  for (const [density, adaptiveSize, iconSize] of densities) {
    const foreground = fs.readFileSync(path.join(root, `tools/capacitor-android/android/app/src/main/res/mipmap-${density}/ic_launcher_foreground.png`));
    assert.equal(foreground.readUInt32BE(16), adaptiveSize);
    assert.equal(foreground.readUInt32BE(20), adaptiveSize);
    assert.equal(foreground[25], 6, `${density} foreground retains transparency`);
    for (const name of ["ic_launcher.png", "ic_launcher_round.png", "ic_launcher_foreground.png"]) {
      assert.ok(
        fs.existsSync(path.join(root, `tools/capacitor-android/android/app/src/main/res/mipmap-${density}/${name}`)),
        `${density}/${name} launcher icon`,
      );
    }
    for (const name of ["ic_launcher.png", "ic_launcher_round.png"]) {
      const icon = fs.readFileSync(path.join(root, `tools/capacitor-android/android/app/src/main/res/mipmap-${density}/${name}`));
      assert.equal(icon.readUInt32BE(16), iconSize);
      assert.equal(icon.readUInt32BE(20), iconSize);
    }
  }
});

test("login and Chat calls explicitly use native HTTP, preserving errors", async () => {
  const requests = [];
  const fetch = transport({ request: async options => {
    requests.push(options);
    return { status: requests.length === 1 ? 200 : 401,
      data: requests.length === 1 ? '{"user":{"id":"test"}}' : '{"detail":"Session expirée."}',
      headers: { "content-type": "application/json" } };
  } });
  const login = await fetch("https://spiloveure.org/api/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "test", password: "test-only" }), credentials: "include",
  });
  assert.equal((await login.json()).user.id, "test");
  assert.equal(requests[0].data.username, "test");
  assert.equal(requests[0].method, "POST");
  assert.equal(requests[0].disableRedirects, true);
  const session = await fetch("https://spiloveure.org/api/identity/chat/session", { credentials: "include" });
  assert.equal(session.status, 401);
  assert.equal((await session.json()).detail, "Session expirée.");
});

test("bearer and multipart file/audio bytes survive native serialization", async () => {
  let options;
  const fetch = transport({ request: async value => {
    options = value;
    return { status: 200, data: '{"ok":true}', headers: {} };
  } });
  const data = new FormData();
  data.append("file", new Blob([new Uint8Array([0, 1, 128, 255])], { type: "audio/webm" }), "voice.webm");
  data.append("caption", "essai");
  await fetch("https://spiloveure.org/api/messenger/upload", {
    method: "POST", headers: { Authorization: "Bearer test-token" }, body: data,
  });
  assert.equal(options.headers.authorization, "Bearer test-token");
  assert.equal(options.headers["content-type"], "multipart/form-data");
  assert.equal(options.dataType, "formData");
  assert.equal(options.data[0].fileName, "voice.webm");
  assert.equal(options.data[0].contentType, "audio/webm");
  assert.deepEqual(Buffer.from(options.data[0].value, "base64"), Buffer.from([0, 1, 128, 255]));
  assert.equal(options.data[1].value, "essai");
});

test("local assets and untrusted origins never use the privileged API transport", async () => {
  let localCount = 0;
  const fetch = transport({ request() { throw Error("Unexpected native request"); } },
    async () => { localCount++; return new Response("asset"); });
  await fetch("https://spiloveure.org/_expo/static/js/web/entry.js");
  await fetch("https://spiloveure.org.evil.invalid/api/auth/login");
  assert.equal(localCount, 2);
});

test("empty responses, aborted requests and network failures are not converted to success", async () => {
  const empty = transport({ request: async () => ({ status: 204, data: "", headers: {} }) });
  assert.equal((await empty("https://spiloveure.org/api/identity/chat/logout", { method: "POST" })).status, 204);
  const broken = transport({ request: async () => { throw new Error("offline"); } });
  await assert.rejects(broken("https://spiloveure.org/api/auth/me"), /offline/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(empty("https://spiloveure.org/api/auth/me", { signal: controller.signal }), { name: "AbortError" });
});

test("back closes the conversation before navigating and asks before exiting", async () => {
  let listener, appStateListener, closed = 0, appState = false;
  let handled = true;
  let modal = true, dismissed = 0;
  const code = transformSync(local("runtime.js").replace(/^import .*;\n/gm, ""), { format: "cjs" }).code;
  vm.runInNewContext(code, {
    Capacitor: { isNativePlatform: () => true }, CapacitorHttp: {},
    registerPlugin: name => ({ name }),
    installApiTransport() {},
    App: {
      addListener: async (name, callback) => {
        if (name === "backButton") listener = callback;
        else if (name === "appStateChange") appStateListener = callback;
        else assert.fail(`Unexpected Capacitor listener: ${name}`);
      },
      exitApp() { closed++; },
    },
    Event, KeyboardEvent: class { constructor(type, init) { this.type = type; this.key = init.key; } },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
    navigator: {}, console,
    document: {
      querySelector: () => modal,
      dispatchEvent: event => { assert.equal(event.key, "Escape"); dismissed++; },
    },
    window: {
      dispatchEvent: event => {
        if (event.type === "spv-capacitor-app-state") appState = Boolean(event.detail.isActive);
        else if (handled) event.preventDefault();
      },
      confirm: () => true,
    },
  });
  appStateListener({ isActive: true });
  assert.equal(appState, true);
  listener();
  assert.equal(dismissed, 1);
  assert.equal(closed, 0);
  modal = false;
  listener();
  assert.equal(closed, 0);
  handled = false;
  listener();
  assert.equal(closed, 1);
  const messenger = read("frontend/src/messenger/MessengerScreen.tsx");
  assert.match(messenger, /addEventListener\("spv-capacitor-back", onBack, true\)/);
  assert.match(read("frontend/app/_layout.tsx"), /event\.defaultPrevented \|\| !router\.canGoBack\(\)/);
});

test("native capabilities are scoped to media and official APK self-updates", () => {
  const manifest = local("android/app/src/main/AndroidManifest.xml");
  assert.match(manifest, /android\.permission\.RECORD_AUDIO/);
  assert.match(manifest, /android\.permission\.CAMERA/);
  assert.match(manifest, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
  for (const forbidden of ["READ_EXTERNAL_STORAGE", "WRITE_EXTERNAL_STORAGE"]) {
    assert.ok(!manifest.includes(forbidden), forbidden);
  }
  const chromeClient = local("android/app/src/main/java/com/spilivere/app/ChatChromeClient.java");
  assert.match(chromeClient, /RESOURCE_VIDEO_CAPTURE/);
  assert.match(manifest, /android:allowBackup="false"/);
  const media = local("android/app/src/main/java/com/spilivere/app/VpsMediaClient.java");
  assert.match(media, /getCookie\(uri\.toString\(\)\)/);
  assert.match(media, /"range"\.equalsIgnoreCase/);
  assert.match(media, /setInstanceFollowRedirects\(false\)/);
  const activity = local("android/app/src/main/java/com/spilivere/app/MainActivity.java");
  assert.match(activity, /controller\.show\(WindowInsetsCompat\.Type\.systemBars\(\)\)/);
  assert.match(activity, /WindowInsetsCompat\.Type\.ime\(\)/);
});
