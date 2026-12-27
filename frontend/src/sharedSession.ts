import { Platform } from "react-native";

// One sign-in for spiloveure.org, chat.*, retrait.* and adminbiz.*. The panel
// itself still needs the second factor, whose token is never shared.
const SHARED_HOSTS = new Set([
  "spiloveure.org", "www.spiloveure.org", "chat.spiloveure.org", "retrait.spiloveure.org",
  "adminbiz.spiloveure.org",
]);
const NAME = "spv_auth";
const SIGNED_OUT = "signed-out";

function enabled(): boolean {
  return Platform.OS === "web"
    && process.env.EXPO_PUBLIC_CAPACITOR_NATIVE !== "1"
    && typeof window !== "undefined"
    && typeof document !== "undefined"
    && SHARED_HOSTS.has(window.location.hostname.toLowerCase());
}

function read(): string | null {
  if (!enabled()) return null;
  const match = document.cookie.match(new RegExp(`(?:^|; )${NAME}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

function write(value: string, maxAge: number) {
  if (!enabled()) return;
  document.cookie = `${NAME}=${encodeURIComponent(value)}; Domain=spiloveure.org; Path=/; Max-Age=${maxAge}; Secure; SameSite=Lax`;
}

export function getSharedToken(): string | null {
  const value = read();
  return value && value !== SIGNED_OUT ? value : null;
}

export function isSharedSignedOut(): boolean {
  return read() === SIGNED_OUT;
}

export function setSharedToken(token: string) {
  write(token, 30 * 86400);
}

export function markSharedSignedOut() {
  write(SIGNED_OUT, 30 * 86400);
}
