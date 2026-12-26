const USER_SUBDOMAIN_DESTINATIONS: Record<string, string> = {
  "chat.spiloveure.org": "/messenger",
  "retrait.spiloveure.org": "/(app)/withdrawal",
};

export function getUserSubdomainDestination(hostname: string | null | undefined): string | null {
  if (typeof hostname !== "string") return null;
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  return USER_SUBDOMAIN_DESTINATIONS[normalized] || null;
}
