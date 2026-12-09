/**
 * Persistent media & voice cache for SPILOVEURE Chat.
 *
 * L1: In-memory object URL map (synchronous 0ms lookup across navigation).
 * L2: IndexedDB blob store (persists across app restarts on web & Capacitor Android).
 *
 * View-once media is never persisted so one-time privacy guarantees remain intact.
 */

const DB_NAME = "spv_messenger_media_v1";
const STORE_NAME = "blobs";
const MAX_CACHED_BLOBS = 160;

type StoredBlob = {
  id: string;
  blob: Blob;
  savedAt: number;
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

export function getMemoryCachedMediaUrl(fileId: string): string | null {
  if (!fileId) return null;
  return memoryUrls.get(fileId) || null;
}

export function isCachedMediaUrl(url: string): boolean {
  if (!url) return false;
  for (const cached of memoryUrls.values()) {
    if (cached === url) return true;
  }
  return false;
}

export async function getPersistentMediaUrl(fileId: string): Promise<string | null> {
  if (!fileId || typeof URL === "undefined") return null;
  const inMemory = memoryUrls.get(fileId);
  if (inMemory) return inMemory;
  const db = await openMediaDb();
  if (!db) return null;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(fileId);
      req.onsuccess = () => {
        const row = req.result as StoredBlob | undefined;
        if (row?.blob instanceof Blob && row.blob.size > 0) {
          const existing = memoryUrls.get(fileId);
          if (existing) { resolve(existing); return; }
          const url = URL.createObjectURL(row.blob);
          memoryUrls.set(fileId, url);
          resolve(url);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function trimOldMedia(db: IDBDatabase): Promise<void> {
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const countReq = store.count();
      countReq.onsuccess = () => {
        const overflow = countReq.result - MAX_CACHED_BLOBS;
        if (overflow <= 0) { resolve(); return; }
        let removed = 0;
        const cursorReq = store.index("savedAt").openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor || removed >= overflow) { resolve(); return; }
          cursor.delete();
          removed += 1;
          cursor.continue();
        };
        cursorReq.onerror = () => resolve();
      };
      countReq.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function saveMediaBlob(fileId: string, blob: Blob): Promise<string> {
  if (!fileId || typeof URL === "undefined") return "";
  let url = memoryUrls.get(fileId);
  if (!url) {
    url = URL.createObjectURL(blob);
    memoryUrls.set(fileId, url);
  }
  const db = await openMediaDb();
  if (db) {
    await new Promise<void>(resolve => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).put({ id: fileId, blob, savedAt: Date.now() } satisfies StoredBlob);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    void trimOldMedia(db);
  }
  return url;
}

export async function clearPersistentMediaCache(): Promise<void> {
  if (typeof URL !== "undefined") {
    for (const url of memoryUrls.values()) {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }
  }
  memoryUrls.clear();
  const db = await openMediaDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
