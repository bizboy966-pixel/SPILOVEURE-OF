const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const helperPath = path.join(__dirname, "../src/utils/adminFinancialStatistics.ts");
const screenPath = path.join(__dirname, "../src/adminScreens/AdminHome.tsx");
const helperSource = fs.readFileSync(helperPath, "utf8");
const screenSource = fs.readFileSync(screenPath, "utf8");

function loadHelper() {
  const compiled = ts.transpileModule(helperSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = new Module(helperPath, module);
  loaded.filename = helperPath;
  loaded.paths = Module._nodeModulePaths(path.dirname(helperPath));
  loaded._compile(compiled, helperPath);
  return loaded.exports;
}

const { loadAdminFinancialStatistics } = loadHelper();

test("financial statistics leave loading state and publish server data on success", async () => {
  const states = [];
  const data = { referral_available_xof: 125, monthly_history: [] };

  await loadAdminFinancialStatistics(async () => data, (state) => states.push(state));

  assert.deepEqual(states, [
    { data: null, error: null, loading: true },
    { data, error: null, loading: false },
  ]);
});

test("financial statistics expose request errors and finish loading", async () => {
  const states = [];

  await loadAdminFinancialStatistics(
    async () => { throw { detail: "Accès administrateur requis." }; },
    (state) => states.push(state),
  );

  assert.deepEqual(states.at(-1), {
    data: null,
    error: "Accès administrateur requis.",
    loading: false,
  });
});

test("a stalled statistics request times out, aborts, and finishes loading", async () => {
  const states = [];
  let requestSignal;

  await loadAdminFinancialStatistics(
    (signal) => {
      requestSignal = signal;
      return new Promise(() => {});
    },
    (state) => states.push(state),
    10,
  );

  assert.equal(requestSignal.aborted, true);
  assert.equal(states.at(-1).loading, false);
  assert.match(states.at(-1).error, /trop de temps/);
});

test("the admin tab wires the bounded request to visible loading and retry states", () => {
  assert.match(screenSource, /loadAdminFinancialStatistics\(/);
  assert.match(screenSource, /api\.get\("\/admin\/financial-statistics", \{ signal \}\)/);
  assert.match(screenSource, /testID="admin-finance-statistics-loading"/);
  assert.match(screenSource, /testID="admin-finance-statistics-error"/);
  assert.match(screenSource, /title="Réessayer"/);
  assert.match(screenSource, /onPress=\{\(\) => \{ void load\(\); \}\}/);
});
