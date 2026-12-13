const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const read = name => fs.readFileSync(path.join(__dirname, "../src", name), "utf8");
const exported = {};
vm.runInNewContext(ts.transpileModule(read("components/voiceWaveform.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: exported });
const { voiceWaveform } = exported;

test("sent bubbles use the reference green and received bubbles stay white", () => {
  const source = read("messenger/ConversationThread.tsx");
  const visual = read("messenger/chatVisualTokens.ts");
  assert.match(visual, /sentBubble: "#efffde"/);
  assert.match(visual, /receivedBubble: "#ffffff"/);
  assert.match(source, /const messageColors = \{ blue: "#dbeafe", green: chatVisual\.sentBubble, gold: "#fff1cc" \}/);
  assert.match(source, /visualSettings\.message_color \|\| "green"/);
  assert.match(source, /ownBubble: \{[^}]*backgroundColor: chatVisual\.sentBubble/);
  assert.match(source, /otherBubble: \{[^}]*backgroundColor: chatVisual\.receivedBubble/);
  assert.match(source, /own \? styles\.ownBubble : styles\.otherBubble/);
});
test("light conversations use the mint-to-blue doodle wallpaper", () => {
  const source = read("messenger/ConversationThread.tsx");
  const wallpaper = read("messenger/ChatWallpaper.tsx");
  assert.match(source, /const chatSurface = darkMode \? "#111827" : "transparent";/);
  assert.match(source, /!\s*darkMode\s*&&\s*<ChatWallpaper\s*\/>/);
  assert.match(wallpaper, /#c8f1e7/);
  assert.match(wallpaper, /#aebbe7/);
  assert.match(wallpaper, /stroke="#6d98ad"/);
});
test("text stays multiline and wrapping while receipt meanings stay unchanged", () => {
  const source = read("messenger/ConversationThread.tsx");
  assert.match(source, /overflowWrap: "anywhere"/);
  assert.match(source, /receiptRead: \{ color: blue \}/);
  assert.match(source, /read \|\| delivered \? "✓✓" : "✓"/);
  assert.match(source, /maxWidth: "88%"/);
});
test("written and emoji bubbles get outlined lower-corner tails without boxing standalone stickers", () => {
  const source = read("messenger/ConversationThread.tsx");
  assert.match(source, /!stickerOnlyMessage && !mediaOnlyMessage && <Svg/);
  assert.match(source, /width=\{12\}[\s\S]*viewBox="0 0 12 12"/);
  assert.match(source, /M 0 0 C 1 5 6 10 12 12/);
  assert.match(source, /M 12 0 C 11 5 6 10 0 12/);
  assert.ok(source.indexOf("!stickerOnlyMessage && !mediaOnlyMessage && <Svg")
    < source.indexOf("styles.bubble, own ? styles.ownBubble : styles.otherBubble"));
  assert.match(source, /emojiOnlyMessage && styles\.emojiBubble/);
  assert.match(source, /bubbleTail: \{ position: "absolute", bottom: -4, zIndex: 0 \}/);
  assert.match(source, /ownBubbleTail: \{ right: -5 \}/);
  assert.match(source, /otherBubbleTail: \{ left: -5 \}/);
  assert.match(source, /borderBottomRightRadius: 5/);
  assert.match(source, /borderBottomLeftRadius: 5/);
  assert.match(source, /stickerBubble: \{[^}]*borderWidth: 0/);
});
test("typing stays local to the composer instead of rendering the full conversation per key", () => {
  const source = read("messenger/ConversationThread.tsx");
  assert.match(source, /const ComposerTextInput = React\.memo/);
  assert.match(source, /setValue\(next\);[\s\S]*onChange\(next\);/);
  assert.match(source, /const handleComposerChange = useCallback/);
  assert.match(source, /setDraftRevision\(previous => previous \+ 1\)/);
  assert.match(source, /draftValue\.current\)\.trim\(\)/);
  assert.doesNotMatch(source, /const \[text, setText\] = useState\(conversation\.draft/);
});
test("waveforms reflect actual amplitudes and normalize quiet recordings", () => {
  const samples = Float32Array.from([0, 0, 0.01, -0.01, 0.05, -0.05, 0.1, -0.1]);
  const bars = voiceWaveform(samples, 4);
  assert.equal(bars.length, 4);
  assert.equal(bars[0], 3);
  assert.ok(bars[1] < bars[2] && bars[2] < bars[3]);
  assert.equal(bars[3], 23);
});
test("silence and empty audio remain neutral rather than fabricated peaks", () => {
  for (const samples of [new Float32Array(0), new Float32Array(360)]) {
    const bars = voiceWaveform(samples);
    assert.equal(bars.length, 36);
    assert.ok(bars.every(value => value === 3));
  }
});
test("voice player keeps real playback and seeking with responsive controls", () => {
  const source = read("components/VoiceMessage.tsx");
  assert.match(source, /a\.play\(\)/);
  assert.match(source, /a\.currentTime = ratio \* duration/);
  assert.match(source, /voiceWaveform\(decoded\.getChannelData\(0\)\)/);
  assert.match(source, /controller\.abort\(\)/);
  assert.match(source, /decodeContext\.close\(\)\.catch/);
  assert.doesNotMatch(source, /minWidth: 200/);
});

test("voice playback is recorded for recipients, never for the sender", () => {
  const source = read("components/VoiceMessage.tsx");
  const thread = read("messenger/ConversationThread.tsx");
  const conversations = read("messenger/useConversations.ts");
  assert.match(source, /tint !== "own" && onPlayedRef\.current/);
  assert.match(thread, /if \(own\) return;/);
  assert.match(thread, /const voicePlayed = own\s*\?\s*peers\.some\(peerId => message\.played_by\?\.includes\(peerId\)\)\s*:\s*playedVoices\.has\(file\.id\) \|\| Boolean\(message\.played_by\?\.includes\(userId\)\)/);
  assert.match(thread, /onPlayed=\{own \? undefined : \(\) => markVoicePlayed/);
  assert.match(conversations, /"message_played"/);
});

test("voice message layout mirrors the WhatsApp sender and receiver structure", () => {
  const voice = read("components/VoiceMessage.tsx");
  const thread = read("messenger/ConversationThread.tsx");
  assert.match(voice, /tint === "own" && senderAvatar\}\s*\{playControl\}\s*<View style=\{styles\.middle\}>/);
  assert.match(voice, /tint !== "own" && senderAvatar/);
  assert.match(voice, /middle: \{ flex: 1, height: 40,[\s\S]{0,100}paddingTop: 10/);
  assert.match(voice, /minHeight: 40/);
  assert.match(voice, /width: 40,[\s\S]{0,30}height: 40/);
  assert.match(voice, /styles\.progressDot/);
  assert.match(thread, /voiceCard: \{ width: 224, maxWidth: "100%"/);
});

test("emails and phone numbers in chat messages open on tap and copy on long press", () => {
  const entitiesMod = {};
  vm.runInNewContext(ts.transpileModule(read("messenger/messageEntities.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports: entitiesMod });

  const parsed = entitiesMod.parseMessageEntities(
    "Contacte support@spiloveure.org ou appelle +228 90 12 34 56 (ou 90123456) le 2026-12-11 sur https://spiloveure.org/aide. Merci SPV@admin"
  );
  const email = parsed.find(e => e.kind === "email");
  const phones = parsed.filter(e => e.kind === "phone");
  const url = parsed.find(e => e.kind === "url");
  const handle = parsed.find(e => e.kind === "handle");

  assert.equal(email.kind, "email");
  assert.equal(email.value, "support@spiloveure.org");
  assert.equal(email.href, "mailto:support@spiloveure.org");
  assert.equal(phones.length, 2);
  assert.equal(phones[0].href, "tel:+22890123456");
  assert.equal(phones[1].href, "tel:90123456");
  assert.equal(url.href, "https://spiloveure.org/aide");
  assert.equal(handle.username, "admin");
  assert.ok(!phones.some(p => p.value.includes("2026-12-11")));

  const thread = read("messenger/ConversationThread.tsx");
  assert.match(thread, /parseMessageEntities\(content\)/);
  assert.match(thread, /entity\.kind === "email" \|\| entity\.kind === "phone"/);
  assert.match(thread, /"Numéro copié"/);
  assert.match(thread, /"E-mail copié"/);
  assert.match(thread, /window\.location\.href = url/);
  assert.match(thread, /onLongPress=\{event =>/);
  assert.match(thread, /copyEntityValue\(copyValue, toastLabel\)/);
});
