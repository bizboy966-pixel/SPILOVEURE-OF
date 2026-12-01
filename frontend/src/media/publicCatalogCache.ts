import { Image as CachedImage } from "expo-image";
import { resolveMediaUrl } from "@/src/api";

export type PublicCatalogName = "ebooks" | "formations" | "marketplace";

type CatalogRow = {
  image_url?: string | null;
  images?: string[] | null;
};

const catalogs = new Map<string, unknown[]>();
const prefetching = new Set<string>();
const MAX_CACHED_CATALOGS = 3;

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

  const imageUrls = name === "marketplace"
    ? rows.slice(0, 3).flatMap((row) => (row.images || []).slice(0, 2))
    : rows.slice(0, 8).map((row) => row.image_url);
  prefetchMediaUrls(imageUrls);
}
