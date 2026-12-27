const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const adminPath = path.join(__dirname, "../src/adminScreens/AdminHome.tsx");
const missionsPath = path.join(__dirname, "../src/adminScreens/AdminMissions.tsx");
const paymentsPath = path.join(__dirname, "../src/adminScreens/AdminPayments.tsx");
const admin = fs.readFileSync(adminPath, "utf8");
const missions = fs.readFileSync(missionsPath, "utf8");
const payments = fs.readFileSync(paymentsPath, "utf8");

function parseTsx(fileName, source) {
  const parsed = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  assert.deepEqual(parsed.parseDiagnostics, [], `${fileName} should remain valid TSX`);
}

test("admin action screens remain valid TSX", () => {
  parseTsx("index.tsx", admin);
  parseTsx("missions.tsx", missions);
  parseTsx("payments.tsx", payments);
});

test("missions screen requests only the active tab data", () => {
  const loadStart = missions.indexOf("const load = useCallback(async () => {");
  const loadEnd = missions.indexOf("useEffect(() => { load(); }, [load]);", loadStart);
  assert.notEqual(loadStart, -1);
  assert.notEqual(loadEnd, -1);
  const loader = missions.slice(loadStart, loadEnd);
  assert.doesNotMatch(loader, /Promise\.all/);
  for (const tab of ["missions", "stats", "withdrawals", "schedule", "payout"]) {
    assert.ok(loader.includes(`tab === "${tab}"`), `the ${tab} tab should load its own data`);
  }
});

test("mission saves and decisions update their rows without reloading the whole screen", () => {
  const saveStart = missions.indexOf("const save = async () => {");
  const deleteStart = missions.indexOf("const del = async", saveStart);
  const decideStart = missions.indexOf("const decide = async", deleteStart);
  const viewStart = missions.indexOf("return (", decideStart);
  const mutations = missions.slice(saveStart, viewStart);
  assert.doesNotMatch(mutations, /await load\(\)/);
  assert.match(mutations, /setItems\(\(previous\)/);
  assert.match(mutations, /setWithdrawals\(\(previous\)/);
  assert.match(mutations, /setBusyWithdrawalId\(w\.id\)/);
});

test("admin approvals apply returned rows and expose an in-progress state", () => {
  assert.match(admin, /const \[actionBusy, setActionBusy\]/);
  assert.match(admin, /const actionLock = useRef\(false\)/);
  assert.match(admin, /setActivations\(\(prev\) => prev\.filter/);
  assert.match(admin, /setAdsList\(\(prev\) => prev\.map\(\(row\) => row\.id === a\.id \? \{ \.\.\.row, \.\.\.updated \} : row\)\)/);
  assert.match(admin, /setStList\(\(prev\) => prev\.map\(\(row\) => row\.id === t\.id \? \{ \.\.\.row, \.\.\.updated \} : row\)\)/);
  assert.match(admin, /setMkList\(\(prev\) => prev\.map\(\(row\) => row\.id === l\.id \? \{ \.\.\.row, \.\.\.updated \} : row\)\)/);
  assert.match(admin, /Activation validée/);
  assert.match(admin, /Approbation…/);
});

test("payment reprocessing updates the row and stuck count without another list request", () => {
  const start = payments.indexOf("const reprocess = async (p: any) => {");
  const end = payments.indexOf("\n  return (", start);
  const reprocess = payments.slice(start, end);
  assert.match(reprocess, /setItems\(\(previous\)/);
  assert.match(reprocess, /stuck: Math\.max/);
  assert.doesNotMatch(reprocess, /await load\(\)/);
});
