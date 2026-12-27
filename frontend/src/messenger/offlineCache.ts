import { storage } from "@/src/utils/storage";
import { clearPersistentMediaCache } from "./mediaCache";
import type { Conversation, ConversationScrollPosition, Message, OfflineAttachmentPreview } from "./types";

const CACHE_VERSION = "v1";
const LAST_ACCOUNT_KEY = "spv_messenger_offline_last_account";
// The history stays on the device however old it is; only expiring messages go.
const MESSAGE_CACHE_LIMIT = 150;
const memoryMessages = new Map<string, Message[]>();
const memoryConversations = new Map<string, Conversation[]>();

function memoryKey(userId: string, conversationId: string): string {
  return `${userId}::${conversationId}`;
}

export function getMemoryCachedMessages(userId: string, conversationId: string): Message[] | null {
  if (!userId || !conversationId) return null;
  const rows = memoryMessages.get(memoryKey(userId, conversationId));
  return rows ? [...rows] : null;
}

export function setMemoryCachedMessages(userId: string, conversationId: string, messages: Message[]): void {
  if (!userId || !conversationId) return;
  memoryMessages.set(memoryKey(userId, conversationId), messages.slice(-MESSAGE_CACHE_LIMIT));
}

function summarizeAttachment(message: Message): OfflineAttachmentPreview | undefined {
  if (message.offline_attachment_preview) return message.offline_attachment_preview;
  const list = message.attachments?.length ? message.attachments : message.status_reply?.attachments || [];
  if (!list.length) return undefined;
  const audio = list.find(file => (file.mime || "").toLowerCase().startsWith("audio/"));
  if (audio) {
    return {
      kind: "voice",
      ...(typeof audio.duration_seconds === "number" && Number.isFinite(audio.duration_seconds)
        ? { duration_seconds: audio.duration_seconds }
        : {}),
    };
  }
  const sticker = list.find(file => file.sticker || (file.name || "").toLowerCase().startsWith("sticker-"));
  if (sticker) return { kind: "sticker" };
  const image = list.find(file => (file.mime || "").toLowerCase().startsWith("image/"));
  if (image) return { kind: "photo" };
  const video = list.find(file => (file.mime || "").toLowerCase().startsWith("video/"));
  if (video) return { kind: "video" };
  return { kind: "file" };
}

export type QueuedMessage = {
  message: Message;
  payload: {
    text: string;
    client_id: string;
    attachments?: { id: string }[];
    reply_to?: string;
    forwarded_from?: string;
    silent?: boolean;
  };
  queued_at: number;
  retryable: boolean;
  error?: string;
};

const accountPrefix = (userId: string) => `spv_messenger_offline_${CACHE_VERSION}:${encodeURIComponent(userId)}`;
const listKey = (userId: string, archived = false) => `${accountPrefix(userId)}:conversations:${archived ? "archived" : "active"}`;
const memoryListKey = (userId: string, archived = false) => `${userId}::${archived ? "archived" : "active"}`;
const indexKey = (userId: string) => `${accountPrefix(userId)}:index`;
const queueKey = (userId: string) => `${accountPrefix(userId)}:queue`;
const readsKey = (userId: string) => `${accountPrefix(userId)}:reads`;
const revokedKey = (userId: string) => `${accountPrefix(userId)}:revoked`;
const messagesKey = (userId: string, conversationId: string) =>
  `${accountPrefix(userId)}:messages:${encodeURIComponent(conversationId)}`;
const scrollPositionKey = (userId: string, conversationId: string) =>
  `${accountPrefix(userId)}:scroll:${encodeURIComponent(conversationId)}`;

async function readJson<T>(key: string, fallback: T): Promise<T> {
  const raw = await storage.getItem<string>(key, "");
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    await storage.removeItem(key);
    return fallback;
  }
}

async function writeJson(key: string, value: unknown): Promise<boolean> {
  return storage.setItem(key, JSON.stringify(value));
}

// Histories live in IndexedDB on the web: localStorage is too small for them.
const HISTORY_STORE = "messages";
let historyDb: Promise<IDBDatabase | null> | null = null;

function openHistoryDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  historyDb ||= new Promise(resolve => {
    try {
      const request = indexedDB.open("spv_messenger_history_v1", 1);
      request.onupgradeneeded = () => request.result.createObjectStore(HISTORY_STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return historyDb;
}

async function historyRequest<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest): Promise<{ ok: boolean; value?: T }> {
  const db = await openHistoryDb();
  if (!db) return { ok: false };
  return new Promise(resolve => {
    try {
      const transaction = db.transaction(HISTORY_STORE, mode);
      const request = run(transaction.objectStore(HISTORY_STORE));
      transaction.oncomplete = () => resolve({ ok: true, value: request.result as T });
      transaction.onerror = transaction.onabort = () => resolve({ ok: false });
    } catch {
      resolve({ ok: false });
    }
  });
}

async function readHistory(key: string): Promise<Message[] | null> {
  const stored = await historyRequest<Message[]>("readonly", store => store.get(key));
  // Histories saved before the move are still read from their old place.
  return stored.value || readJson<Message[] | null>(key, null);
}

async function writeHistory(key: string, rows: Message[]): Promise<void> {
  if ((await historyRequest("readwrite", store => store.put(rows, key))).ok) await storage.removeItem(key);
  else await writeJson(key, rows);
}

async function removeHistory(key: string): Promise<void> {
  await historyRequest("readwrite", store => store.delete(key));
  await storage.removeItem(key);
}

async function cacheAllowed(userId: string): Promise<boolean> {
  return (await storage.getItem<string>(revokedKey(userId), "")) !== "true";
}

export async function activateChatOfflineCache(userId: string): Promise<void> {
  await storage.setItem(LAST_ACCOUNT_KEY, userId);
  await storage.removeItem(revokedKey(userId));
}

export function cacheableMessage(message: Message, now = Date.now()): Message | null {
  if (message.deleted || message.id.startsWith("pending:") && !message.client_id) return null;
  const expiresAt = (message as Message & { expires_at?: string | null }).expires_at;
  if (expiresAt && Date.parse(expiresAt) <= now) return null;
  if (message.attachments?.some(attachment => attachment.view_once)
    || message.status_reply?.attachments?.some(attachment => attachment.view_once)) return null;
  // Keep what is needed to show a file from the device's media cache, never an
  // address. Files still being sent only exist in this page.
  const files = (message.attachments || []).filter(file => !file.local_url && !file.uploading && !file.upload_failed
    && !message.id.startsWith("pending:"))
    .map(({ id, name, mime, size, duration_seconds, sticker }) => ({
      id, name, mime, size, url: "",
      ...(duration_seconds === undefined ? {} : { duration_seconds }),
      ...(sticker ? { sticker } : {}),
    }));
  const filesKept = files.length > 0 && files.length === message.attachments?.length;
  const hasAttachments = Boolean(message.attachments?.length || message.status_reply?.attachments?.length);
  const attachmentPreview = summarizeAttachment(message);
  const statusReply = message.status_reply
    ? { ...message.status_reply, attachments: [] }
    : undefined;
  const { offline_attachments: missing, ...kept } = message;
  return {
    ...kept,
    attachments: files,
    ...(statusReply ? { status_reply: statusReply } : {}),
    ...(!filesKept && (hasAttachments || missing) ? { offline_attachments: true } : {}),
    ...(attachmentPreview ? { offline_attachment_preview: attachmentPreview } : {}),
  };
}

export function cacheableMessages(messages: Message[], now = Date.now()): Message[] {
  return messages
    .map(message => cacheableMessage(message, now))
    .filter((message): message is Message => Boolean(message))
    .slice(-MESSAGE_CACHE_LIMIT);
}

export function cacheableConversations(rows: Conversation[]): Conversation[] {
  return rows.map(row => {
    const last = row.last_message ? cacheableMessage(row.last_message) : null;
    return {
      ...row,
      photo: "",
      member_profiles: row.member_profiles.map(person => ({ ...person, avatar: "" })),
      last_message: last || undefined,
    };
  });
}

export async function getCachedConversations(userId: string, archived = false): Promise<Conversation[] | null> {
  if (!(await cacheAllowed(userId))) return null;
  const value = await readJson<Conversation[] | null>(listKey(userId, archived), null);
  if (!Array.isArray(value)) return null;
  const now = Date.now();
  const rows = value.map(row => {
    const expiresAt = (row.last_message as Message & { expires_at?: string | null } | undefined)?.expires_at;
    if (expiresAt && Date.parse(expiresAt) <= now) return { ...row, last_message: undefined, unread: 0 };
    return row;
  });
  memoryConversations.set(memoryListKey(userId, archived), rows);
  return rows;
}

export function getMemoryCachedConversations(userId: string, archived = false): Conversation[] | null {
  if (!userId) return null;
  const rows = memoryConversations.get(memoryListKey(userId, archived));
  if (!rows) return null;
  const now = Date.now();
  return rows.map(row => {
    const expiresAt = (row.last_message as Message & { expires_at?: string | null } | undefined)?.expires_at;
    if (expiresAt && Date.parse(expiresAt) <= now) return { ...row, last_message: undefined, unread: 0 };
    return row;
  });
}

export async function saveCachedConversations(userId: string, rows: Conversation[], archived = false): Promise<void> {
  if (!(await cacheAllowed(userId))) return;
  const key = listKey(userId, archived);
  memoryConversations.set(memoryListKey(userId, archived), rows);
  await writeJson(key, cacheableConversations(rows));
  if (!(await cacheAllowed(userId))) {
    memoryConversations.delete(memoryListKey(userId, archived));
    await storage.removeItem(key);
  }
}

export async function getCachedMessages(userId: string, conversationId: string): Promise<Message[] | null> {
  if (!(await cacheAllowed(userId))) return null;
  const rows = await readHistory(messagesKey(userId, conversationId));
  if (!Array.isArray(rows)) return null;
  const now = Date.now();
  const valid = rows.filter(message => {
    const expiresAt = (message as Message & { expires_at?: string | null }).expires_at;
    return !expiresAt || Date.parse(expiresAt) > now;
  });
  if (valid.length && !memoryMessages.has(memoryKey(userId, conversationId))) {
    memoryMessages.set(memoryKey(userId, conversationId), valid);
  }
  return valid;
}

export async function saveCachedMessages(userId: string, conversationId: string, messages: Message[]): Promise<void> {
  if (!userId || !(await cacheAllowed(userId))) return;
  setMemoryCachedMessages(userId, conversationId, messages);
  const key = messagesKey(userId, conversationId);
  const safe = cacheableMessages(messages);
  await writeHistory(key, safe);
  if (!(await cacheAllowed(userId))) {
    memoryMessages.delete(memoryKey(userId, conversationId));
    await removeHistory(key);
    return;
  }
  const index = await readJson<string[]>(indexKey(userId), []);
  if (!index.includes(conversationId)) {
    await writeJson(indexKey(userId), [...index, conversationId]);
  }
}

export async function getConversationScrollPosition(userId: string, conversationId: string): Promise<ConversationScrollPosition | null> {
  if (!userId || !conversationId || !(await cacheAllowed(userId))) return null;
  const position = await readJson<ConversationScrollPosition | null>(scrollPositionKey(userId, conversationId), null);
  if (!position || typeof position !== "object") return null;
  if (typeof position.at_bottom !== "boolean" || !Number.isFinite(position.offset)) return null;
  if (position.message_id !== undefined && typeof position.message_id !== "string") return null;
  return {
    ...(position.message_id ? { message_id: position.message_id } : {}),
    offset: Math.max(0, position.offset),
    at_bottom: position.at_bottom,
  };
}

export async function saveConversationScrollPosition(
  userId: string,
  conversationId: string,
  position: ConversationScrollPosition,
): Promise<void> {
  if (!userId || !conversationId || !(await cacheAllowed(userId))) return;
  const safePosition: ConversationScrollPosition = {
    ...(typeof position.message_id === "string" && position.message_id ? { message_id: position.message_id } : {}),
    offset: Number.isFinite(position.offset) ? Math.max(0, position.offset) : 0,
    at_bottom: Boolean(position.at_bottom),
  };
  const key = scrollPositionKey(userId, conversationId);
  await writeJson(key, safePosition);
  if (!(await cacheAllowed(userId))) {
    await storage.removeItem(key);
    return;
  }
  const index = await readJson<string[]>(indexKey(userId), []);
  if (!index.includes(conversationId)) await writeJson(indexKey(userId), [...index, conversationId]);
}

let queueWrite = Promise.resolve();
async function updateQueue(userId: string, update: (rows: QueuedMessage[]) => QueuedMessage[]): Promise<boolean> {
  let result: QueuedMessage[] = [];
  let saved = false;
  const operation = queueWrite.catch(() => {}).then(async () => {
    if (!(await cacheAllowed(userId))) return;
    const current = await readJson<QueuedMessage[]>(queueKey(userId), []);
    result = update(Array.isArray(current) ? current : []);
    saved = await writeJson(queueKey(userId), result);
    if (!(await cacheAllowed(userId))) {
      await storage.removeItem(queueKey(userId));
      saved = false;
    }
  });
  queueWrite = operation;
  await operation;
  return saved;
}

export async function getQueuedMessages(userId: string, conversationId?: string): Promise<QueuedMessage[]> {
  if (!(await cacheAllowed(userId))) return [];
  const rows = await readJson<QueuedMessage[]>(queueKey(userId), []);
  if (!Array.isArray(rows)) return [];
  return conversationId ? rows.filter(row => row.message.conversation_id === conversationId) : rows;
}

export async function saveQueuedMessage(userId: string, item: QueuedMessage): Promise<boolean> {
  return updateQueue(userId, rows => [
    ...rows.filter(row => row.payload.client_id !== item.payload.client_id),
    item,
  ]);
}

export async function removeQueuedMessage(userId: string, clientId: string): Promise<void> {
  await updateQueue(userId, rows => rows.filter(row => row.payload.client_id !== clientId));
}

export async function addPendingRead(userId: string, conversationId: string): Promise<void> {
  if (!(await cacheAllowed(userId))) return;
  const key = readsKey(userId);
  const rows = await readJson<string[]>(key, []);
  if (!rows.includes(conversationId)) {
    await writeJson(key, [...rows, conversationId]);
    if (!(await cacheAllowed(userId))) await storage.removeItem(key);
  }
}

export async function getPendingReads(userId: string): Promise<string[]> {
  if (!(await cacheAllowed(userId))) return [];
  const rows = await readJson<string[]>(readsKey(userId), []);
  return Array.isArray(rows) ? rows : [];
}

export async function removePendingRead(userId: string, conversationId: string): Promise<void> {
  const key = readsKey(userId);
  const rows = await readJson<string[]>(key, []);
  await writeJson(key, rows.filter(id => id !== conversationId));
}

export async function removeCachedConversationMessages(userId: string, conversationId: string): Promise<void> {
  if (!userId || !conversationId) return;
  memoryMessages.delete(memoryKey(userId, conversationId));
  await removeHistory(messagesKey(userId, conversationId));
  await storage.removeItem(scrollPositionKey(userId, conversationId));
  const index = await readJson<string[]>(indexKey(userId), []);
  if (index.includes(conversationId)) {
    await writeJson(indexKey(userId), index.filter(id => id !== conversationId));
  }
}

export async function clearChatOfflineCache(userId: string): Promise<void> {
  for (const key of [...memoryMessages.keys()]) {
    if (key.startsWith(`${userId}::`)) memoryMessages.delete(key);
  }
  for (const key of [...memoryConversations.keys()]) {
    if (key.startsWith(`${userId}::`)) memoryConversations.delete(key);
  }
  void clearPersistentMediaCache(userId);
  await storage.setItem(revokedKey(userId), "true");
  const conversations = await readJson<string[]>(indexKey(userId), []);
  await Promise.all([
    storage.removeItem(listKey(userId)),
    storage.removeItem(listKey(userId, true)),
    storage.removeItem(indexKey(userId)),
    storage.removeItem(queueKey(userId)),
    storage.removeItem(readsKey(userId)),
    ...conversations.flatMap(id => [
      removeHistory(messagesKey(userId, id)),
      storage.removeItem(scrollPositionKey(userId, id)),
    ]),
  ]);
  if ((await storage.getItem<string>(LAST_ACCOUNT_KEY, "")) === userId) {
    await storage.removeItem(LAST_ACCOUNT_KEY);
  }
}

export async function clearLastChatOfflineCache(): Promise<void> {
  const userId = await storage.getItem<string>(LAST_ACCOUNT_KEY, "");
  if (userId) await clearChatOfflineCache(userId);
}

export const offlineCacheLimits = { messages: MESSAGE_CACHE_LIMIT };
