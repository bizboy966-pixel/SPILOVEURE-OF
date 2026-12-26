export const ADMIN_CONSOLE_HOSTNAME = "adminbiz.spiloveure.org";

export function isAdminConsoleHost(hostname: string | null | undefined): boolean {
  return typeof hostname === "string" &&
    hostname.toLowerCase().replace(/\.$/, "") === ADMIN_CONSOLE_HOSTNAME;
}

export function isAllowedAdminConsoleRoute(segments: readonly string[]): boolean {
  const [group, route] = segments;
  if (group === "(admin)" || group === "admin-entry") return true;
  return group === "(auth)" && (route === "login" || route === "forgot-password");
}
