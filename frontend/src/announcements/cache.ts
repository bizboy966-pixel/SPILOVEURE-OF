import { api } from "@/src/api";
import { storage } from "@/src/utils/storage";

export type Announcement = {
  id: string;
  title?: string;
  message: string;
  priority?: string;
  starts_at?: string;
  ends_at?: string;
};

type CacheRecord = {
  version: 1;
  savedAt: number;
  items: Announcement[];
};

const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_CHARS = 200_000;
const CACHE_KEY_PREFIX = "spiloveure.offline.announcements.v1:";

const memoryCache = new Map<string, CacheRecord>();
const inFlight = new Map<string, Promise<Announcement[]>>();

function cacheKey(userId: string) {
  return `${CACHE_KEY_PREFIX}${encodeURIComponent(userId)}`;
}

function sanitizeAnnouncements(value: unknown): Announcement[] {
  if (!Array.isArray(value)) return [];
  const now = Date.now();

  return value.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return [];
    const source = candidate as Record<string, unknown>;
    if (
      typeof source.id !== "string" ||
      typeof source.message !== "string" ||
      source.active === false
    ) {
      return [];
    }

    const startsAt = typeof source.starts_at === "string" ? source.starts_at : undefined;
    const endsAt = typeof source.ends_at === "string" ? source.ends_at : undefined;
    const startsAtMs = startsAt ? Date.parse(startsAt) : Number.NaN;
    const endsAtMs = endsAt ? Date.parse(endsAt) : Number.NaN;
    if (Number.isFinite(startsAtMs) && startsAtMs > now) return [];
    if (Number.isFinite(endsAtMs) && endsAtMs < now) return [];

    return [{
      id: source.id,
      ...(typeof source.title === "string" ? { title: source.title } : {}),
      message: source.message,
      ...(typeof source.priority === "string" ? { priority: source.priority } : {}),
      ...(startsAt ? { starts_at: startsAt } : {}),
      ...(endsAt ? { ends_at: endsAt } : {}),
    }];
  });
}

export async function getCachedAnnouncements(userId: string): Promise<Announcement[] | null> {
  if (!userId || userId.length > 160) return null;
  const key = cacheKey(userId);
  const inMemory = memoryCache.get(userId);
  if (inMemory && Date.now() - inMemory.savedAt <= CACHE_TTL_MS) {
    return sanitizeAnnouncements(inMemory.items);
  }

  try {
    const raw = await storage.getItem<string>(key, "");
    if (typeof raw !== "string" || raw.length > MAX_CACHE_CHARS) return null;
    const record = JSON.parse(raw) as Partial<CacheRecord>;
    if (
      record.version !== 1 ||
      typeof record.savedAt !== "number" ||
      Date.now() - record.savedAt > CACHE_TTL_MS ||
      !Array.isArray(record.items)
    ) {
      return null;
    }
    const safeRecord: CacheRecord = {
      version: 1,
      savedAt: record.savedAt,
      items: sanitizeAnnouncements(record.items),
    };
    memoryCache.set(userId, safeRecord);
    return safeRecord.items;
  } catch {
    return null;
  }
}

export function preloadAnnouncements(userId: string): Promise<Announcement[]> {
  if (!userId || userId.length > 160) return Promise.resolve([]);
  const pending = inFlight.get(userId);
  if (pending) return pending;

  const request = api.get<unknown>("/announcements").then(async (result) => {
    if (!Array.isArray(result)) {
      throw new Error("La liste des annonces reçue est invalide.");
    }

    const record: CacheRecord = {
      version: 1,
      savedAt: Date.now(),
      items: sanitizeAnnouncements(result),
    };
    memoryCache.set(userId, record);
    try {
      const serialized = JSON.stringify(record);
      if (serialized.length <= MAX_CACHE_CHARS) {
        await storage.setItem(cacheKey(userId), serialized);
      }
    } catch {
      // A cache quota or storage error must not hide announcements from this session.
    }
    return record.items;
  }).finally(() => {
    inFlight.delete(userId);
  });

  inFlight.set(userId, request);
  return request;
}

export const announcementCacheTtlMs = CACHE_TTL_MS;
