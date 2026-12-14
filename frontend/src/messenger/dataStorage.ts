import { storage } from "@/src/utils/storage";

export type MediaKind = "documents" | "voice" | "photos" | "videos" | "music" | "other";
export type NetworkKind = "mobile" | "wifi" | "roaming" | "unknown";
export type CacheScope = "private" | "groups" | "channels" | "stories" | "other";
export type TransferDirection = "upload" | "download";

export type AutoDownloadRule = {
  enabled: boolean;
  photosMb: number;
  videosMb: number;
  voiceMb: number;
  filesMb: number;
};

export type DataStoragePreferences = {
  autoDownload: Record<"mobile" | "wifi" | "roaming", AutoDownloadRule>;
  saveToGallery: Record<"private" | "groups" | "channels", boolean>;
  streamingMedia: boolean;
  callDataSaver: "off" | "mobile" | "roaming" | "always";
  retentionDays: Record<CacheScope, number | null>;
  maxCacheBytes: number | null;
  storageLocation: "phone" | "sd";
};

export type MediaKindStats = { bytes: number; count: number };
export type TransferTotals = { uploadBytes: number; downloadBytes: number };
export type MediaCacheStats = {
  totalBytes: number;
  fileCount: number;
  byKind: Record<MediaKind, MediaKindStats>;
  byScope: Record<CacheScope, MediaKindStats>;
};
export type DataUsageStats = {
  trackingStartedAt: number | null;
  byKind: Record<MediaKind, TransferTotals>;
  byNetwork: Record<NetworkKind, TransferTotals>;
  byNetworkKind: Record<NetworkKind, Record<MediaKind, TransferTotals>>;
};
export type ServerStorageUsage = {
  file_count: number;
  used_bytes: number;
  daily_upload_limit_bytes: number;
  max_file_bytes: number;
};
export type NetworkStatus = {
  kind: NetworkKind;
  available: boolean;
  online: boolean;
};

const MB = 1024 * 1024;
const SETTINGS_PREFIX = "spv_chat_data_storage_v1:";
const USAGE_PREFIX = "spv_chat_data_usage_v1:";
const SETTINGS_EVENT = "spv-chat-data-storage-changed";

export const DEFAULT_DATA_STORAGE_PREFERENCES: DataStoragePreferences = {
  autoDownload: {
    mobile: { enabled: true, photosMb: 10, videosMb: 10, voiceMb: 5, filesMb: 1 },
    wifi: { enabled: true, photosMb: 15, videosMb: 15, voiceMb: 15, filesMb: 3 },
    roaming: { enabled: true, photosMb: 5, videosMb: 0, voiceMb: 0, filesMb: 0 },
  },
  saveToGallery: { private: false, groups: false, channels: false },
  streamingMedia: true,
  callDataSaver: "roaming",
  retentionDays: { private: null, groups: 30, channels: 7, stories: 2, other: 30 },
  maxCacheBytes: null,
  storageLocation: "phone",
};

const MEDIA_KINDS: MediaKind[] = ["documents", "voice", "photos", "videos", "music", "other"];
const NETWORK_KINDS: NetworkKind[] = ["mobile", "wifi", "roaming", "unknown"];
const CACHE_SCOPES: CacheScope[] = ["private", "groups", "channels", "stories", "other"];

let activeUserId = "";
let transferQueue: Promise<void> = Promise.resolve();

function accountKey(prefix: string, userId: string): string {
  return `${prefix}${encodeURIComponent(userId)}`;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

function blankKindStats(): Record<MediaKind, MediaKindStats> {
  return Object.fromEntries(MEDIA_KINDS.map(kind => [kind, { bytes: 0, count: 0 }])) as Record<MediaKind, MediaKindStats>;
}

function blankScopeStats(): Record<CacheScope, MediaKindStats> {
  return Object.fromEntries(CACHE_SCOPES.map(scope => [scope, { bytes: 0, count: 0 }])) as Record<CacheScope, MediaKindStats>;
}

function blankTotals(): Record<MediaKind, TransferTotals> {
  return Object.fromEntries(MEDIA_KINDS.map(kind => [kind, { uploadBytes: 0, downloadBytes: 0 }])) as Record<MediaKind, TransferTotals>;
}

function blankNetworkTotals(): Record<NetworkKind, TransferTotals> {
  return Object.fromEntries(NETWORK_KINDS.map(kind => [kind, { uploadBytes: 0, downloadBytes: 0 }])) as Record<NetworkKind, TransferTotals>;
}

function blankNetworkKindTotals(): Record<NetworkKind, Record<MediaKind, TransferTotals>> {
  return Object.fromEntries(NETWORK_KINDS.map(network => [network, blankTotals()])) as Record<NetworkKind, Record<MediaKind, TransferTotals>>;
}

export function emptyMediaCacheStats(): MediaCacheStats {
  return { totalBytes: 0, fileCount: 0, byKind: blankKindStats(), byScope: blankScopeStats() };
}

export function emptyDataUsageStats(): DataUsageStats {
  return {
    trackingStartedAt: null,
    byKind: blankTotals(),
    byNetwork: blankNetworkTotals(),
    byNetworkKind: blankNetworkKindTotals(),
  };
}

export function normalizeDataStoragePreferences(value: unknown): DataStoragePreferences {
  const raw = value && typeof value === "object" ? value as Partial<DataStoragePreferences> : {};
  const base = DEFAULT_DATA_STORAGE_PREFERENCES;
  const mergedRules = (network: "mobile" | "wifi" | "roaming") => ({
    ...base.autoDownload[network],
    ...(raw.autoDownload?.[network] || {}),
  });
  return {
    ...base,
    ...raw,
    autoDownload: {
      mobile: mergedRules("mobile"),
      wifi: mergedRules("wifi"),
      roaming: mergedRules("roaming"),
    },
    saveToGallery: { ...base.saveToGallery, ...(raw.saveToGallery || {}) },
    retentionDays: { ...base.retentionDays, ...(raw.retentionDays || {}) },
    storageLocation: raw.storageLocation === "sd" ? "sd" : "phone",
  };
}

export function setActiveDataStorageUserId(userId: string): void {
  activeUserId = userId || "";
}

export function getActiveDataStorageUserId(): string {
  return activeUserId;
}

export async function loadDataStoragePreferences(userId: string): Promise<DataStoragePreferences> {
  if (!userId) return { ...DEFAULT_DATA_STORAGE_PREFERENCES };
  const raw = await storage.getItem<string>(accountKey(SETTINGS_PREFIX, userId), "");
  return normalizeDataStoragePreferences(parseJson(raw, DEFAULT_DATA_STORAGE_PREFERENCES));
}

export async function saveDataStoragePreferences(
  userId: string,
  value: DataStoragePreferences,
): Promise<DataStoragePreferences> {
  const normalized = normalizeDataStoragePreferences(value);
  if (userId) {
    await storage.setItem(accountKey(SETTINGS_PREFIX, userId), JSON.stringify(normalized));
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: { userId, preferences: normalized } }));
  }
  return normalized;
}

export function subscribeDataStoragePreferences(
  userId: string,
  callback: (preferences: DataStoragePreferences) => void,
): () => void {
  if (typeof window === "undefined") return () => undefined;
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<{ userId?: string; preferences?: DataStoragePreferences }>).detail;
    if (detail?.userId === userId && detail.preferences) callback(normalizeDataStoragePreferences(detail.preferences));
  };
  window.addEventListener(SETTINGS_EVENT, handler);
  return () => window.removeEventListener(SETTINGS_EVENT, handler);
}

export function mediaKindFromMime(mime = "", name = ""): MediaKind {
  const type = mime.toLowerCase().split(";")[0].trim();
  const filename = name.toLowerCase();
  if (type.startsWith("image/")) return "photos";
  if (type.startsWith("video/")) return "videos";
  if (type === "audio/ogg" || type === "audio/opus" || /voice|vocal/.test(filename)) return "voice";
  if (type.startsWith("audio/")) return "music";
  if (type.includes("pdf") || type.includes("text") || type.includes("document")
    || type.includes("spreadsheet") || type.includes("presentation") || type.includes("zip")) return "documents";
  return type ? "other" : "documents";
}

function normalizeNetworkType(value: unknown, roaming = false): NetworkKind {
  if (roaming) return "roaming";
  const type = String(value || "").toLowerCase();
  if (type === "wifi" || type === "wi-fi") return "wifi";
  if (type === "cellular" || type === "mobile" || type === "2g" || type === "3g" || type === "4g" || type === "5g") return "mobile";
  return "unknown";
}

type NativeMediaStorageBridge = {
  getNetworkStatus?: () => Promise<{ type?: string; isRoaming?: boolean; connected?: boolean }>;
};

export async function getNetworkStatus(): Promise<NetworkStatus> {
  const browserNavigator = typeof navigator === "undefined" ? null : navigator as Navigator & {
    connection?: { type?: string; effectiveType?: string; isRoaming?: boolean; addEventListener?: (name: string, cb: () => void) => void };
    mozConnection?: { type?: string; effectiveType?: string; isRoaming?: boolean };
    webkitConnection?: { type?: string; effectiveType?: string; isRoaming?: boolean };
  };
  const native = typeof window !== "undefined"
    ? (window as Window & { __SPV_MEDIA_STORAGE__?: NativeMediaStorageBridge }).__SPV_MEDIA_STORAGE__
    : undefined;
  if (native?.getNetworkStatus) {
    try {
      const status = await native.getNetworkStatus();
      const kind = normalizeNetworkType(status.type, status.isRoaming === true);
      return { kind, available: kind !== "unknown", online: status.connected !== false };
    } catch {
      // Fall through to the browser network-information API.
    }
  }
  if (!browserNavigator) return { kind: "unknown", available: false, online: true };
  const connection = browserNavigator.connection || browserNavigator.mozConnection || browserNavigator.webkitConnection;
  const kind = normalizeNetworkType(connection?.type, connection?.isRoaming === true);
  return {
    kind,
    available: kind !== "unknown",
    online: browserNavigator.onLine !== false,
  };
}

export function shouldAutoDownload(
  preferences: DataStoragePreferences,
  network: NetworkKind,
  mime: string,
  sizeBytes: number,
  online = true,
): boolean {
  if (!online || network === "unknown" || sizeBytes <= 0) return false;
  const rule = preferences.autoDownload[network];
  if (!rule?.enabled) return false;
  const kind = mediaKindFromMime(mime);
  const limitMb = kind === "photos" ? rule.photosMb
    : kind === "videos" ? rule.videosMb
      : kind === "voice" || kind === "music" ? rule.voiceMb
        : rule.filesMb;
  return limitMb > 0 && (sizeBytes <= 0 || sizeBytes <= limitMb * MB);
}

export function galleryScopeEnabled(
  preferences: DataStoragePreferences,
  scope: CacheScope,
  mime: string,
): boolean {
  if (!mime.startsWith("image/") && !mime.startsWith("video/")) return false;
  return scope === "private" || scope === "groups" || scope === "channels"
    ? preferences.saveToGallery[scope]
    : false;
}

export async function loadDataUsageStats(userId: string): Promise<DataUsageStats> {
  if (!userId) return emptyDataUsageStats();
  const raw = await storage.getItem<string>(accountKey(USAGE_PREFIX, userId), "");
  const parsed = parseJson<Partial<DataUsageStats>>(raw, {});
  const defaults = emptyDataUsageStats();
  const byNetworkKind = Object.fromEntries(NETWORK_KINDS.map(network => [
    network,
    { ...defaults.byNetworkKind[network], ...(parsed.byNetworkKind?.[network] || {}) },
  ])) as Record<NetworkKind, Record<MediaKind, TransferTotals>>;
  return {
    trackingStartedAt: parsed.trackingStartedAt ?? null,
    byKind: { ...defaults.byKind, ...(parsed.byKind || {}) },
    byNetwork: { ...defaults.byNetwork, ...(parsed.byNetwork || {}) },
    byNetworkKind,
  };
}

export async function recordDataTransfer(
  bytes: number,
  mime: string,
  direction: TransferDirection,
  explicitUserId = activeUserId,
  name = "",
): Promise<void> {
  const userId = explicitUserId;
  if (!userId || !Number.isFinite(bytes) || bytes <= 0) return;
  const amount = Math.floor(bytes);
  const kind = mediaKindFromMime(mime, name);
  const network = (await getNetworkStatus()).kind;
  transferQueue = transferQueue.then(async () => {
    const key = accountKey(USAGE_PREFIX, userId);
    const raw = await storage.getItem<string>(key, "");
    const current = await loadDataUsageStats(userId);
    const parsed = parseJson<Partial<DataUsageStats>>(raw, current);
    const byKind = { ...current.byKind, ...(parsed.byKind || {}) };
    const byNetwork = { ...current.byNetwork, ...(parsed.byNetwork || {}) };
    const byNetworkKind = {
      ...current.byNetworkKind,
      ...(parsed.byNetworkKind || {}),
    };
    const kindTotals = byKind[kind] || { uploadBytes: 0, downloadBytes: 0 };
    const networkTotals = byNetwork[network] || { uploadBytes: 0, downloadBytes: 0 };
    const networkKindTotals = {
      ...blankTotals(),
      ...(byNetworkKind[network] || {}),
    };
    const currentNetworkKind = networkKindTotals[kind] || { uploadBytes: 0, downloadBytes: 0 };
    const field = direction === "upload" ? "uploadBytes" : "downloadBytes";
    byKind[kind] = { ...kindTotals, [field]: kindTotals[field] + amount };
    byNetwork[network] = { ...networkTotals, [field]: networkTotals[field] + amount };
    networkKindTotals[kind] = { ...currentNetworkKind, [field]: currentNetworkKind[field] + amount };
    byNetworkKind[network] = networkKindTotals;
    const next: DataUsageStats = {
      trackingStartedAt: current.trackingStartedAt || Date.now(),
      byKind,
      byNetwork,
      byNetworkKind,
    };
    await storage.setItem(key, JSON.stringify(next));
  }).catch(error => {
    console.warn("Impossible d’enregistrer les statistiques de transfert.", error);
  });
  await transferQueue;
}

export async function resetDataUsageStats(userId: string): Promise<DataUsageStats> {
  const empty = emptyDataUsageStats();
  await transferQueue;
  if (userId) await storage.setItem(accountKey(USAGE_PREFIX, userId), JSON.stringify(empty));
  return empty;
}
