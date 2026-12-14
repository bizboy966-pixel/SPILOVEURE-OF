import { storage } from "@/src/utils/storage";
import type { Conversation } from "./types";

export type ChatFolder = {
  id: string;
  name: string;
  type: "unread" | "personal" | "custom";
  conversationIds: string[];
};

const STORAGE_PREFIX = "spv_chat_folders_v1:";
const listeners = new Map<string, Set<(folders: ChatFolder[]) => void>>();

export function getChatFoldersStorageKey(userId: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(userId)}`;
}

function isFolder(value: unknown): value is ChatFolder {
  if (!value || typeof value !== "object") return false;
  const folder = value as Partial<ChatFolder>;
  return typeof folder.id === "string"
    && typeof folder.name === "string"
    && (folder.type === "unread" || folder.type === "personal" || folder.type === "custom")
    && Array.isArray(folder.conversationIds)
    && folder.conversationIds.every(id => typeof id === "string");
}

export function parseChatFolders(value: unknown): ChatFolder[] {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const seenIds = new Set<string>();
  const seenTypes = new Set<string>();
  return parsed.filter(isFolder).map(folder => ({
    id: folder.id.trim(),
    name: folder.name.trim(),
    type: folder.type,
    conversationIds: [...new Set(folder.conversationIds.filter(Boolean))],
  })).filter(folder => {
    if (!folder.id || !folder.name || seenIds.has(folder.id)) return false;
    if (folder.type !== "custom" && seenTypes.has(folder.type)) return false;
    seenIds.add(folder.id);
    if (folder.type !== "custom") seenTypes.add(folder.type);
    return true;
  });
}

export async function loadChatFolders(userId: string): Promise<ChatFolder[]> {
  if (!userId.trim()) return [];
  const raw = await storage.getItem<string>(getChatFoldersStorageKey(userId), "");
  return parseChatFolders(raw);
}

export async function saveChatFolders(userId: string, folders: ChatFolder[]): Promise<void> {
  if (!userId.trim()) throw new Error("Un identifiant de compte est nécessaire pour enregistrer les dossiers.");
  const safeFolders = parseChatFolders(folders);
  const saved = await storage.setItem(getChatFoldersStorageKey(userId), JSON.stringify(safeFolders));
  if (!saved) throw new Error("L’enregistrement des dossiers a échoué.");
  listeners.get(userId)?.forEach(listener => listener(safeFolders));
}

export function subscribeToChatFolders(userId: string, listener: (folders: ChatFolder[]) => void): () => void {
  if (!userId.trim()) return () => undefined;
  const accountListeners = listeners.get(userId) || new Set<(folders: ChatFolder[]) => void>();
  accountListeners.add(listener);
  listeners.set(userId, accountListeners);
  return () => {
    accountListeners.delete(listener);
    if (!accountListeners.size) listeners.delete(userId);
  };
}

export function createChatFolderId(): string {
  return `folder-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function recommendedFolderExists(folders: ChatFolder[], type: "unread" | "personal"): boolean {
  return folders.some(folder => folder.type === type);
}

export function matchesChatFolder(folder: ChatFolder, conversation: Conversation): boolean {
  if (conversation.archived) return false;
  if (folder.type === "unread") return conversation.unread > 0;
  if (folder.type === "personal") return conversation.kind === "private" && !conversation.is_saved;
  return folder.conversationIds.includes(conversation.id);
}

