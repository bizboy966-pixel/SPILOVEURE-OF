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

export function getUserSubdomainDestination(hostname: string | null | undefined): string | null {
  if (typeof hostname !== "string") return null;
  const normalized = normalizeHostname(hostname);
  return USER_SUBDOMAIN_DESTINATIONS[normalized] || null;
}

export function getUserSubdomainHostForRoute(segments: readonly string[]): string | null {
  const routeSegments = segments.map((segment) => segment.toLowerCase());
  if (routeSegments.includes("messenger")) return CHAT_SUBDOMAIN_HOST;
  if (routeSegments.includes("withdrawal")) return WITHDRAWAL_SUBDOMAIN_HOST;
  return null;
}

const IDENTITY_ROUTES = new Set(["(auth)", "account-access", "verify-email", "welcome"]);
const NEXT_BY_HOST: Record<string, string> = {
  [CHAT_SUBDOMAIN_HOST]: "chat",
  [WITHDRAWAL_SUBDOMAIN_HOST]: "retrait",
};

/** Sign-in screens opened on a user subdomain belong to the main site. */
export function getMainSiteIdentityUrl(
  currentUrl: string,
  segments: readonly string[],
  route: string,
): string | null {
  if (!IDENTITY_ROUTES.has((segments[0] || "").toLowerCase())) return null;
  try {
    const current = new URL(currentUrl);
    const next = NEXT_BY_HOST[normalizeHostname(current.hostname)];
    if (!next || !route.startsWith("/") || route.startsWith("//")) return null;
    const url = new URL(route, current);
    url.protocol = "https:";
    url.hostname = "spiloveure.org";
    url.port = "";
    url.searchParams.set("next", next);
    return url.toString();
  } catch {
    return null;
  }
}

/** Only the two known values of `next` are honoured: never an arbitrary URL. */
export function getPostLoginDestination(next: unknown): string | null {
  if (next === "chat") return "/messenger";
  if (next === "retrait") return "/(app)/withdrawal";
  return null;
}

/**
 * The router's current route with its query. `window.location` can still show
 * the previous page when a route effect runs, so it must not be used here.
 */
export function buildRoute(pathname: string, params: Record<string, unknown>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "string") query.set(key, value);
  }
  const search = query.toString();
  return search ? `${pathname}?${search}` : pathname;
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
