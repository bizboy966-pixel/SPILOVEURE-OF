type GalleryPlugin = {
  saveToGallery?: (options: { name: string; mime: string; base64: string }) => Promise<{ uri?: string; name?: string }>;
  getStorageLocations?: () => Promise<{ phoneAvailable?: boolean; sdAvailable?: boolean }>;
  beginCachedMedia?: (options: { key: string; location: StorageLocation }) => Promise<void>;
  writeCachedMediaChunk?: (options: { key: string; location: StorageLocation; base64: string }) => Promise<void>;
  finishCachedMedia?: (options: { key: string; location: StorageLocation }) => Promise<{ size?: number }>;
  abortCachedMedia?: (options: { key: string; location: StorageLocation }) => Promise<void>;
  getCachedMediaInfo?: (options: { key: string; location: StorageLocation }) => Promise<{ exists?: boolean; size?: number }>;
  readCachedMediaChunk?: (options: { key: string; location: StorageLocation; offset: number; length: number }) => Promise<{ base64?: string; size?: number }>;
  deleteCachedMedia?: (options: { key: string; location: StorageLocation }) => Promise<void>;
};

export type StorageLocation = "phone" | "sd";
export type MediaStorageAvailability = { phone: boolean; sd: boolean; nativeCache: boolean };

const CACHE_CHUNK_SIZE = 512 * 1024;

function nativePlugin(): GalleryPlugin | null {
  if (typeof window === "undefined" || (window as any).Capacitor?.getPlatform?.() !== "android") return null;
  return (window as any).__SPV_MEDIA_STORAGE__ || null;
}

export async function getMediaStorageAvailability(): Promise<MediaStorageAvailability> {
  const plugin = nativePlugin();
  const nativeCache = Boolean(
    plugin?.getStorageLocations
    && plugin.beginCachedMedia
    && plugin.writeCachedMediaChunk
    && plugin.finishCachedMedia
    && plugin.abortCachedMedia
    && plugin.getCachedMediaInfo
    && plugin.readCachedMediaChunk
    && plugin.deleteCachedMedia,
  );
  if (!plugin?.getStorageLocations) return { phone: true, sd: false, nativeCache: false };
  try {
    const result = await plugin.getStorageLocations();
    return { phone: result.phoneAvailable !== false, sd: result.sdAvailable === true && nativeCache, nativeCache };
  } catch {
    return { phone: true, sd: false, nativeCache: false };
  }
}

export function isNativeGalleryAvailable(): boolean {
  return typeof nativePlugin()?.saveToGallery === "function";
}

function toBase64(bytes: Uint8Array): string {
  if (typeof btoa === "undefined") throw new Error("L’encodage du média n’est pas disponible.");
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  if (typeof atob === "undefined") throw new Error("Le décodage du média n’est pas disponible.");
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export async function saveBlobToNativeCache(
  blob: Blob,
  key: string,
  location: StorageLocation,
): Promise<boolean> {
  const plugin = nativePlugin();
  if (
    !plugin?.beginCachedMedia
    || !plugin.writeCachedMediaChunk
    || !plugin.finishCachedMedia
    || !plugin.abortCachedMedia
  ) return false;

  const options = { key, location };
  try {
    await plugin.beginCachedMedia(options);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    for (let offset = 0; offset < bytes.length; offset += CACHE_CHUNK_SIZE) {
      await plugin.writeCachedMediaChunk({
        ...options,
        base64: toBase64(bytes.subarray(offset, Math.min(bytes.length, offset + CACHE_CHUNK_SIZE))),
      });
    }
    await plugin.finishCachedMedia(options);
    return true;
  } catch (error) {
    try { await plugin.abortCachedMedia(options); } catch { /* preserve the original write error */ }
    throw error;
  }
}

export async function readBlobFromNativeCache(
  key: string,
  location: StorageLocation,
  mime: string,
): Promise<Blob | null> {
  const plugin = nativePlugin();
  if (!plugin?.getCachedMediaInfo || !plugin.readCachedMediaChunk) return null;
  const options = { key, location };
  const info = await plugin.getCachedMediaInfo(options);
  const size = Math.max(0, Number(info.size) || 0);
  if (!info.exists || !size) return null;
  const bytes = new Uint8Array(size);
  for (let offset = 0; offset < size; offset += CACHE_CHUNK_SIZE) {
    const result = await plugin.readCachedMediaChunk({
      ...options,
      offset,
      length: Math.min(CACHE_CHUNK_SIZE, size - offset),
    });
    const chunk = fromBase64(result.base64 || "");
    bytes.set(chunk, offset);
  }
  return new Blob([bytes], { type: mime || "application/octet-stream" });
}

export async function deleteBlobFromNativeCache(key: string, location: StorageLocation): Promise<void> {
  const plugin = nativePlugin();
  if (!plugin?.deleteCachedMedia) return;
  await plugin.deleteCachedMedia({ key, location });
}

async function encodeBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  if (typeof btoa === "undefined") throw new Error("L’encodage du média n’est pas disponible.");
  return btoa(binary);
}

export async function saveBlobToGallery(blob: Blob, name: string): Promise<void> {
  const plugin = nativePlugin();
  if (!plugin?.saveToGallery) {
    throw new Error("L’enregistrement automatique dans la galerie n’est disponible que dans l’application Android.");
  }
  if (blob.size > 32 * 1024 * 1024) {
    throw new Error("Ce média dépasse 32 Mo; ouvrez-le puis enregistrez-le manuellement.");
  }
  const mime = blob.type || "application/octet-stream";
  if (!mime.startsWith("image/") && !mime.startsWith("video/")) return;
  await plugin.saveToGallery({ name: name || "spiloveure-media", mime, base64: await encodeBase64(blob) });
}
