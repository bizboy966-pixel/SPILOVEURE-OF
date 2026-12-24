/**
 * Reusable file uploader for the admin content editor.
 *
 * Two modes per field:
 *   1. Large images/videos use resumable chunks written directly to disk.
 *   2. Manually paste an external URL into the existing text input.
 *
 * Works on Expo Web (uses native <input type="file">). On native (mobile),
 * the button is hidden because Expo Router web is the target — admins use
 * a desktop browser in 99% of cases.
 */
import React, { useRef, useState } from "react";
import { Platform, StyleSheet, Text, TouchableOpacity, View, Image, ActivityIndicator } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { theme } from "@/src/theme";
import { api, resolveMediaUrl } from "@/src/api";
import { FileUploadStatus } from "@/src/components/FileUploadStatus";
import { UPLOAD_EXTENSIONS, UPLOAD_LIMITS, uploadErrorMessage, validateUploadFile } from "@/src/uploadPolicy";

type Kind = "image" | "video" | "pdf" | "audio" | "apk";

const ACCEPT: Record<Kind, string> = {
  image: UPLOAD_EXTENSIONS.admin.image.join(","),
  video: UPLOAD_EXTENSIONS.admin.video.join(","),
  audio: UPLOAD_EXTENSIONS.admin.audio.join(","),
  pdf: UPLOAD_EXTENSIONS.admin.pdf.join(","),
  apk: UPLOAD_EXTENSIONS.admin.apk.join(","),
};

const LABEL: Record<Kind, string> = {
  image: "Importer une image",
  video: "Importer une vidéo",
  pdf: "Importer un PDF",
  audio: "Importer un audio",
  apk: "Importer un APK",
};

const ICON: Record<Kind, any> = {
  image: "image",
  video: "videocam",
  pdf: "document-text",
  audio: "musical-notes",
  apk: "logo-android",
};

type UploadSession = {
  id: string;
  chunk_size: number;
  chunk_count: number;
  uploaded_chunks: number[];
  completed: boolean;
};

type UploadResult = {
  url: string;
  asset_id?: string;
  server_video?: boolean;
};

async function uploadFingerprint(file: File): Promise<string> {
  if (!globalThis.crypto?.subtle) return "";
  try {
    const sampleSize = Math.min(file.size, 64 * 1024);
    const first = new Uint8Array(await file.slice(0, sampleSize).arrayBuffer());
    const last = file.size > sampleSize
      ? new Uint8Array(await file.slice(file.size - sampleSize).arrayBuffer())
      : first;
    const sample = new Uint8Array(first.length + last.length);
    sample.set(first);
    sample.set(last, first.length);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", sample);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return "";
  }
}

async function optimizeImage(file: File, setStatus: (value: string) => void): Promise<File> {
  if (
    file.size < 1_500_000 ||
    !file.type.startsWith("image/") ||
    file.type === "image/gif" ||
    file.type === "image/svg+xml" ||
    typeof createImageBitmap === "undefined" ||
    typeof document === "undefined"
  ) return file;

  let bitmap: ImageBitmap | null = null;
  try {
    setStatus("Optimisation de l’image…");
    bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", 0.84),
    );
    if (!blob || blob.type !== "image/webp" || blob.size >= file.size * 0.95) return file;
    const name = file.name.replace(/\.[^.]+$/, "") || "image";
    return new File([blob], `${name}.webp`, {
      type: "image/webp",
      lastModified: file.lastModified,
    });
  } catch {
    return file;
  } finally {
    bitmap?.close();
  }
}

export function MediaUploader({
  kind,
  url,
  onChange,
  assetId = "",
  onAssetIdChange,
  protectedVideo = false,
  testID,
}: {
  kind: Kind;
  url: string;
  onChange: (newUrl: string) => void;
  assetId?: string;
  onAssetIdChange?: (newId: string) => void;
  protectedVideo?: boolean;
  testID?: string;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [status, setStatus] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [canRetry, setCanRetry] = useState(false);

  const handleChoose = () => {
    if (Platform.OS !== "web") return; // web-only for now
    inputRef.current?.click();
  };

  const handleFile = async (file: File | null | undefined) => {
    if (!file) return;
    setSelectedFile(file);
    setErr(null);
    setCanRetry(false);
    const maxBytes = kind === "pdf" || kind === "audio" || kind === "apk"
      ? UPLOAD_LIMITS.direct
      : undefined;
    const validationError = validateUploadFile(file, UPLOAD_EXTENSIONS.admin[kind], maxBytes);
    if (validationError) {
      setStatus("Import refusé");
      setErr(validationError);
      return;
    }
    setBusy(true);
    setProgress(kind === "image" || kind === "video" ? 0 : null);
    setStatus(kind === "image" ? "Préparation de l’image…" : "Préparation du transfert…");
    try {
      if (kind === "image" || kind === "video") {
        const prepared = kind === "image" ? await optimizeImage(file, setStatus) : file;
        const fingerprint = await uploadFingerprint(prepared);
        const session = await api.post<UploadSession>("/admin/uploads/sessions", {
          filename: prepared.name,
          size: prepared.size,
          last_modified: prepared.lastModified,
          fingerprint,
          kind,
          protected_video: kind === "video" && protectedVideo,
        });
        const uploaded = new Set(session.uploaded_chunks || []);
        const bytesPerChunk = session.chunk_size;
        let completedBytes = [...uploaded].reduce((total, index) =>
          total + Math.min(bytesPerChunk, prepared.size - index * bytesPerChunk), 0);
        setProgress(Math.floor((completedBytes / prepared.size) * 100));
        if (!session.completed) {
          for (let index = 0; index < session.chunk_count; index += 1) {
            if (uploaded.has(index)) continue;
            const start = index * bytesPerChunk;
            const chunk = prepared.slice(start, Math.min(prepared.size, start + bytesPerChunk));
            setStatus(`Envoi ${Math.min(99, Math.floor((completedBytes / prepared.size) * 100))} %`);
            let lastError: any;
            for (let attempt = 0; attempt < 3; attempt += 1) {
              try {
                await api.uploadChunk(
                  `/admin/uploads/sessions/${session.id}/chunks/${index}`,
                  chunk,
                  (loaded) => {
                    const percent = Math.min(
                      99,
                      Math.floor(((completedBytes + loaded) / prepared.size) * 100),
                    );
                    setProgress(percent);
                    setStatus(`Envoi ${percent} %`);
                  },
                );
                lastError = null;
                break;
              } catch (error) {
                lastError = error;
                if ((error as any)?.status && (error as any).status < 500) break;
                if (attempt < 2) {
                  await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
                }
              }
            }
            if (lastError) throw lastError;
            completedBytes += chunk.size;
            const confirmedPercent = Math.min(
              99,
              Math.floor((completedBytes / prepared.size) * 100),
            );
            setProgress(confirmedPercent);
            setStatus(`Envoi ${confirmedPercent} %`);
          }
        }
        setStatus("Finalisation sur le serveur…");
        const result = await api.post<UploadResult>(
          `/admin/uploads/sessions/${session.id}/complete`,
        );
        onChange(result.url || "");
        if (protectedVideo) onAssetIdChange?.(result.asset_id || "");
        setProgress(100);
        setStatus("Enregistré sur le serveur");
      } else {
        const result = await api.upload<{ url: string }>(
          "/admin/uploads",
          file,
          "file",
          {},
          (loaded, total) => {
            const percent = total > 0 ? Math.min(99, Math.floor((loaded / total) * 100)) : null;
            setProgress(percent);
            setStatus("Envoi en cours");
          },
        );
        onChange(result.url);
        setProgress(100);
        setStatus("Enregistré sur le serveur");
      }
    } catch (e: any) {
      setCanRetry(true);
      setErr(uploadErrorMessage(e, "Échec de l’import."));
    } finally {
      setBusy(false);
    }
  };

  const isImage = kind === "image";
  const resolved = resolveMediaUrl(url);

  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        <TouchableOpacity
          style={[styles.btn, busy && { opacity: 0.6 }]}
          onPress={handleChoose}
          disabled={busy || Platform.OS !== "web"}
          testID={testID ? `${testID}-pick` : undefined}
        >
          {busy ? (
            <ActivityIndicator color="#fff" size="small" />
          ) : (
            <Ionicons name={ICON[kind] as any} size={14} color="#fff" />
          )}
          <Text style={styles.btnTxt}>{busy ? "Envoi…" : LABEL[kind]}</Text>
        </TouchableOpacity>

        {url || assetId ? (
          <TouchableOpacity
            style={styles.clearBtn}
            onPress={() => {
              onChange("");
              if (assetId) onAssetIdChange?.("");
            }}
            disabled={busy}
            testID={testID ? `${testID}-clear` : undefined}
          >
            <Ionicons name="close-circle" size={14} color={theme.colors.danger} />
            <Text style={styles.clearTxt}>Effacer</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {busy ? (
        <FileUploadStatus file={selectedFile} status={status} progress={progress} testID={testID ? `${testID}-status` : undefined} />
      ) : selectedFile ? (
        <FileUploadStatus
          file={selectedFile}
          status={status}
          progress={progress}
          error={err}
          onRetry={canRetry ? () => void handleFile(selectedFile) : undefined}
          testID={testID ? `${testID}-status` : undefined}
        />
      ) : err ? <Text style={styles.err}>{err}</Text> : status ? <Text style={styles.progressTxt}>{status}</Text> : null}
      <Text style={styles.hint}>
        {kind === "video"
          ? "MP4, MOV, WebM ou M4V. Transfert par blocs reprenable; limite selon le serveur."
          : kind === "image"
            ? "JPG, PNG, WebP, GIF ou SVG. Transfert par blocs reprenable; limite selon le serveur."
            : `${UPLOAD_EXTENSIONS.admin[kind].join(", ")} · maximum ${UPLOAD_LIMITS.direct / (1024 * 1024)} Mo.`}
      </Text>

      {url || assetId ? (
        <View style={styles.preview}>
          {isImage && resolved ? (
            <Image source={{ uri: resolved }} style={styles.thumb} resizeMode="cover" />
          ) : (
            <View style={[styles.thumb, styles.thumbPh]}>
              <Ionicons name={ICON[kind] as any} size={22} color={theme.colors.primary} />
            </View>
          )}
          <View style={{ flex: 1 }}>
            <Text style={styles.fileTxt} numberOfLines={2}>
              {assetId ? "📁 Vidéo protégée sur le serveur"
                : url.startsWith("/api/uploads/") ? "📁 Importé sur le serveur" : "🔗 Lien externe"}
            </Text>
            {url ? <Text style={styles.fileUrl} numberOfLines={1}>{url}</Text> : null}
          </View>
        </View>
      ) : null}

      {/* Hidden native file input (web only) */}
      {Platform.OS === "web" && (
        // @ts-ignore — RN typings don't know about raw html on web
        <input
          ref={inputRef as any}
          type="file"
          accept={ACCEPT[kind]}
          style={{ display: "none" }}
          onChange={(e: any) => {
            const file = e?.target?.files?.[0];
            e.target.value = "";
            void handleFile(file);
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: 4, marginBottom: 8 },
  row: { flexDirection: "row", gap: 6, alignItems: "center", flexWrap: "wrap" },
  btn: {
    flexDirection: "row", alignItems: "center", gap: 6,
    paddingHorizontal: 12, paddingVertical: 8, borderRadius: 22,
    backgroundColor: theme.colors.primary,
  },
  btnTxt: { color: "#fff", fontWeight: "700", fontSize: 12 },
  clearBtn: {
    flexDirection: "row", alignItems: "center", gap: 4,
    paddingHorizontal: 10, paddingVertical: 7, borderRadius: 20,
    backgroundColor: "#FEE2E2",
  },
  clearTxt: { color: theme.colors.danger, fontWeight: "700", fontSize: 11 },
  err: { color: theme.colors.danger, fontSize: 11, marginTop: 4 },
  progressTxt: { color: theme.colors.textSecondary, fontSize: 11, marginTop: 4 },
  hint: { color: theme.colors.textSecondary, fontSize: 10, marginTop: 4 },
  preview: {
    flexDirection: "row", alignItems: "center", gap: 10,
    backgroundColor: theme.colors.surfaceSecondary,
    borderRadius: 12, padding: 8, marginTop: 6,
    borderWidth: 1, borderColor: theme.colors.border,
  },
  thumb: { width: 46, height: 46, borderRadius: 10, backgroundColor: "#fff" },
  thumbPh: { alignItems: "center", justifyContent: "center" },
  fileTxt: { color: theme.colors.textPrimary, fontWeight: "700", fontSize: 12 },
  fileUrl: { color: theme.colors.textSecondary, fontSize: 10, marginTop: 2 },
});
