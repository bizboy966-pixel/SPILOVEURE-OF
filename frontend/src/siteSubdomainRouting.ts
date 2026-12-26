export const CHAT_SUBDOMAIN_HOST = "chat.spiloveure.org";
export const WITHDRAWAL_SUBDOMAIN_HOST = "retrait.spiloveure.org";

const USER_SUBDOMAIN_DESTINATIONS: Record<string, string> = {
  [CHAT_SUBDOMAIN_HOST]: "/messenger",
  [WITHDRAWAL_SUBDOMAIN_HOST]: "/(app)/withdrawal",
};

const KNOWN_SPILOVEURE_HOSTS = new Set([
  "spiloveure.org",
  "www.spiloveure.org",
  "adminbiz.spiloveure.org",
  CHAT_SUBDOMAIN_HOST,
  WITHDRAWAL_SUBDOMAIN_HOST,
]);

function normalizeHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, "");
}

function firstParamValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return "";
}

export function getUserSubdomainDestination(hostname: string | null | undefined): string | null {
  if (typeof hostname !== "string") return null;
  const normalized = normalizeHostname(hostname);
  return USER_SUBDOMAIN_DESTINATIONS[normalized] || null;
}

export function getUserSubdomainHostForRoute(
  segments: readonly string[],
  params?: { source?: unknown; returnTo?: unknown },
): string | null {
  const routeSegments = segments.map((segment) => segment.toLowerCase());
  const source = firstParamValue(params?.source).toLowerCase();
  const returnTo = firstParamValue(params?.returnTo)
    .toLowerCase()
    .replace(/%2f/g, "/");

  if (
    routeSegments.includes("messenger")
    || source === "chat"
    || /^\/(?:\(app\)\/)?messenger(?:[/?#]|$)/.test(returnTo)
    || returnTo.includes("source=chat")
  ) {
    return CHAT_SUBDOMAIN_HOST;
  }

  if (routeSegments.includes("withdrawal")) return WITHDRAWAL_SUBDOMAIN_HOST;
  return null;
}

export function getUserSubdomainRedirectUrl(
  currentUrl: string,
  targetHost: string,
  targetRoute?: string,
): string | null {
  const normalizedTarget = normalizeHostname(targetHost);
  if (!USER_SUBDOMAIN_DESTINATIONS[normalizedTarget]) return null;

  try {
    const url = new URL(currentUrl);
    const currentHost = normalizeHostname(url.hostname);
    if (!KNOWN_SPILOVEURE_HOSTS.has(currentHost) || currentHost === normalizedTarget) return null;

    if (targetRoute !== undefined) {
      if (!targetRoute.startsWith("/") || targetRoute.startsWith("//")) return null;
      const routeUrl = new URL(targetRoute, "https://spiloveure.org");
      if (routeUrl.origin !== "https://spiloveure.org") return null;
      url.pathname = routeUrl.pathname;
      url.search = routeUrl.search;
      url.hash = routeUrl.hash;
    }

    url.protocol = "https:";
    url.hostname = normalizedTarget;
    url.port = "";
    return url.toString();
  } catch {
    return null;
  }
}
