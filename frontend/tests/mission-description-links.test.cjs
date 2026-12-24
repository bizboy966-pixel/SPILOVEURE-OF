const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const vm = require("node:vm");

const frontendRoot = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(frontendRoot, "src/utils/httpLinks.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const moduleBox = { exports: {} };
vm.runInNewContext(compiled, {
  module: moduleBox,
  exports: moduleBox.exports,
  URL,
});
const { splitHttpLinks } = moduleBox.exports;
const split = (description) => JSON.parse(JSON.stringify(splitHttpLinks(description)));

test("a description consisting of one valid URL becomes one link", () => {
  assert.deepEqual(split("https://example.com/path"), [
    { text: "https://example.com/path", href: "https://example.com/path" },
  ]);
});

test("text, line breaks, and punctuation around a URL stay unchanged", () => {
  const description = "Voir le guide : https://example.com/guide.\nPuis continuez.";
  const parts = split(description);
  assert.equal(parts.map((part) => part.text).join(""), description);
  assert.deepEqual(parts, [
    { text: "Voir le guide : " },
    { text: "https://example.com/guide", href: "https://example.com/guide" },
    { text: ".\nPuis continuez." },
  ]);
});

test("multiple HTTP and HTTPS URLs become separate links", () => {
  const description = "HTTP http://example.com/a puis HTTPS https://example.org/b";
  const parts = split(description);
  assert.deepEqual(parts.filter((part) => part.href).map((part) => part.href), [
    "http://example.com/a",
    "https://example.org/b",
  ]);
  assert.equal(parts.map((part) => part.text).join(""), description);
});

test("descriptions without URLs remain plain text", () => {
  const description = "Lire les instructions, puis répondre.\nAucune URL ici.";
  assert.deepEqual(split(description), [{ text: description }]);
});

test("malformed and unsafe URLs remain visible but are not interactive", () => {
  for (const invalid of [
    "https://",
    "https://[invalid",
    "https://example.com/%zz",
    "https://user:password@example.com/private",
    "javascript://example.com",
  ]) {
    const parts = split(`Lien : ${invalid}`);
    assert.equal(parts.map((part) => part.text).join(""), `Lien : ${invalid}`);
    assert.equal(parts.some((part) => part.href), false, invalid);
  }
});

test("the mission list and detail modal both render descriptions as linkified text", () => {
  const missions = fs.readFileSync(path.join(frontendRoot, "app/(app)/missions.tsx"), "utf8");
  const component = fs.readFileSync(path.join(frontendRoot, "src/components/HttpLinkifiedText.tsx"), "utf8");
  assert.match(missions, /HttpLinkifiedText style=\{styles\.desc\} numberOfLines=\{2\}/);
  assert.match(missions, /HttpLinkifiedText style=\{styles\.modalSub\}/);
  assert.match(component, /window\.open\(href, "_blank", "noopener,noreferrer"\)/);
  assert.match(component, /Linking\.openURL\(href\)/);
});
