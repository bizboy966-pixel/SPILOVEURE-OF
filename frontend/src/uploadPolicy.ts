export const UPLOAD_LIMITS = {
  direct: 100 * 1024 * 1024,
  marketplaceVideo: 2 * 1024 * 1024 * 1024,
} as const;

export const UPLOAD_EXTENSIONS = {
  admin: {
    image: [".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg"],
    video: [".mp4", ".mov", ".webm", ".m4v"],
    pdf: [".pdf"],
    audio: [".mp3", ".wav", ".m4a", ".ogg", ".aac"],
    apk: [".apk"],
  },
  user: {
    image: [".jpg", ".jpeg", ".png", ".webp", ".gif"],
    video: [".mp4", ".mov", ".webm", ".m4v"],
    audio: [".mp3", ".m4a", ".aac", ".ogg", ".wav"],
  },
} as const;

export function fileExtension(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot < 0 ? "" : filename.slice(dot).toLowerCase();
}

export function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} Go`;
  if (bytes >= 1024 * 1024) return `${Math.ceil(bytes / (1024 * 1024))} Mo`;
  if (bytes >= 1024) return `${Math.ceil(bytes / 1024)} Ko`;
  return `${bytes} octets`;
}

export function fileTypeLabel(file: Pick<File, "name" | "type" | "size">): string {
  const extension = fileExtension(file.name);
  const type = file.type || extension.replace(".", "").toUpperCase() || "Type inconnu";
  return `${type} · ${formatFileSize(file.size)}`;
}

export function validateUploadFile(
  file: Pick<File, "name" | "size">,
  extensions: readonly string[],
  maxBytes?: number,
): string | null {
  if (file.size <= 0) return "Ce fichier est vide. Choisissez un autre fichier.";
  if (!extensions.includes(fileExtension(file.name))) {
    return `Format non accepté. Formats autorisés : ${extensions.join(", ")}.`;
  }
  if (maxBytes && file.size > maxBytes) {
    return `Fichier trop volumineux (maximum ${formatFileSize(maxBytes)}). Choisissez un fichier plus petit.`;
  }
  return null;
}

export function uploadErrorMessage(error: any, fallback: string): string {
  const detail = typeof error?.detail === "string" ? error.detail : "";
  const message = typeof error?.message === "string" ? error.message : "";
  const reason = detail || message || fallback;
  return `${reason} Vous pouvez réessayer avec le fichier conservé ou en choisir un autre.`;
}
