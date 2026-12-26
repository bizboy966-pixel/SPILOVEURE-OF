import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

import { CHAT_SUBDOMAIN_HOST } from "../siteSubdomainRouting";

// Opening the Chat inside the page already loaded is instant; going to the Chat
// address reloads the whole site. The one thing the browser keeps separately for
// each address is the six-digit Chat access code, so each address records in a
// shared cookie whether it holds one. The Chat is always opened where the code is.
export const ACCESS_CODE_PREFIX = "spv.chat.access-code.";
const CHAT_COOKIE = "spv_chat_app";
const MAIN_COOKIE = "spv_chat_main";
const MAIN_HOSTS = ["spiloveure.org", "www.spiloveure.org"];

function host(): string {
  if (Platform.OS !== "web" || typeof window === "undefined" || typeof document === "undefined") return "";
  return window.location.hostname.toLowerCase();
}

function marked(name: string, state: "open" | "locked"): boolean {
  return new RegExp(`(?:^|; )${name}=${state}(?:;|$)`).test(document.cookie);
}

/** Record whether any account on this address is protected by a code. */
export async function publishChatLockState(): Promise<void> {
  const current = host();
  const name = current === CHAT_SUBDOMAIN_HOST ? CHAT_COOKIE : MAIN_HOSTS.includes(current) ? MAIN_COOKIE : "";
  if (!name) return;
  try {
    const keys = await AsyncStorage.getAllKeys();
    const state = keys.some(key => key.startsWith(ACCESS_CODE_PREFIX)) ? "locked" : "open";
    document.cookie = `${name}=${state}; Domain=spiloveure.org; Path=/; Max-Age=31536000; Secure; SameSite=Lax`;
  } catch {
    // Without the marker the main site keeps using the Chat address.
  }
}

/** True in the Android app, and on the main site once the Chat address has no code. */
export function chatOpensInPlace(): boolean {
  if (process.env.EXPO_PUBLIC_CAPACITOR_NATIVE === "1") return true;
  return MAIN_HOSTS.includes(host()) && marked(CHAT_COOKIE, "open");
}

/** On the Chat address: where to go when the code was set on the main site. */
export function chatMainSiteUrl(): string | null {
  if (host() !== CHAT_SUBDOMAIN_HOST) return null;
  if (!marked(CHAT_COOKIE, "open") || !marked(MAIN_COOKIE, "locked")) return null;
  const url = new URL(window.location.href);
  url.hostname = "spiloveure.org";
  url.pathname = "/messenger";
  return url.toString();
}
