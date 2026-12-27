import { Image as CachedImage } from "expo-image";
import { Platform } from "react-native";
import { resolveMediaUrl } from "@/src/api";
import { storage } from "@/src/utils/storage";

export type PublicCatalogName = "ebooks" | "formations" | "marketplace";

type CatalogRow = {
  image_url?: string | null;
  images?: string[] | null;
};

const catalogs = new Map<string, unknown[]>();
const prefetching = new Set<string>();
const MAX_CACHED_CATALOGS = 3;
const PERSISTED_CATALOGS_KEY = "spiloveure.offline.public-catalogs.v1";
const OFFLINE_CATALOG_OWNER_KEY = "spiloveure.offline.public-catalog-owner.v1";
const MAX_PERSISTED_CATALOGS = 6;
const MAX_CATALOG_BYTES = 350_000;
const CATALOG_TTL_MS = 90 * 24 * 60 * 60 * 1000;

type PersistedCatalog = { version: 1; savedAt: number; rows: unknown[] };

const PUBLIC_FIELDS: Record<"ebooks" | "formations", string[]> = {
  formations: ["id", "title", "description", "image_url", "video_url", "pdf_url", "audio_url", "category", "server_video", "multi_part"],
  ebooks: ["id", "title", "description", "image_url", "pdf_url"],
};

function persistedKey(userId: string, name: "ebooks" | "formations") {
  return `spiloveure.offline.catalog.${encodeURIComponent(userId)}.${name}.v1`;
}

export function rememberOfflineCatalogOwner(userId: string | undefined): void {
  if (Platform.OS === "web" && userId && userId.length <= 160) {
    void storage.setItem(OFFLINE_CATALOG_OWNER_KEY, userId);
  }
}

export async function getOfflineCatalogOwner(): Promise<string | null> {
  if (Platform.OS !== "web") return null;
  try {
    const owner = await storage.getItem(OFFLINE_CATALOG_OWNER_KEY, "");
    return typeof owner === "string" && owner.length > 0 && owner.length <= 160 ? owner : null;
  } catch {
    return null;
  }
}

export async function clearOfflineCatalogOwner(): Promise<void> {
  if (Platform.OS === "web") await storage.removeItem(OFFLINE_CATALOG_OWNER_KEY);
}

function sanitizeRows(rows: unknown[], name: "ebooks" | "formations") {
  const allowed = PUBLIC_FIELDS[name];
  return rows.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return [];
    const source = candidate as Record<string, unknown>;
    if (typeof source.id !== "string" || typeof source.title !== "string") return [];
    const row: Record<string, unknown> = {};
    for (const field of allowed) {
      const value = source[field];
      if (typeof value === "string") row[field] = value;
      else if ((field === "server_video" || field === "multi_part") && typeof value === "boolean") row[field] = value;
    }
    if (name === "formations" && Array.isArray(source.parts)) {
      row.parts = source.parts.flatMap((part: any) => typeof part?.number === "number"
        ? [{ number: part.number, server_video: part.server_video === true,
             video_url: typeof part.video_url === "string" ? part.video_url : "" }]
        : []);
    }
    return [row];
  });
}

function parseCatalog(raw: string | null): PersistedCatalog | null {
  if (!raw || raw.length > MAX_CATALOG_BYTES) return null;
  try {
    const value = JSON.parse(raw);
    if (value?.version !== 1 || !Array.isArray(value.rows) ||
        typeof value.savedAt !== "number" || Date.now() - value.savedAt > CATALOG_TTL_MS) return null;
    return value as PersistedCatalog;
  } catch {
    return null;
  }
}

async function touchPersistedCatalog(key: string) {
  if (Platform.OS !== "web") return;
  try {
    const current = await storage.getItem(PERSISTED_CATALOGS_KEY, "[]");
    const keys = JSON.parse(String(current || "[]"));
    const next = [key, ...(Array.isArray(keys) ? keys.filter((item) => item !== key) : [])]
      .slice(0, MAX_PERSISTED_CATALOGS);
    await storage.setItem(PERSISTED_CATALOGS_KEY, JSON.stringify(next));
    for (const staleKey of Array.isArray(keys) ? keys.slice(MAX_PERSISTED_CATALOGS - 1) : []) {
      if (typeof staleKey === "string" && !next.includes(staleKey)) await storage.removeItem(staleKey);
    }
  } catch { /* A storage quota issue must not block the online catalog. */ }
}

export async function getStoredPublicCatalog<T>(
  userId: string | undefined,
  name: "ebooks" | "formations",
): Promise<T[] | null> {
  if (Platform.OS !== "web" || !userId || userId.length > 160) return null;
  const key = persistedKey(userId, name);
  try {
    const raw = await storage.getItem(key, "");
    const record = parseCatalog(typeof raw === "string" ? raw : null);
    if (!record) return null;
    await touchPersistedCatalog(key);
    const rows = sanitizeRows(record.rows, name) as T[];
    const memoryKey = catalogKey(userId, name);
    catalogs.delete(memoryKey);
    catalogs.set(memoryKey, rows);
    return rows;
  } catch {
    return null;
  }
}

function catalogKey(userId: string | undefined, name: PublicCatalogName) {
  return `${userId || "anonymous"}:${name}`;
}

export function getPublicCatalog<T>(
  userId: string | undefined,
  name: PublicCatalogName,
): T[] | null {
  return (catalogs.get(catalogKey(userId, name)) as T[] | undefined) ?? null;
}

export function prefetchMediaUrls(urls: Array<string | null | undefined>) {
  const uniqueUrls = Array.from(new Set(
    urls
      .filter((url): url is string => Boolean(url))
      .map(resolveMediaUrl)
      .filter(Boolean),
  )).filter((url) => !prefetching.has(url));

  if (uniqueUrls.length === 0) return;
  uniqueUrls.forEach((url) => prefetching.add(url));
  void CachedImage.prefetch(uniqueUrls, { cachePolicy: "memory-disk" })
    .catch(() => false)
    .finally(() => uniqueUrls.forEach((url) => prefetching.delete(url)));
}

export function setPublicCatalog<T extends CatalogRow>(
  userId: string | undefined,
  name: PublicCatalogName,
  rows: T[],
) {
  const key = catalogKey(userId, name);
  catalogs.delete(key);
  catalogs.set(key, rows);
  while (catalogs.size > MAX_CACHED_CATALOGS) {
    const oldestKey = catalogs.keys().next().value;
    if (!oldestKey) break;
    catalogs.delete(oldestKey);
  }

  if ((name === "ebooks" || name === "formations") && Platform.OS === "web" && userId && userId.length <= 160) {
    const safeRows = sanitizeRows(rows, name);
    const serialized = JSON.stringify({ version: 1, savedAt: Date.now(), rows: safeRows } satisfies PersistedCatalog);
    if (serialized.length <= MAX_CATALOG_BYTES) {
      const key = persistedKey(userId, name);
      void storage.setItem(key, serialized).then(() => touchPersistedCatalog(key));
    }
  }

  const imageUrls = name === "marketplace"
    ? rows.slice(0, 3).flatMap((row) => (row.images || []).slice(0, 2))
    : rows.slice(0, 8).map((row) => row.image_url);
  prefetchMediaUrls(imageUrls);
}
