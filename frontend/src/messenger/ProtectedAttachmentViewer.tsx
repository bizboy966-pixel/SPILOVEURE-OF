import React, { useCallback, useEffect, useRef } from "react";
import { Image, Modal, Platform, StatusBar, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { protectedFileUrl } from "./api";
import { getMemoryCachedMediaUrl, isCachedMediaUrl } from "./mediaCache";
import { useBackLayer } from "./useBackNavigation";
import type { Attachment } from "./types";
import type { CacheScope } from "./dataStorage";

export type AttachmentPreview = {
  url: string; mime: string; name: string; fileId?: string;
  releaseUrl?: boolean;
  sticker?: { conversationId: string; messageId: string };
};

export async function openProtectedAttachment(
  file: Attachment,
  onPreview: (preview: AttachmentPreview) => void,
  loadedUrl?: string,
  scope: CacheScope = "other",
  userId?: string,
) {
  const isDisplayMedia = file.mime.startsWith("image/") || file.mime.startsWith("audio/") || file.mime.startsWith("video/");
  const instantUrl = isDisplayMedia
    ? (loadedUrl || (!file.view_once ? getMemoryCachedMediaUrl(file.id, userId) || undefined : undefined))
    : (!file.view_once ? getMemoryCachedMediaUrl(file.id, userId) || undefined : undefined);
  const url = instantUrl || await protectedFileUrl(file.id, {
    download: !isDisplayMedia,
    cache: !file.view_once,
    scope,
    mime: file.mime,
    name: file.name,
    viewOnce: Boolean(file.view_once),
    userId,
  });
  if (isDisplayMedia) {
    onPreview({
      url,
      mime: file.mime,
      name: file.name,
      releaseUrl: url.startsWith("blob:") && !isCachedMediaUrl(url),
    });
    return;
  }
  if (typeof document === "undefined") return;
  const anchor = document.createElement("a");
  anchor.href = url; anchor.download = file.name; anchor.target = "_blank"; anchor.click();
  if (!isCachedMediaUrl(url) && url.startsWith("blob:")) {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

export function ProtectedAttachmentViewer({
  preview, onClose,
}: {
  preview: AttachmentPreview | null;
  onClose: () => void;
}) {
  const mediaContainer = useRef<View | null>(null);
  const close = useCallback(() => {
    if (preview?.releaseUrl && preview.url) URL.revokeObjectURL(preview.url);
    onClose();
  }, [onClose, preview]);

  useBackLayer(!!preview, close);

  useEffect(() => {
    if (!preview || Platform.OS !== "web" || typeof document === "undefined" || preview.mime.startsWith("image/")) return;
    const container = mediaContainer.current as unknown as HTMLElement | null;
    if (!container) return;
    const isVideo = preview.mime.startsWith("video/");
    const media = document.createElement(isVideo ? "video" : "audio");
    media.controls = true;
    media.preload = "metadata";
    media.src = preview.url;
    if (media instanceof HTMLVideoElement) {
      media.playsInline = true;
      media.autoplay = true;
      media.style.width = "100%";
      media.style.height = "100%";
      media.style.maxHeight = "100vh";
      media.style.objectFit = "contain";
      media.style.backgroundColor = "#000";
    } else {
      media.style.width = "100%";
      media.style.maxWidth = "440px";
    }
    container.replaceChildren(media);
    return () => {
      if (media instanceof HTMLMediaElement) media.pause();
      media.removeAttribute("src");
      media.load();
      container.replaceChildren();
    };
  }, [preview]);

  const isImage = Boolean(preview?.mime.startsWith("image/"));
  const isVideo = Boolean(preview?.mime.startsWith("video/"));

  return (
    <Modal visible={!!preview} animationType="fade" onRequestClose={close} statusBarTranslucent>
      <View style={styles.screen} testID="messenger-media-fullscreen-viewer">
        <StatusBar hidden />
        <View style={styles.topBar}>
          <TouchableOpacity
            style={styles.backButton}
            onPress={close}
            accessibilityRole="button"
            accessibilityLabel="Retour à la discussion"
            testID="messenger-media-viewer-back"
          >
            <Ionicons name="arrow-back" size={23} color="#fff" />
          </TouchableOpacity>
          <Text style={styles.title} numberOfLines={1}>{preview?.name || "Média"}</Text>
          <View style={styles.topSpacer} />
        </View>
        {isImage && preview?.url ? (
          <Image source={{ uri: preview.url }} resizeMode="contain" style={styles.fullMedia} />
        ) : null}
        {isVideo && preview ? (
          <View ref={mediaContainer} style={styles.fullVideoHost} />
        ) : null}
        {preview && !isImage && !isVideo ? (
          <View style={styles.audioStage}>
            <Ionicons name="musical-notes-outline" size={44} color="#fff" />
            <Text style={styles.audioTitle} numberOfLines={2}>{preview.name}</Text>
            <View ref={mediaContainer} style={styles.audioHost} />
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, width: "100%", height: "100%", backgroundColor: "#000", alignItems: "center", justifyContent: "center" },
  topBar: {
    position: "absolute",
    zIndex: 4,
    top: Platform.OS === "ios" ? 44 : 12,
    left: 12,
    right: 12,
    height: 46,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  backButton: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,.55)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,.18)",
  },
  title: { flex: 1, color: "#fff", fontSize: 14, fontWeight: "700", textAlign: "center" },
  topSpacer: { width: 42 },
  fullMedia: { width: "100%", height: "100%" },
  fullVideoHost: { width: "100%", height: "100%", alignItems: "center", justifyContent: "center" },
  audioStage: { width: "100%", paddingHorizontal: 24, alignItems: "center", justifyContent: "center", gap: 16 },
  audioTitle: { color: "#fff", fontSize: 15, fontWeight: "700", textAlign: "center" },
  audioHost: { width: "100%", alignItems: "center", justifyContent: "center", minHeight: 48 },
});
