const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const frontendRoot = path.join(__dirname, "..");

function loadTs(relative) {
  const source = fs.readFileSync(path.join(frontendRoot, relative), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(compiled, { module: mod, exports: mod.exports });
  return mod.exports;
}

const { loadConversationPages, mergeConversationRows } = loadTs("src/messenger/conversationPagination.ts");

function conversation(id, updatedAt = id) {
  return { id, title: id, updated_at: updatedAt };
}

test("conversation pages load beyond 300 rows and do not duplicate repeated ids", async () => {
  const allRows = Array.from({ length: 347 }, (_, index) => conversation(`conv-${index}`));
  const requestedCursors = [];
  const loaded = await loadConversationPages(async (cursor, limit) => {
    requestedCursors.push(cursor);
    const offset = cursor ? Number(cursor) : 0;
    const page = allRows.slice(offset, offset + limit);
    const repeated = offset > 0 ? [allRows[offset - 1]] : [];
    return {
      items: [...page, ...repeated],
      next_cursor: offset + limit < allRows.length ? String(offset + limit) : null,
    };
  }, () => {}, 50);

  assert.equal(loaded.length, 347);
  assert.equal(new Set(loaded.map(row => row.id)).size, 347);
  assert.equal(requestedCursors.length, 7);
  assert.equal(loaded[0].id, "conv-0");
  assert.equal(loaded.at(-1).id, "conv-346");
});

test("a temporary page failure keeps cached and already fetched conversations available", async () => {
  const cached = [conversation("cached"), conversation("same", "cached-version")];
  let displayed = [...cached];
  let call = 0;

  await assert.rejects(loadConversationPages(async () => {
    call += 1;
    if (call === 1) {
      return { items: [conversation("same", "fresh-version"), conversation("new")], next_cursor: "next" };
    }
    throw new Error("Connexion interrompue");
  }, page => {
    displayed = mergeConversationRows(displayed, page);
  }, 2), /Connexion interrompue/);

  assert.deepEqual(Array.from(displayed, row => row.id), ["cached", "same", "new"]);
  assert.equal(displayed.find(row => row.id === "same").updated_at, "fresh-version");
  assert.equal(new Set(displayed.map(row => row.id)).size, displayed.length);
});

test("the failed page can be retried and its rows merge without duplicates", async () => {
  let displayed = [conversation("cached")];
  let failOnce = true;
  const fetchPage = async cursor => {
    if (!cursor) return { items: [conversation("first")], next_cursor: "p2" };
    if (failOnce) {
      failOnce = false;
      throw new Error("network temporarily unavailable");
    }
    return { items: [conversation("first", "updated"), conversation("second")], next_cursor: null };
  };

  await assert.rejects(loadConversationPages(fetchPage, page => {
    displayed = mergeConversationRows(displayed, page);
  }), /temporarily unavailable/);
  await loadConversationPages(fetchPage, page => {
    displayed = mergeConversationRows(displayed, page);
  });

  assert.deepEqual(Array.from(displayed, row => row.id), ["cached", "first", "second"]);
  assert.equal(displayed.find(row => row.id === "first").updated_at, "updated");
});

test("conversation rows remain scoped to the active account while refreshes are merged", () => {
  const hook = fs.readFileSync(path.join(frontendRoot, "src/messenger/useConversations.ts"), "utf8");
  const api = fs.readFileSync(path.join(frontendRoot, "src/messenger/api.ts"), "utf8");
  const offlineCache = fs.readFileSync(path.join(frontendRoot, "src/messenger/offlineCache.ts"), "utf8");
  const context = fs.readFileSync(path.join(frontendRoot, "src/chat/ChatContext.tsx"), "utf8");
  assert.match(hook, /itemsUserIdRef\.current === userId \? itemsRef\.current : \[\]/);
  assert.match(hook, /itemsRef\.current = \[\];\s*itemsUserIdRef\.current = undefined/);
  assert.match(hook, /getMemoryCachedConversations\(currentUserId\)/);
  assert.match(hook, /const memoryCached = userId \? getMemoryCachedConversations\(userId, archived\) : null/);
  assert.match(hook, /if \(isCurrentRequest\(\)\) setError/);
  assert.match(hook, /catch \(e: any\)[\s\S]{0,220}setError/);
  assert.match(hook, /messengerErrorMessage\(e,\s*"Impossible de charger les conversations\."\)/);
  assert.match(hook, /if \(!isCurrentRequest\(\)\) return;/);
  assert.match(offlineCache, /export function getMemoryCachedConversations/);
  assert.match(offlineCache, /memoryConversations\.delete\(key\)/);
  assert.match(api, /conversationPageInFlight/);
  assert.match(api, /CONVERSATION_PAGE_CACHE_MS/);
  assert.match(api, /getActiveDataStorageUserId\(\)/);
  assert.match(context, /setActiveDataStorageUserId\(chatUser\.id\)/);
  assert.match(context, /setActiveDataStorageUserId\(""\)/);
});

test("conversation list supports pull-to-refresh and camera opens on the first tap", () => {
  const screen = fs.readFileSync(path.join(frontendRoot, "src/messenger/MessengerScreen.tsx"), "utf8");
  const camera = fs.readFileSync(path.join(frontendRoot, "src/messenger/ChatCameraModal.tsx"), "utf8");
  assert.match(screen, /<RefreshControl[\s\S]{0,220}onRefresh=\{\(\) => void refreshConversationList\(\)\}/);
  assert.match(screen, /onPress=\{\(\) => setHomeCameraOpen\(true\)\}/);
  assert.doesNotMatch(screen, /homeCameraPermissionOpen|hasMediaPermission\("camera"\)/);
  assert.match(camera, /void resetCameraZoom\(stream\)\.then/);
  assert.doesNotMatch(camera, /await resetCameraZoom\(stream\)/);
});
