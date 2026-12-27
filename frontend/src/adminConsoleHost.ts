export const ADMIN_CONSOLE_HOSTNAME = "adminbiz.spiloveure.org";

export function isAdminConsoleHost(hostname: string | null | undefined): boolean {
  return typeof hostname === "string" &&
    hostname.toLowerCase().replace(/\.$/, "") === ADMIN_CONSOLE_HOSTNAME;
}

// Like chat.* and retrait.*, the console address is reached by an action. Typed
// by hand, it sends to the member side.
export const MEMBER_HOME_URL = "https://spiloveure.org/dashboard";
const REQUEST = "spv_admin_open";

export function isAllowedAdminConsoleRoute(
  segments: readonly string[], verified: boolean, requested: boolean,
): boolean {
  if (segments[0] === "(admin)") return verified;
  return segments[0] === "admin-entry" && (verified || requested);
}

function writeRequest(maxAge: number) {
  document.cookie = `${REQUEST}=1; Domain=spiloveure.org; Path=/; Max-Age=${maxAge}; Secure; SameSite=Lax`;
}

/** From the member menu on the main site: the panel loads at its own address. */
export function openAdminConsole(): void {
  writeRequest(120);
  window.location.assign(`https://${ADMIN_CONSOLE_HOSTNAME}/admin-entry`);
}

export function hasAdminOpenRequest(): boolean {
  return typeof document !== "undefined" && new RegExp(`(?:^|; )${REQUEST}=1`).test(document.cookie);
}

export function clearAdminOpenRequest(): void {
  if (typeof document !== "undefined") writeRequest(0);
}
