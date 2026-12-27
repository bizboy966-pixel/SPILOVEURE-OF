import { Platform } from "react-native";
import { storage } from "@/src/utils/storage";

// Who was signed in last time, so that the application opens at once and checks
// with the server afterwards. Never holds balances, earnings or passwords, and
// the server still authorises every request.
const MAIN_KEY = "spv.session.main.v1";
const CHAT_KEY = "spv.session.chat.v1";
// chat.* and the main site share one Chat cookie but not their storage: this
// marker tells each of them which Chat account is the current one.
const CHAT_OWNER_COOKIE = "spv_chat_uid";

const MONEY = /balance|commission|total_|wallet|earn/i;

async function read(key: string): Promise<any> {
  try {
    const raw = await storage.secureGet(key, "");
    return typeof raw === "string" && raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

const tokenMark = (token: string) => token.slice(-24);

/** Only settled accounts: a pending one must ask the server before routing. */
export async function saveMainSnapshot(token: string | null, user: any): Promise<void> {
  if (!token || !user || user.role === "admin" || user.status !== "active" || !(user.max_level >= 1)) {
    await storage.secureRemove(MAIN_KEY);
    return;
  }
  const kept = Object.fromEntries(Object.entries(user).filter(([name]) => !MONEY.test(name)));
  await storage.secureSet(MAIN_KEY, JSON.stringify({ token: tokenMark(token), user: kept }));
}

export async function loadMainSnapshot(token: string): Promise<any> {
  const saved = await read(MAIN_KEY);
  return saved && saved.token === tokenMark(token) ? saved.user : null;
}

export async function clearMainSnapshot(): Promise<void> {
  await storage.secureRemove(MAIN_KEY);
}

function onSharedSite(): boolean {
  return Platform.OS === "web" && typeof window !== "undefined" && typeof document !== "undefined"
    && /(^|\.)spiloveure\.org$/i.test(window.location.hostname);
}

function writeChatOwner(userId: string) {
  if (!onSharedSite()) return;
  document.cookie = `${CHAT_OWNER_COOKIE}=${encodeURIComponent(userId)}; Domain=spiloveure.org; Path=/; Max-Age=${userId ? 30 * 86400 : 0}; Secure; SameSite=Lax`;
}

export async function saveChatSnapshot(user: { id: string }): Promise<void> {
  writeChatOwner(user.id);
  await storage.secureSet(CHAT_KEY, JSON.stringify(user));
}

export async function loadChatSnapshot(): Promise<any> {
  const saved = await read(CHAT_KEY);
  if (!saved?.id) return null;
  if (onSharedSite() && !document.cookie.split("; ").includes(`${CHAT_OWNER_COOKIE}=${encodeURIComponent(saved.id)}`)) return null;
  return saved;
}

export async function clearChatSnapshot(): Promise<void> {
  writeChatOwner("");
  await storage.secureRemove(CHAT_KEY);
}
