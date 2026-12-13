type GalleryPlugin = {
  saveToGallery?: (options: { name: string; mime: string; base64: string }) => Promise<{ uri?: string; name?: string }>;
};

function nativePlugin(): GalleryPlugin | null {
  if (typeof window === "undefined" || (window as any).Capacitor?.getPlatform?.() !== "android") return null;
  return (window as any).__SPV_MEDIA_STORAGE__ || null;
}

export function isNativeGalleryAvailable(): boolean {
  return typeof nativePlugin()?.saveToGallery === "function";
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
