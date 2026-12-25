const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

function loadModule(name) {
  const exports = {};
  const source = fs.readFileSync(path.join(__dirname, "../src/messenger", name), "utf8");
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports, File, Blob });
  return exports;
}
const files = loadModule("mediaFiles.ts");
const voiceRecording = loadModule("voiceRecording.ts");
const cameraDevices = loadModule("cameraDevices.ts");
const statusMediaTools = loadModule("statusMediaTools.ts");
const threadSource = fs.readFileSync(path.join(__dirname, "../src/messenger/ConversationThread.tsx"), "utf8");

test("voice hold follows the finger and locks only at the upward threshold", () => {
  const atRest = voiceRecording.voiceHoldMovement(0, 0);
  assert.equal(atRest.translateY, 0);
  assert.equal(atRest.reachedLock, false);
  const followingFinger = voiceRecording.voiceHoldMovement(0, -30);
  assert.equal(followingFinger.translateY, -30);
  assert.equal(followingFinger.reachedLock, false);
  assert.equal(voiceRecording.voiceHoldMovement(0, -47).reachedLock, false);
  const locked = voiceRecording.voiceHoldMovement(0, -48);
  assert.equal(locked.translateY, -48);
  assert.equal(locked.reachedLock, true);
  assert.equal(voiceRecording.voiceHoldMovement(0, -70).reachedLock, true);
  assert.equal(voiceRecording.voiceHoldMovement(0, 20).translateY, 0);
});

test("voice hold button returns to its starting position after send or cancel", () => {
  const cancel = threadSource.slice(
    threadSource.indexOf("const cancelVoiceRecording = () => {"),
    threadSource.indexOf("const toggleVoicePause = () => {"),
  );
  const send = threadSource.slice(
    threadSource.indexOf("const sendVoiceRecording = () => {"),
    threadSource.indexOf("const toggleRecordingViewOnce = () => {"),
  );
  const stopHandler = threadSource.slice(
    threadSource.indexOf("rec.onstop = () => {"),
    threadSource.indexOf("recorder.current = rec;", threadSource.indexOf("rec.onstop = () => {")),
  );

  assert.match(cancel, /resetVoiceButtonPosition\(\)/);
  assert.match(send, /resetVoiceButtonPosition\(\)/);
  assert.match(stopHandler, /resetVoiceButtonPosition\(\)/);
});

test("web voice capture selects a supported format, keeps valid chunks, and cleans failed starts", async () => {
  let requestedConstraints;
  const stopped = [];
  const stream = { getTracks: () => [{ stop: () => stopped.push(true) }] };
  class FakeRecorder {
    static isTypeSupported(type) { return type === "audio/mp4"; }
    constructor(receivedStream, options) {
      assert.equal(receivedStream, stream);
      this.mimeType = options?.mimeType || "";
      this.state = "inactive";
      this.ondataavailable = null;
    }
  }
  const capture = await voiceRecording.openVoiceCapture({
    getUserMedia: async constraints => { requestedConstraints = constraints; return stream; },
  }, FakeRecorder);
  assert.equal(requestedConstraints.audio, true);
  assert.equal(capture.mimeType, "audio/mp4");
  assert.equal(capture.recorder.mimeType, "audio/mp4");
  const audioChunk = new Blob(["valid-audio-payload"], { type: "audio/mp4" });
  capture.recorder.ondataavailable({ data: audioChunk });
  const blob = voiceRecording.voiceRecordingBlob(capture.chunks, capture.recorder.mimeType);
  assert.equal(blob.type, "audio/mp4");
  assert.equal(await blob.text(), "valid-audio-payload");
  assert.equal(stopped.length, 0, "A successful recorder keeps its microphone stream alive.");

  class BrokenRecorder {
    static isTypeSupported() { return false; }
    constructor() { throw new Error("recorder initialization failed"); }
  }
  const failedStream = {
    getTracks: () => [
      { stop: () => { throw new Error("track already stopped"); } },
      { stop: () => stopped.push(true) },
    ],
  };
  await assert.rejects(
    voiceRecording.openVoiceCapture({ getUserMedia: async () => failedStream }, BrokenRecorder),
    /recorder initialization failed/,
  );
  assert.equal(stopped.length, 1, "Tracks must stop if recorder construction fails.");
});

test("voice capture errors explain permission and device failures", () => {
  assert.match(voiceRecording.voiceRecordingErrorMessage({ name: "NotAllowedError" }), /accès au microphone est refusé/);
  assert.match(voiceRecording.voiceRecordingErrorMessage({ name: "NotFoundError" }), /Aucun microphone/);
  assert.match(voiceRecording.voiceRecordingErrorMessage({ name: "NotReadableError" }), /déjà utilisé/);
  assert.match(voiceRecording.voiceRecordingErrorMessage(new Error("recorder failed")), /recorder failed/);
});

test("mobile video MIME omissions still open a media preview", async () => {
  for (const [name, type] of [["clip.MP4", "video/mp4"], ["clip.MOV", "video/quicktime"],
    ["clip.m4v", "video/mp4"], ["clip.3gp", "video/3gpp"], ["clip.webm", "video/webm"]]) {
    const original = new File(["synthetic-media"], name, { type: "", lastModified: 123 });
    const normalized = files.normalizeMediaFile(original);
    assert.equal(normalized.type, type);
    assert.equal(normalized.name, name);
    assert.equal(normalized.lastModified, 123);
    assert.equal(await normalized.text(), "synthetic-media");
  }
  const generic = new File(["video"], "clip.mp4", { type: "application/octet-stream" });
  assert.equal(files.normalizeMediaFile(generic).type, "video/mp4");
});

test("voice recordings and nonmedia never become videos by inference", () => {
  const voice = new File(["voice"], "voice.webm", { type: "audio/webm" });
  assert.equal(files.normalizeMediaFile(voice), voice);
  assert.equal(files.inferredMediaType({ name: "executable.exe", type: "" }), "");
  assert.equal(files.inferredMediaType({ name: "unsafe.svg", type: "image/svg+xml" }), "image/svg+xml");
});

test("voice durations stay in seconds and format with a clear mm:ss label", () => {
  const exports = {};
  const source = fs.readFileSync(path.join(__dirname, "../src/components/voiceDuration.ts"), "utf8");
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports });
  assert.equal(exports.formatVoiceDuration(3), "00:03");
  assert.equal(exports.formatVoiceDuration(3.6), "00:04");
  assert.equal(exports.formatVoiceDuration(64), "01:04");
  assert.equal(exports.elapsedVoiceSeconds(1000, 4321), 3.321);
});

test("empty files are rejected while large files have no fixed size cap", () => {
  assert.throws(() => files.validateChatFiles([{ name: "empty.mp4", size: 0 }]), /est vide/);
  assert.doesNotThrow(() => files.validateChatFiles([{ name: "large.mp4", size: 20 * 1024 * 1024 + 1 }]));
});

test("Chat account access offers password recovery, except during initial password setup", () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/identity/IdentityPages.tsx"), "utf8");
  assert.match(source, /!mustCreatePassword && <TouchableOpacity[\s\S]*?router\.push\("\/forgot-password"/);
  assert.match(source, /testID="account-access-forgot-password"/);
});

test("account access has a direct Chat return above the password field", () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/identity/IdentityPages.tsx"), "utf8");
  const accountPage = source.slice(source.indexOf("export function AccountAccessPage()"));
  assert.match(accountPage, /router\.replace\("\/messenger" as any\)[\s\S]*?testID="account-access-back-chat"/);
  assert.ok(accountPage.indexOf('testID="account-access-back-chat"') < accountPage.indexOf('testID="main-password"'));
  assert.match(accountPage, /accessibilityLabel="Retour au Chat"/);
});

test("an open contact menu raises its entire row above subsequent save buttons", () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/messenger/CommunityPanels.tsx"), "utf8");
  assert.match(source, /style=\{\[styles\.personRow, menu === person\.id && styles\.personRowMenuOpen\]\}/);
  assert.match(source, /personRowMenuOpen:\s*\{\s*zIndex:\s*10,\s*overflow:\s*"visible"/);
  assert.match(source, /testID=\{`messenger-contact-menu-\$\{person.id\}`\}/);
});

const editing = loadModule("mediaEditing.ts");
const videoEditingExports = {};
const videoEditingSource = fs.readFileSync(path.join(__dirname, "../src/messenger/videoEditing.ts"), "utf8");
vm.runInNewContext(ts.transpileModule(videoEditingSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, {
  exports: videoEditingExports,
  require: name => {
    if (name === "./mediaEditing") return editing;
    if (name === "./mediaFiles") return files;
    throw new Error(`Unexpected module ${name}`);
  },
  File,
  Blob,
  URL,
});
const withinImage = rect => {
  assert.ok(rect.x >= -1e-8 && rect.y >= -1e-8);
  assert.ok(rect.width > 0 && rect.height > 0);
  assert.ok(rect.x + rect.width <= 1 + 1e-8 && rect.y + rect.height <= 1 + 1e-8);
};

test("crop presets preserve the real image aspect, including rotated photos", () => {
  for (const source of [.5, 1, 2, 4]) {
    for (const [name, target] of [["square", 1], ["portrait", .8], ["wide", 16 / 9]]) {
      const crop = editing.cropForRatio(source, name);
      withinImage(crop);
      assert.ok(Math.abs(source * crop.width / crop.height - target) < 1e-8);
    }
  }
  const size = editing.rotatedDimensions(1200, 800, 90);
  assert.equal(size.width, 800);
  assert.equal(size.height, 1200);
});

test("free crop handles resize and move without leaving the photo", () => {
  for (const handle of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
    for (const dx of [-2, -.15, .2, 2]) {
      for (const dy of [-2, -.15, .2, 2]) {
        withinImage(editing.resizeCropRect({ x: .2, y: .2, width: .6, height: .6 }, handle, dx, dy, 2));
      }
    }
  }
  const crop = editing.moveCropRect({ x: .2, y: .2, width: .5, height: .5 }, 4, -4);
  assert.equal(crop.x, .5);
  assert.equal(crop.y, 0);
  assert.equal(crop.width, .5);
});

test("locked crop ratios survive each edge and cannot jump back to full size when collapsed", () => {
  const original = { x: .2, y: .2, width: .4, height: .4 };
  for (const handle of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
    const crop = editing.resizeCropRect(original, handle, .03, -.02, 2, 2);
    withinImage(crop);
    assert.ok(Math.abs(2 * crop.width / crop.height - 2) < 1e-8);
  }
  const collapsed = editing.resizeCropRect(original, "se", -.4, -.4, 2, 2);
  assert.ok(collapsed.width < .1, "A collapsed handle must stop at the minimum, not expand again");
});

test("crop pinch zoom stays within the image and preserves locked framing ratios", () => {
  const freeCrop = { x: .2, y: .1, width: .6, height: .6 };
  const zoomed = editing.zoomCropRect(freeCrop, 2, 2, undefined, .5, .4);
  withinImage(zoomed);
  assert.ok(Math.abs(zoomed.width - .3) < 1e-8);
  assert.ok(Math.abs(zoomed.height - .3) < 1e-8);
  assert.ok(Math.abs(zoomed.x - .35) < 1e-8);
  assert.ok(Math.abs(zoomed.y - .25) < 1e-8);

  const square = editing.cropForRatio(2, "square");
  const squareZoomed = editing.zoomCropRect(square, 1.6, 2, 1);
  withinImage(squareZoomed);
  assert.ok(Math.abs(2 * squareZoomed.width / squareZoomed.height - 1) < 1e-8);
});

test("canvas preview and export place drawings and text using the same normalized positions", () => {
  function paint(width, height) {
    const operations = [];
    const context = {
      clearRect() {}, save() {}, restore() {}, translate: (...args) => operations.push(["translate", ...args]),
      scale() {}, rotate() {}, drawImage() {}, beginPath() {}, moveTo: (...args) => operations.push(["move", ...args]),
      lineTo() {}, stroke() {}, measureText: text => ({ width: text.length * 10 }),
      strokeText() {}, fillText: (...args) => operations.push(["text", ...args]),
    };
    editing.paintEditedCanvas(context, { naturalWidth: 1200, naturalHeight: 800 }, {
      rotation: 0, mirrored: false, filter: "none", strokes: [{ color: "#fff", width: .01, points: [{ x: .1, y: .2 }, { x: .5, y: .6 }] }],
      overlayText: "Bonjour", overlayColor: "#fff", overlayX: .7, overlayY: .3, overlaySize: .075,
      overlayStyle: "classic", overlayAlign: "center", overlayBackground: false,
    }, { x: .25, y: 0, width: .5, height: 1 }, width, height, true);
    return operations;
  }
  const preview = paint(300, 400);
  const exported = paint(600, 800);
  const line = preview.find(op => op[0] === "move");
  const line2 = exported.find(op => op[0] === "move");
  assert.equal(line2[1], line[1] * 2);
  assert.equal(line2[2], line[2] * 2);
  const text = preview.find(op => op[0] === "text");
  const text2 = exported.find(op => op[0] === "text");
  assert.equal(text2[2], text[2] * 2);
  assert.equal(text2[3], text[3] * 2);
});

test("photo edits paint selected stickers into the exported image", () => {
  const operations = [];
  const context = {
    clearRect() {}, save() {}, restore() {}, translate() {}, scale() {}, rotate() {},
    drawImage: (...args) => operations.push(args), beginPath() {}, moveTo() {}, lineTo() {},
    stroke() {}, measureText: () => ({ width: 0 }), strokeText() {}, fillText() {},
  };
  editing.paintEditedCanvas(context, { naturalWidth: 200, naturalHeight: 100 }, {
    rotation: 0, mirrored: false, filter: "none", strokes: [], overlayText: "", overlayColor: "#fff",
    overlayX: .5, overlayY: .5, overlaySize: .075, overlayStyle: "classic", overlayAlign: "center",
    overlayBackground: false, stickers: [{ key: "star", url: "blob:sticker", x: .5, y: .5, size: .25 }],
  }, { x: 0, y: 0, width: 1, height: 1 }, 200, 100, true, {
    star: { naturalWidth: 100, naturalHeight: 50 },
  });
  const stickerDraw = operations[operations.length - 1];
  assert.equal(stickerDraw[0].naturalWidth, 100);
  assert.deepEqual(stickerDraw.slice(1), [87.5, 43.75, 25, 12.5]);
});

test("media editor exposes full-screen tools, add/remove controls, and a bottom send action", () => {
  const composer = fs.readFileSync(path.join(__dirname, "../src/messenger/MediaComposer.tsx"), "utf8");
  const composerStyles = fs.readFileSync(path.join(__dirname, "../src/messenger/mediaComposerStyles.ts"), "utf8");
  for (const id of [
    "messenger-media-download", "messenger-media-hd", "messenger-media-tool-crop",
    "messenger-media-tool-stickers", "messenger-media-tool-text", "messenger-media-tool-draw",
    "messenger-media-strip", "messenger-media-add", "messenger-media-remove-",
    "messenger-media-add-footer", "messenger-media-confirm",
  ]) assert.ok(composer.includes(id), `Expected editor control ${id}`);
  assert.match(composer, /validateChatFiles\(nextFiles\)/);
  assert.match(composer, /makeEditedImage\(/);
  assert.match(composer, /useState\(false\);\s*\n\s*const \[editHistory/);
  assert.match(composer, /testID="messenger-media-undo"/);
  assert.match(composer, /drawingOptionsRef\.current/);
  assert.match(composer, /readAsDataURL/);
  assert.match(composer, /numberOfLines=\{1\}/);
  assert.match(composer, /captionHeightFor/);
  assert.doesNotMatch(composer, /setStageBounds\(\{\s*width:\s*1,\s*height:\s*1\s*\}\)/);
  assert.match(composerStyles, /stageArea:\s*\{[^}]*flex:\s*1/);
  assert.match(composerStyles, /mediaStripOverlay:\s*\{[^}]*position:\s*"absolute"/);
  assert.match(composerStyles, /bottomDock:\s*\{[^}]*flexShrink:\s*0/);
  assert.match(composerStyles, /footerInputBar:\s*\{[^}]*minHeight:\s*48[^}]*borderRadius:\s*24/);
  const screen = fs.readFileSync(path.join(__dirname, "../src/messenger/MessengerScreen.tsx"), "utf8");
  const homeCapture = fs.readFileSync(path.join(__dirname, "../src/messenger/HomeCameraCaptureModal.tsx"), "utf8");
  assert.match(screen, /testID="messenger-home-camera-fab"/);
  assert.match(homeCapture, /testID="messenger-home-camera-save"/);
  assert.match(homeCapture, /testID="messenger-home-camera-status"/);
  const statusAdd = fs.readFileSync(path.join(__dirname, "../src/messenger/StatusAddSheet.tsx"), "utf8");
  const statusStories = fs.readFileSync(path.join(__dirname, "../src/messenger/StatusStories.tsx"), "utf8");
  const thread = fs.readFileSync(path.join(__dirname, "../src/messenger/ConversationThread.tsx"), "utf8");
  assert.match(statusAdd, /sheet:\s*\{[^}]*backgroundColor:\s*chatVisual\.surface/);
  assert.match(statusAdd, /actionCircle:\s*\{[^}]*backgroundColor:\s*chatVisual\.surfaceBlue/);
  assert.match(statusAdd, /emptyGalleryTile:\s*\{[^}]*backgroundColor:\s*"#f7faff"/);
  for (const id of [
    "status-add-sheet", "status-add-text", "status-add-music", "status-add-layout",
    "status-add-voice", "status-add-recents", "status-add-camera", "status-add-browse",
  ]) assert.ok(statusAdd.includes(id), `Expected status add control ${id}`);
  assert.match(statusStories, /<StatusAddSheet/);
  assert.match(statusStories, /<MediaPermissionModal/);
  assert.match(thread, /<MediaPermissionModal/);
  assert.match(screen, /<MediaPermissionModal/);
  assert.match(composerStyles, /cropHandle:\s*\{[^}]*backgroundColor:\s*"transparent"/);
  assert.match(composerStyles, /cropCornerNW:\s*\{[^}]*borderTopWidth:\s*3,\s*borderLeftWidth:\s*3/);
  assert.match(composerStyles, /cropBottomBar:\s*\{/);
  assert.match(composer, /testID="messenger-media-text-editor"/);
  assert.match(composer, /testID="messenger-media-text-done"/);
  assert.match(composer, /testID="messenger-media-text-align"/);
  assert.match(composer, /testID="messenger-media-text-background"/);
  assert.match(composer, /testID="messenger-media-text-color-slider"/);
  assert.match(composer, /testID="messenger-media-text-styles"/);
  assert.match(composer, /testID="messenger-media-draw-editor"/);
  assert.match(composer, /testID="messenger-media-draw-color-slider"/);
  assert.match(composer, /testID="messenger-media-draw-styles"/);
  assert.match(composer, /testID="messenger-media-sticker-sheet"/);
  assert.match(composer, /testID="messenger-media-sticker-tab-emoji"/);
  assert.match(composer, /testID="messenger-media-sticker-tab-stickers"/);
  assert.match(composer, /messenger-media-sticker-overlay-/);
  assert.equal(editing.colorFromSpectrum(0), "#111111");
  assert.equal(editing.colorFromSpectrum(1), "#ff2d55");
  assert.equal(editing.overlayFontSpec("italic").italic, true);
});

test("status creation includes styled text, clipped audio, and multi-photo layouts", () => {
  const statusStories = fs.readFileSync(path.join(__dirname, "../src/messenger/StatusStories.tsx"), "utf8");
  const textEditor = fs.readFileSync(path.join(__dirname, "../src/messenger/StatusTextEditor.tsx"), "utf8");
  const musicEditor = fs.readFileSync(path.join(__dirname, "../src/messenger/StatusMusicComposer.tsx"), "utf8");
  const compositionEditor = fs.readFileSync(path.join(__dirname, "../src/messenger/StatusCompositionComposer.tsx"), "utf8");
  const backend = fs.readFileSync(path.join(__dirname, "../../backend/messenger_social.py"), "utf8");

  for (const id of [
    "status-text-back", "status-text-font", "status-text-background",
    "status-text-mode-${mode}", "status-text-publish",
  ]) assert.ok(textEditor.includes(id), `Expected text status control ${id}`);
  for (const id of [
    "status-music-search", "status-music-duration-${seconds}",
    "status-music-display-${option.value}",
    "status-music-publish",
  ]) assert.ok(musicEditor.includes(id), `Expected music status control ${id}`);
  for (const id of [
    "status-composition-choose-photos", "status-composition-continue",
    "status-composition-layout-${option.key}",
    "status-composition-publish",
  ]) assert.ok(compositionEditor.includes(id), `Expected composition control ${id}`);
  assert.match(musicEditor, /trimAudioSegment|durationSeconds/);
  assert.match(musicEditor, /sheet: \{[^}]*backgroundColor: chatVisual\.surface/);
  assert.match(compositionEditor, /sheet: \{[^}]*backgroundColor: chatVisual\.surface/);
  assert.match(compositionEditor, /previewWrap: \{[^}]*backgroundColor: "#f5f8fc"/);
  assert.match(statusMediaTools.createStatusComposition.toString(), /context\.fillStyle = "#ffffff"/);
  assert.match(compositionEditor, /files\.slice\(0,\s*6\)/);
  assert.match(backend, /audio_clip_seconds/);
  assert.match(statusStories, /<StatusTextEditor/);
  assert.match(statusStories, /<StatusMusicComposer/);
  assert.match(statusStories, /<StatusCompositionComposer/);

  assert.equal(JSON.stringify(statusMediaTools.layoutCell("side-by-side", 0, 2)), JSON.stringify({ x: 0, y: 0, width: 0.5, height: 1 }));
  assert.equal(JSON.stringify(statusMediaTools.layoutCell("side-by-side", 1, 2)), JSON.stringify({ x: 0.5, y: 0, width: 0.5, height: 1 }));
  assert.equal(JSON.stringify(statusMediaTools.layoutCell("grid", 3, 4)), JSON.stringify({ x: 0.5, y: 0.5, width: 0.5, height: 0.5 }));
});

test("own status media is cached before publish, preloaded on return, and held until visible", () => {
  const api = fs.readFileSync(path.join(__dirname, "../src/messenger/api.ts"), "utf8");
  const screen = fs.readFileSync(path.join(__dirname, "../src/messenger/MessengerScreen.tsx"), "utf8");
  const statusStories = fs.readFileSync(path.join(__dirname, "../src/messenger/StatusStories.tsx"), "utf8");
  assert.match(api, /if \(scope === "stories"\) await cacheWrite/);
  assert.match(screen, /filter\(status => status\.author_id === user\.id\)/);
  assert.match(screen, /stream: false/);
  assert.match(statusStories, /isCachedMediaUrl\(objectUrl\)/);
  assert.match(statusStories, /mediaReadyStoryId !== story\.id/);
  assert.match(statusStories, /onLoad=\{\(\) => story && markMediaReady\(story\.id\)\}/);
  assert.match(statusStories, /testID="status-media-retry"/);
});

test("status voice starts only after an upward lock gesture and exposes recording controls", () => {
  const voiceEditor = fs.readFileSync(path.join(__dirname, "../src/messenger/StatusVoiceEditor.tsx"), "utf8");
  const statusStories = fs.readFileSync(path.join(__dirname, "../src/messenger/StatusStories.tsx"), "utf8");
  for (const id of [
    "status-voice-hold-button", "status-voice-wave-card", "status-voice-recording-footer",
    "status-voice-recording-delete", "status-voice-recording-pause", "status-voice-recording-finish",
    "status-voice-review-footer", "status-voice-preview-play", "status-voice-delete",
    "status-voice-publish", "status-voice-mode-photo", "status-voice-mode-message",
  ]) assert.ok(voiceEditor.includes(id), `Expected status voice control ${id}`);
  assert.match(voiceEditor, /PanResponder\.create\(/);
  assert.match(voiceEditor, /onPanResponderMove: \(_event, gesture\) => touchHandlers\.current\.move\(gesture\.dy\)/);
  assert.match(voiceEditor, /voiceHoldMovement\(0, deltaY\)/);
  assert.match(voiceEditor, /touchAction: "none"/);
  assert.match(voiceEditor, /if \(!movement\.reachedLock\) return/);
  assert.match(voiceEditor, /lockedRef\.current = true/);
  const finishTouch = voiceEditor.slice(
    voiceEditor.indexOf("const finishTouch = () => {"),
    voiceEditor.indexOf("const visibleWaveform", voiceEditor.indexOf("const finishTouch = () => {")),
  );
  assert.doesNotMatch(finishTouch, /onFinish\(/);
  assert.match(voiceEditor, /Maintenez le micro puis glissez vers le haut/);
  assert.match(statusStories, /statusVoiceDiscard\.current = cancel/);
  assert.match(statusStories, /statusVoiceUrl/);
  assert.match(statusStories, /onPublish=\{\(\) => void publishStatusVoice\(\)\}/);
  const stopHandler = statusStories.slice(
    statusStories.indexOf("recorder.onstop = () => {"),
    statusStories.indexOf("setStatusVoiceRecording(true);", statusStories.indexOf("recorder.onstop = () => {")),
  );
  assert.match(stopHandler, /setStatusVoiceUrl/);
  assert.doesNotMatch(stopHandler, /messengerApi\.feedFile/);
});

test("photo edits paint emoji stickers and blur brush strokes into exported images", () => {
  const filledRects = [];
  const texts = [];
  const context = {
    clearRect() {}, save() {}, restore() {}, translate() {}, scale() {}, rotate() {},
    drawImage() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
    measureText: () => ({ width: 0 }), strokeText() {},
    fillText: (...args) => texts.push(args),
    fillRect: (...args) => filledRects.push(args),
    getImageData: () => ({ data: [120, 140, 160, 255] }),
  };
  editing.paintEditedCanvas(context, { naturalWidth: 200, naturalHeight: 200 }, {
    rotation: 0, mirrored: false, filter: "none",
    strokes: [{ color: "#fff", width: 0.034, style: "blur", points: [{ x: 0.2, y: 0.2 }, { x: 0.4, y: 0.4 }] }],
    overlayText: "", overlayColor: "#fff", overlayX: 0.5, overlayY: 0.5, overlaySize: 0.075,
    overlayStyle: "classic", overlayAlign: "center", overlayBackground: false,
    stickers: [{ key: "heart", emoji: "💚", x: 0.7, y: 0.4, size: 0.2 }],
  }, { x: 0, y: 0, width: 1, height: 1 }, 200, 200, true, {});
  assert.ok(filledRects.length > 0, "Blur brush should paint mosaic blocks.");
  assert.equal(texts.length, 1);
  assert.equal(texts[0][0], "💚");
});

test("camera zoom range parses W3C MediaSettingsRange objects and resets to 1x", async () => {
  let applied;
  const stream = {
    getVideoTracks: () => [{
      getCapabilities: () => ({ zoom: { min: 1, max: 8, step: 0.1 } }),
      applyConstraints: async constraints => { applied = constraints; },
    }],
  };
  const range = cameraDevices.getCameraZoomRange(stream);
  assert.deepEqual({ ...range }, { min: 1, max: 8, step: 0.1 });
  const reset = await cameraDevices.resetCameraZoom(stream);
  assert.equal(reset, 1);
  assert.equal(applied.advanced[0].zoom, 1);
  const zoomed = await cameraDevices.setCameraZoom(stream, 2.5);
  assert.equal(zoomed, 2.5);
  assert.equal(applied.advanced[0].zoom, 2.5);
});

test("video export keeps untouched clips instant and re-encodes cropped clips", () => {
  const edit = {
    rotation: 0, mirrored: false, crop: { x: 0, y: 0, width: 1, height: 1 },
  };
  assert.equal(videoEditingExports.videoNeedsProcessing(edit, true), false);
  assert.equal(videoEditingExports.videoNeedsProcessing(edit, false), false);
  assert.equal(videoEditingExports.videoNeedsProcessing({
    ...edit, crop: { x: .1, y: 0, width: .8, height: 1 },
  }, true), true);
  assert.equal(videoEditingExports.videoNeedsProcessing({
    ...edit, crop: { x: .1, y: 0, width: .8, height: 1 },
  }, false), true);

  const composer = fs.readFileSync(path.join(__dirname, "../src/messenger/MediaComposer.tsx"), "utf8");
  assert.match(composer, /accessibilityLabel=\{isVideo \? "Recadrer la vidéo"/);
  assert.match(composer, /videoOutputLimitBytes = null/);
  assert.match(composer, /makeEditedVideo\(file, edit, hdQuality, videoOutputLimitBytes\)/);
  assert.match(videoEditingSource, /maxOutputBytes: number \| null = null/);
  assert.match(videoEditingSource, /captureStream\(30\)/);
  assert.match(videoEditingSource, /createMediaElementSource\(video\)/);
});

test("Chat composer integrates direct camera capture for photos and videos with clean stream teardown", () => {
  const thread = fs.readFileSync(path.join(__dirname, "../src/messenger/ConversationThread.tsx"), "utf8");
  const camera = fs.readFileSync(path.join(__dirname, "../src/messenger/ChatCameraModal.tsx"), "utf8");

  assert.match(thread, /import ChatCameraModal from "\.\/ChatCameraModal"/);
  assert.match(thread, /testID="messenger-camera-open"/);
  assert.match(thread, /testID="messenger-action-camera"/);
  assert.match(thread, /<ChatCameraModal[\s\S]{0,120}onCapture=\{handleCameraCapture\}/);
  assert.match(thread, /handleCameraCapture[\s\S]{0,240}setPendingMedia\(\[normalized\]\)/);

  assert.match(camera, /navigator\.mediaDevices\.getUserMedia/);
  assert.match(camera, /testID="messenger-camera-mode-photo"/);
  assert.match(camera, /testID="messenger-camera-mode-video"/);
  assert.match(camera, /testID="messenger-camera-flip"/);
  assert.match(camera, /testID="messenger-camera-shutter"/);
  assert.match(camera, /stream\.getTracks\(\)\.forEach\(track =>/);
  assert.match(camera, /input\.setAttribute\("capture"/);
  assert.match(camera, /animationType="none"/);
  assert.match(camera, /testID="messenger-camera-loading"/);
  assert.match(camera, /Keep camera mode changes immediate/);
  assert.match(camera, /useEffect\([\s\S]*?\}, \[visible\]\);/);
  assert.doesNotMatch(camera, /ActivityIndicator/);
});

test("camera facing selection requests the exact front or rear device", async () => {
  const stream = { getTracks: () => [], getVideoTracks: () => [] };
  const calls = [];
  const mediaDevices = {
    getUserMedia: async constraints => {
      calls.push(constraints);
      return stream;
    },
    enumerateDevices: async () => [],
  };

  assert.equal(await cameraDevices.openCameraForFacing(mediaDevices, "user"), stream);
  assert.equal(calls[0].video.facingMode.exact, "user");
  assert.equal(calls[0].audio, false);
  assert.equal(await cameraDevices.openCameraForFacing(mediaDevices, "environment"), stream);
  assert.equal(calls[1].video.facingMode.exact, "environment");
});

test("camera facing selection falls back to the matching labeled camera device", async () => {
  const stream = { getTracks: () => [], getVideoTracks: () => [] };
  const calls = [];
  const unsupportedFacing = new Error("facingMode constraints are unsupported");
  const mediaDevices = {
    getUserMedia: async constraints => {
      calls.push(constraints);
      if (calls.length === 1) throw unsupportedFacing;
      return stream;
    },
    enumerateDevices: async () => [
      { kind: "videoinput", deviceId: "rear-1", label: "Back camera" },
      { kind: "videoinput", deviceId: "front-1", label: "Front camera" },
    ],
  };

  assert.equal(await cameraDevices.openCameraForFacing(mediaDevices, "user"), stream);
  assert.equal(calls[1].video.deviceId.exact, "front-1");
});

test("camera preview resets supported hardware zoom to normal 1x", async () => {
  const constraints = [];
  const stream = {
    getVideoTracks: () => [{
      getCapabilities: () => ({ zoom: [1, 5] }),
      applyConstraints: async value => constraints.push(value),
    }],
  };
  await cameraDevices.resetCameraZoom(stream);
  assert.equal(constraints.length, 1);
  assert.equal(constraints[0].advanced[0].zoom, 1);

  const minimumZoomConstraints = [];
  await cameraDevices.resetCameraZoom({
    getVideoTracks: () => [{
      getCapabilities: () => ({ zoom: [1.5, 5] }),
      applyConstraints: async value => minimumZoomConstraints.push(value),
    }],
  });
  assert.equal(minimumZoomConstraints[0].advanced[0].zoom, 1.5);
});

test("camera can switch during video recording without changing recorder tracks", () => {
  const camera = fs.readFileSync(path.join(__dirname, "../src/messenger/ChatCameraModal.tsx"), "utf8");
  const switchStart = camera.indexOf("const switchCamera = async () => {");
  const switchEnd = camera.indexOf("const capturePhoto = () => {", switchStart);
  const switchCamera = camera.slice(switchStart, switchEnd);
  const flipButton = camera.slice(
    camera.indexOf('accessibilityLabel="Changer de caméra"') - 350,
    camera.indexOf('accessibilityLabel="Changer de caméra"') + 180,
  );

  assert.ok(switchStart >= 0 && switchEnd > switchStart);
  assert.doesNotMatch(switchCamera, /if\s*\(recording\)\s*return/);
  assert.match(camera, /canvas\.captureStream\(30\)/);
  assert.match(camera, /video\.style\.objectFit = "cover"/);
  assert.match(camera, /await resetCameraZoom\(stream\)/);
  assert.match(camera, /const recordingStream = new MediaStream\(\[[\s\S]*?videoStream\.getVideoTracks\(\)/);
  assert.match(flipButton, /onPress=\{\(\) => \{ void switchCamera\(\); \}\}/);
  assert.match(flipButton, /disabled=\{switchingCamera \|\| starting \|\| !!error\}/);
  assert.doesNotMatch(flipButton, /disabled=\{recording\}/);
});

test("Chat attachment sheet separates gallery, camera, location, contacts, and documents", () => {
  const thread = fs.readFileSync(path.join(__dirname, "../src/messenger/ConversationThread.tsx"), "utf8");
  const sheetStart = thread.indexOf('testID="messenger-attachment-sheet"');
  const sheetEnd = thread.indexOf("</Modal>", sheetStart);
  assert.ok(sheetStart >= 0 && sheetEnd > sheetStart, "attachment sheet is rendered");
  const sheet = thread.slice(sheetStart, sheetEnd);

  for (const id of [
    "messenger-action-gallery",
    "messenger-action-camera",
    "messenger-action-location",
    "messenger-action-contact",
    "messenger-action-document",
  ]) assert.ok(sheet.includes(`testID="${id}"`), `${id} action exists`);
  assert.match(sheet, /attachFile\("image\/\*,video\/\*"\)/);
  assert.match(sheet, /attachFile\("application\/pdf,audio\/\*/);
  assert.match(thread, /navigator\.geolocation\.getCurrentPosition/);
  assert.match(thread, /maps\.google\.com\/\?q=\$\{latitude\},\$\{longitude\}/);
  assert.doesNotMatch(sheet, /Sondage|Événement|Images d’IA/);
  assert.ok(sheet.includes('testID="messenger-silent-toggle"'), "silent sending remains available");
});
