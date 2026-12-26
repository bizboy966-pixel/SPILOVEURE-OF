const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require(require.resolve("typescript", { paths: [path.join(__dirname, "..")] }));

const source = fs.readFileSync(path.join(__dirname, "../src/utils/jobContact.ts"), "utf8");
const mod = { exports: {} };
new Function("exports", "module", ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText)(mod.exports, mod);
const { jobContactActions: actions, formatSalary } = mod.exports;

const keys = (...args) => actions(...args).map((a) => a.key);
assert.equal(actions("90 00 00 00", true, "+228", "TG")[0].url, "https://wa.me/22890000000");
assert.equal(actions("+228 90 00 00 00", true, "+228", "TG")[0].url, "https://wa.me/22890000000");
assert.equal(actions("024 123 4567", true, "+233", "GH")[0].url, "https://wa.me/233241234567");
assert.deepEqual(keys("90000000", false, "+228", "TG"), ["call"]);
assert.deepEqual(keys("90000000", null, "+228", "TG"), ["whatsapp", "call"]);
assert.deepEqual(keys("rh@exemple.com", null, "+228", "TG"), ["email"]);
assert.deepEqual(keys("https://wa.me/22890000000", null, "+228", "TG"), ["whatsapp"]);
assert.equal(formatSalary("40000", "TG"), "40 000 FCFA");
assert.equal(formatSalary("40 000 FCFA / mois", "TG"), "40 000 FCFA / mois");
assert.equal(formatSalary("5000", "KE"), "5 000");
console.log("Job contact and salary rules passed.");
