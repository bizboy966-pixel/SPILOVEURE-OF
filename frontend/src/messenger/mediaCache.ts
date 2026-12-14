/**
 * Persistent media & voice cache for SPILOVEURE Chat.
 *
 * L1: In-memory object URL map (synchronous 0ms lookup across navigation).
 * L2: IndexedDB blob store (persists across app restarts on web & Capacitor Android).
 *
 * View-once media is never persisted so one-time privacy guarantees remain intact.
 */

import {
  emptyMediaCacheStats,
  getActiveDataStorageUserId,
  loadDataStoragePreferences,
  mediaKindFromMime,
  type CacheScope,
  type MediaCacheStats,
} from "./dataStorage";

const DB_NAME = "spv_messenger_media_v1";
const STORE_NAME = "blobs";

type StoredBlob = {
  id: string;
  fileId?: string;
  userId?: string;
  blob: Blob;
  savedAt: number;
  scope?: CacheScope;
};

const memoryUrls = new Map<string, string>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openMediaDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise(resolve => {
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
          store.createIndex("savedAt", "savedAt", { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

export function getMemoryCachedMediaUrl(fileId: string, userId = getActiveDataStorageUserId()): string | null {
  if (!fileId) return null;
  if (!userId) return null;
  return memoryUrls.get(cacheKey(fileId, userId)) || null;
}

function cacheKey(fileId: string, userId = getActiveDataStorageUserId()): string {
  return userId ? `${encodeURIComponent(userId)}::${fileId}` : "";
}

export function isCachedMediaUrl(url: string): boolean {
  if (!url) return false;
  for (const cached of memoryUrls.values()) {
    if (cached === url) return true;
  }
  return false;
}

export async function getPersistentMediaUrl(fileId: string, userId = getActiveDataStorageUserId()): Promise<string | null> {
  if (!fileId || !userId || typeof URL === "undefined") return null;
  const id = cacheKey(fileId, userId);
  const inMemory = memoryUrls.get(id);
  const db = await openMediaDb();
  if (!db) return inMemory || null;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => {
        const row = req.result as StoredBlob | undefined;
        if (row?.userId === userId && row.blob instanceof Blob && row.blob.size > 0) {
          void isExpired(row, userId).then(expired => {
            if (expired) {
              void removeCachedBlob(id);
              resolve(null);
              return;
            }
            const existing = memoryUrls.get(id);
            if (existing) { resolve(existing); return; }
            const url = URL.createObjectURL(row.blob);
            memoryUrls.set(id, url);
            resolve(url);
          });
        } else {
          resolve(inMemory || null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(inMemory || null);
    }
  });
}

async function isExpired(row: StoredBlob, userId: string, now = Date.now()): Promise<boolean> {
  const preferences = await loadDataStoragePreferences(userId);
  const days = preferences.retentionDays[row.scope || "other"];
  return days !== null && days !== undefined && days >= 0
    && now - row.savedAt > days * 24 * 60 * 60 * 1000;
}

type CacheMeta = {
  id: string;
  userId: string;
  savedAt: number;
  scope: CacheScope;
  bytes: number;
  kind: ReturnType<typeof mediaKindFromMime>;
};

async function listCacheMeta(db: IDBDatabase, userId: string): Promise<CacheMeta[]> {
  return new Promise(resolve => {
    const rows: CacheMeta[] = [];
    try {
      const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) { resolve(rows); return; }
        const row = cursor.value as StoredBlob;
        if (row?.id && row.userId === userId && row.blob instanceof Blob) {
          rows.push({
            id: row.id,
            userId,
            savedAt: Number(row.savedAt) || 0,
            scope: row.scope || "other",
            bytes: Math.max(0, row.blob.size),
            kind: mediaKindFromMime(row.blob.type),
          });
        }
        cursor.continue();
      };
      request.onerror = () => resolve(rows);
    } catch {
      resolve(rows);
    }
  });
}

async function removeCachedBlob(fileId: string): Promise<void> {
  const url = memoryUrls.get(fileId);
  if (url && typeof URL !== "undefined") {
    try { URL.revokeObjectURL(url); } catch { /* ignore */ }
  }
  memoryUrls.delete(fileId);
  const db = await openMediaDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(fileId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getPersistentMediaCacheStats(): Promise<MediaCacheStats> {
  const stats = emptyMediaCacheStats();
  const userId = getActiveDataStorageUserId();
  if (!userId) return stats;
  const db = await openMediaDb();
  if (!db) return stats;
  const rows = await listCacheMeta(db, userId);
  for (const row of rows) {
    stats.totalBytes += row.bytes;
    stats.fileCount += 1;
    stats.byKind[row.kind].bytes += row.bytes;
    stats.byKind[row.kind].count += 1;
    stats.byScope[row.scope].bytes += row.bytes;
    stats.byScope[row.scope].count += 1;
  }
  return stats;
}

export async function enforceMediaCacheLimits(userId = getActiveDataStorageUserId()): Promise<void> {
  const db = await openMediaDb();
  if (!db || !userId) return;
  const preferences = await loadDataStoragePreferences(userId);
  const rows = await listCacheMeta(db, userId);
  const now = Date.now();
  const expired = rows.filter(row => {
    const days = preferences.retentionDays[row.scope];
    return days !== null && days !== undefined && days >= 0
      && now - row.savedAt > days * 24 * 60 * 60 * 1000;
  });
  const removeIds = new Set(expired.map(row => row.id));
  let remainingBytes = rows.reduce((sum, row) => sum + row.bytes, 0)
    - expired.reduce((sum, row) => sum + row.bytes, 0);
  if (preferences.maxCacheBytes !== null) {
    const oldestFirst = rows
      .filter(row => !removeIds.has(row.id))
      .sort((a, b) => a.savedAt - b.savedAt);
    for (const row of oldestFirst) {
      if (remainingBytes <= preferences.maxCacheBytes) break;
      removeIds.add(row.id);
      remainingBytes -= row.bytes;
    }
  }
  if (!removeIds.size) return;
  for (const id of removeIds) {
    const url = memoryUrls.get(id);
    if (url && typeof URL !== "undefined") {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }
    memoryUrls.delete(id);
  }
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      for (const id of removeIds) store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function saveMediaBlob(
  fileId: string,
  blob: Blob,
  scope: CacheScope = "other",
  userId = getActiveDataStorageUserId(),
): Promise<string> {
  if (!fileId || typeof URL === "undefined") return "";
  const id = cacheKey(fileId, userId);
  if (!id) return URL.createObjectURL(blob);
  let url = memoryUrls.get(id);
  if (!url) {
    url = URL.createObjectURL(blob);
    memoryUrls.set(id, url);
  }
  const db = await openMediaDb();
  if (db) {
    const preferences = await loadDataStoragePreferences(userId);
    if (preferences.maxCacheBytes === null || blob.size <= preferences.maxCacheBytes) {
      await new Promise<void>(resolve => {
        try {
          const tx = db.transaction(STORE_NAME, "readwrite");
          const store = tx.objectStore(STORE_NAME);
          store.put({ id, fileId, userId, blob, savedAt: Date.now(), scope } satisfies StoredBlob);
          // Unscoped rows from the older cache must never be served to a signed-in account.
          store.delete(fileId);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
      await enforceMediaCacheLimits();
    }
  }
  return url;
}

export async function clearPersistentMediaCache(userId = getActiveDataStorageUserId()): Promise<void> {
  if (!userId) return;
  const prefix = `${encodeURIComponent(userId)}::`;
  if (typeof URL !== "undefined") {
    for (const [id, url] of memoryUrls) {
      if (id.includes("::") && !id.startsWith(prefix)) continue;
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      memoryUrls.delete(id);
    }
  }
  const db = await openMediaDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const row = cursor.value as StoredBlob;
        if (!row?.userId || row.userId === userId) cursor.delete();
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
