const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");

test("official articles and tips use the status media editor and viewer", () => {
  const backend = read("backend/messenger_social.py");
  const panel = read("frontend/src/messenger/CommunityPanels.tsx");
  const types = read("frontend/src/messenger/types.ts");
  const backendTests = read("backend/tests/test_messenger_group_settings.py");

  assert.match(backend, /content_type:\s*Literal\["article",\s*"tip"\]/);
  assert.match(backend, /title:\s*str\s*=\s*Field\(default="",\s*max_length=180\)/);
  assert.match(backend, /if not body\.title\.strip\(\) and not body\.text\.strip\(\) and not body\.attachments/);
  assert.match(backend, /"content_type":\s*body\.content_type/);
  assert.match(panel, /testID=\{`official-feed-type-\$\{type\}`\}/);
  assert.match(panel, /<MediaComposer[\s\S]*?onConfirm=\{publishWithMedia\}/);
  assert.match(panel, /<MediaLightbox[\s\S]*?testID="official-feed-media-viewer"/);
  assert.match(panel, /onOpen=\{url => \{\s*if \(mediaIndex >= 0\) void openPostMedia\(post, mediaIndex, url\);/);
  assert.match(panel, /autoLoad=\{shouldAutoDownload\(file\.mime, file\.size\)\}/);
  assert.match(types, /content_type\?: "article" \| "tip"/);
  assert.match(backendTests, /"content_type": "tip"/);
});
