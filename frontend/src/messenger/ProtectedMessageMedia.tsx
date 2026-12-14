import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, Platform, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { protectedFileUrl } from "./api";
import { getMemoryCachedMediaUrl, isCachedMediaUrl } from "./mediaCache";
import type { Attachment } from "./types";
import type { CacheScope } from "./dataStorage";
import { chatVisual } from "./chatVisualTokens";

export default function ProtectedMessageMedia({
  file, own = false, onOpen, onLongPress, compact = false, autoLoad = true, maxWidth = 260, userId, scope = "other",
}: { file: Attachment; own?: boolean; onOpen: (loadedUrl?: string) => void; onLongPress?: (event: any) => void; compact?: boolean; autoLoad?: boolean; maxWidth?: number; userId?: string; scope?: CacheScope }) {
  const isViewOnce = Boolean(file.view_once);
  const receiverViewOnce = Boolean(file.view_once && !own);
  const [url, setUrl] = useState(() => (!isViewOnce ? getMemoryCachedMediaUrl(file.id, userId) || "" : ""));
  const [progress, setProgress] = useState(() => (!isViewOnce && getMemoryCachedMediaUrl(file.id, userId) ? 100 : 0));
  const [viewOnceOpened, setViewOnceOpened] = useState(Boolean(file.view_once_opened));
  const [openingOnce, setOpeningOnce] = useState(false);
  const [aspect, setAspect] = useState(4 / 3);
  const [error, setError] = useState(false);
  const [requested, setRequested] = useState(() => !receiverViewOnce && (autoLoad || Boolean(!isViewOnce && getMemoryCachedMediaUrl(file.id, userId))));
  const videoHost = useRef<View | null>(null);
  const isVideo = file.mime.startsWith("video/");
  const isSticker = file.sticker || file.name.startsWith("sticker-");
  const width = Math.max(1, Math.min(isSticker ? 150 : compact ? 132 : 260, maxWidth, isSticker ? 150 : (compact ? 144 : 380) * aspect));
  const height = isSticker ? width : width / aspect;

  useEffect(() => {
    if (receiverViewOnce) setViewOnceOpened(Boolean(file.view_once_opened));
  }, [file.view_once_opened, receiverViewOnce]);
  useEffect(() => {
    const cached = !isViewOnce ? getMemoryCachedMediaUrl(file.id, userId) : null;
    if (cached) {
      setUrl(cached);
      setProgress(100);
      setRequested(true);
      setError(false);
    }
  }, [file.id, isViewOnce, userId]);
  useEffect(() => { if (autoLoad && !receiverViewOnce) setRequested(true); }, [autoLoad, receiverViewOnce]);
  useEffect(() => {
    if (receiverViewOnce || !requested || url) return;
    let active = true;
    let objectUrl = "";
    protectedFileUrl(file.id, {
      cache: !isViewOnce,
      scope,
      mime: file.mime,
      name: file.name,
      viewOnce: isViewOnce,
      userId,
      onProgress: value => { if (active) setProgress(value); },
    }).then(value => {
      objectUrl = value;
      if (active) {
        setUrl(value);
        setProgress(100);
      } else if (!isCachedMediaUrl(value) && value.startsWith("blob:")) {
        URL.revokeObjectURL(value);
      }
    }).catch(() => { if (active) setError(true); });
    return () => {
      active = false;
      if (objectUrl && !isCachedMediaUrl(objectUrl) && objectUrl.startsWith("blob:")) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [file.id, file.mime, file.name, scope, userId, isViewOnce, receiverViewOnce, requested, url]);

  const openViewOnceMedia = async () => {
    if (openingOnce || viewOnceOpened) return;
    setOpeningOnce(true);
    setError(false);
    try {
      const loaded = await protectedFileUrl(file.id, {
        cache: false, viewOnce: true, scope, mime: file.mime, name: file.name, userId,
      });
      setViewOnceOpened(true);
      onOpen(loaded);
    } catch (loadError: any) {
      if (loadError?.status === 410) setViewOnceOpened(true);
      else setError(true);
    } finally {
      setOpeningOnce(false);
    }
  };

  useEffect(() => {
    const host = videoHost.current as unknown as HTMLElement | null;
    if (!url || !isVideo || Platform.OS !== "web" || !host) return;
    const video = document.createElement("video");
    video.src = url;
    video.controls = true;
    video.preload = "metadata";
    video.playsInline = true;
    video.onloadedmetadata = () => {
      if (video.videoWidth && video.videoHeight) setAspect(video.videoWidth / video.videoHeight);
    };
    video.style.width = "100%";
    video.style.height = "100%";
    video.style.maxHeight = compact ? "144px" : "320px";
    video.style.objectFit = "contain";
    video.style.borderRadius = "12px";
    host.replaceChildren(video);
    return () => {
      video.pause();
      video.removeAttribute("src");
      video.load();
      host.replaceChildren();
    };
  }, [url, isVideo, compact]);

  if (receiverViewOnce && viewOnceOpened) {
    return (
      <View style={styles.viewOnceConsumed} testID={`messenger-media-once-opened-${file.id}`}>
        <Ionicons name="checkmark-circle-outline" size={18} color="#6d9271" />
        <Text style={styles.viewOnceConsumedText}>{isVideo ? "Vidéo déjà vue" : "Photo déjà vue"}</Text>
        <View style={styles.onceCircleMuted}><Text style={styles.onceCircleMutedText}>1</Text></View>
      </View>
    );
  }
  if (receiverViewOnce) {
    return (
      <TouchableOpacity
        onPress={event => { event.stopPropagation?.(); void openViewOnceMedia(); }}
        onLongPress={event => { event.stopPropagation?.(); onLongPress?.(event); }}
        delayLongPress={420}
        disabled={openingOnce}
        style={styles.viewOnceCard}
        accessibilityRole="button"
        accessibilityLabel={isVideo ? "Ouvrir la vidéo en vue unique" : "Ouvrir la photo en vue unique"}
        testID={`messenger-media-once-open-${file.id}`}
      >
        <View style={styles.onceCircle}><Text style={styles.onceCircleText}>1</Text></View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.viewOnceTitle}>{isVideo ? "Vidéo · Vue unique" : "Photo · Vue unique"}</Text>
          <Text style={styles.viewOnceSub}>{openingOnce ? "Ouverture…" : "Ouvrable 1 seule fois"}</Text>
        </View>
        {openingOnce
          ? <ActivityIndicator size="small" color={chatVisual.brand} />
          : <Ionicons name={isVideo ? "videocam-outline" : "image-outline"} size={19} color={chatVisual.brand} />}
      </TouchableOpacity>
    );
  }
  if (error) return <View style={[styles.failed, { width, height, maxWidth: "100%" }]}><Image source={require("../../assets/images/spiloveure-logo-ui.png")} style={styles.failedLogo} /></View>;
  if (!url && !requested) return <TouchableOpacity onPress={() => setRequested(true)} onLongPress={event => { event.stopPropagation?.(); onLongPress?.(event); }} delayLongPress={420} accessibilityRole="button" accessibilityLabel={isSticker ? "Charger le sticker" : `Charger le média ${file.name}`} style={[styles.loading, { width, height, maxWidth: "100%" }]} testID={`${isSticker ? "messenger-sticker" : "messenger-media"}-load-${file.id}`}>
    <Ionicons name={isSticker ? "happy-outline" : "download-outline"} size={25} color={chatVisual.brand} /><Text style={styles.loadText}>{isSticker ? "Charger le sticker" : "Charger le média"}</Text>
  </TouchableOpacity>;
  if (!url) return <View style={[styles.loading, { width, height, maxWidth: "100%" }]} testID={`messenger-media-progress-${file.id}`}>
    <ActivityIndicator color="#1769e8" size="small" />
    <View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${Math.max(8, progress)}%` }]} /></View>
    <Text style={styles.progressLabel}>{progress > 0 ? `${progress}%` : "Téléchargement…"}</Text>
  </View>;
  if (isVideo) return <View style={[styles.videoFrame, { width, height, maxWidth: "100%" }]}>
    <TouchableOpacity activeOpacity={1} onLongPress={event => { event.stopPropagation?.(); onLongPress?.(event); }} delayLongPress={420} accessibilityRole="button" accessibilityLabel={`Options de la vidéo ${file.name}`} testID={`messenger-video-${file.id}`}>
      <View ref={videoHost} style={[styles.video, { width, height, maxWidth: "100%" }]} />
    </TouchableOpacity>
    {isViewOnce && <View style={styles.viewOnceOverlayBadge} pointerEvents="none"><Text style={styles.viewOnceOverlayText}>① Vue unique</Text></View>}
    <TouchableOpacity
      style={styles.videoExpand}
      onPress={event => { event.stopPropagation?.(); onOpen(url); }}
      accessibilityRole="button"
      accessibilityLabel={`Ouvrir la vidéo ${file.name} en grand`}
      testID={`messenger-video-open-${file.id}`}
    >
      <Ionicons name="expand-outline" size={18} color="#fff" />
    </TouchableOpacity>
  </View>;
  return <TouchableOpacity onPress={event => { event.stopPropagation?.(); onOpen(url); }} onLongPress={event => { event.stopPropagation?.(); onLongPress?.(event); }} delayLongPress={420} accessibilityRole="button" accessibilityLabel={isSticker ? "Ouvrir les actions du sticker" : `Ouvrir la photo ${file.name}`} testID={`${isSticker ? "messenger-sticker" : "messenger-image"}-${file.id}`} style={[styles.imageFrame, isSticker && styles.stickerFrame, { width, height, maxWidth: "100%" }]}>
    <Image
      source={{ uri: url }}
      resizeMode={isSticker ? "contain" : "cover"}
      onLoad={(event: any) => {
        const { width: naturalWidth, height: naturalHeight } = event.nativeEvent.source || {};
        if (naturalWidth && naturalHeight) setAspect(naturalWidth / naturalHeight);
      }}
      style={styles.image}
    />
    {isViewOnce && <View style={styles.viewOnceOverlayBadge} pointerEvents="none"><Text style={styles.viewOnceOverlayText}>① Vue unique</Text></View>}
  </TouchableOpacity>;
}

const styles = StyleSheet.create({
  imageFrame: { backgroundColor: "transparent", borderRadius: 13, overflow: "hidden", marginTop: 0, minWidth: 0, flexShrink: 1, borderWidth: 1, borderColor: "rgba(16,32,66,.09)" },
  stickerFrame: { backgroundColor: "transparent", borderRadius: 0, overflow: "visible", marginTop: 2 },
  image: { width: "100%", height: "100%", maxWidth: "100%" },
  videoFrame: { position: "relative" },
  video: { backgroundColor: "#080d15", borderRadius: 10, overflow: "hidden", marginTop: 0, minWidth: 0, flexShrink: 1 },
  videoExpand: { position: "absolute", right: 8, bottom: 8, width: 34, height: 34, borderRadius: 17, backgroundColor: "rgba(0,0,0,.68)", alignItems: "center", justifyContent: "center" },
  loading: { backgroundColor: "#f3f7fb", borderWidth: 1, borderColor: "#e1e8f0", borderRadius: 13, alignItems: "center", justifyContent: "center", marginTop: 5, minWidth: 0, flexShrink: 1, paddingHorizontal: 14, gap: 6 },
  progressTrack: { width: "76%", maxWidth: 130, height: 5, borderRadius: 3, backgroundColor: "#dbe6f5", overflow: "hidden" },
  progressFill: { height: "100%", borderRadius: 3, backgroundColor: "#1769e8" },
  progressLabel: { color: "#1769e8", fontSize: 11, fontWeight: "800" },
  loadText: { color: "#1769e8", fontSize: 12, fontWeight: "700", marginTop: 5 },
  failed: { backgroundColor: "#edf2fa", borderWidth: 1, borderColor: "#e1e8f0", borderRadius: 13, alignItems: "center", justifyContent: "center", marginTop: 5 },
  failedLogo: { width: 45, height: 45, opacity: .65 },
  viewOnceCard: { minWidth: 205, maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 11, paddingVertical: 10, borderRadius: 12, backgroundColor: "#eef5ff", borderWidth: 1, borderColor: "#c7ddff" },
  viewOnceTitle: { color: chatVisual.ink, fontSize: 13, fontWeight: "800" },
  viewOnceSub: { color: chatVisual.brand, fontSize: 11, fontWeight: "700", marginTop: 1 },
  onceCircle: { width: 24, height: 24, borderRadius: 12, backgroundColor: chatVisual.brand, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  onceCircleText: { color: "#fff", fontSize: 12, fontWeight: "900" },
  viewOnceConsumed: { minWidth: 180, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 9, borderRadius: 12, backgroundColor: "#eef2f7" },
  viewOnceConsumedText: { flex: 1, color: "#66865e", fontSize: 12, fontWeight: "700" },
  onceCircleMuted: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: "#8ea095", alignItems: "center", justifyContent: "center" },
  onceCircleMutedText: { color: "#6d9271", fontSize: 10, fontWeight: "900" },
  viewOnceOverlayBadge: { position: "absolute", top: 7, left: 7, backgroundColor: "rgba(13,24,42,.74)", borderRadius: 10, paddingHorizontal: 7, paddingVertical: 3 },
  viewOnceOverlayText: { color: "#fff", fontSize: 10, fontWeight: "800" },
});
