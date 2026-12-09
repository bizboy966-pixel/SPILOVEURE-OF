import React, { useRef, useState } from "react";
import { ActivityIndicator, Image, Platform, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { theme } from "../../src/theme";
import { api, resolveMediaUrl } from "../../src/api";
import { useI18n } from "@/src/i18n";
import { FeatureGuard } from "@/src/components/FeatureGuard";

const CATEGORIES = ["Électronique", "Vêtements", "Maison", "Beauté", "Sport", "Automobile", "Immobilier", "Alimentation", "Livres", "Services", "Autre"];

const MAX_IMAGES = 10;
const MAX_VIDEOS = 5;
const MAX_MARKETPLACE_VIDEO_BYTES = 2 * 1024 * 1024 * 1024;

function MarketplaceCreateInner() {
  const { t } = useI18n();
  const router = useRouter();
  const [images, setImages] = useState<string[]>([]);
  const [videos, setVideos] = useState<string[]>([]);
  const [audio, setAudio] = useState<string>("");
  const [name, setName] = useState("");
  const [category, setCategory] = useState<string>(CATEGORIES[0]);
  const [price, setPrice] = useState("");
  const [promoPrice, setPromoPrice] = useState("");
  const [city, setCity] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [description, setDescription] = useState("");
  const [commentsEnabled, setCommentsEnabled] = useState(true);
  const [uploading, setUploading] = useState<"img" | "vid" | "aud" | null>(null);
  const [videoProgress, setVideoProgress] = useState<number | null>(null);
  const [retryVideoFiles, setRetryVideoFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const imgInput = useRef<HTMLInputElement | null>(null);
  const vidInput = useRef<HTMLInputElement | null>(null);
  const audInput = useRef<HTMLInputElement | null>(null);

  const uploadImages = async (files: File[]) => {
    setUploading("img");
    try {
      const results: string[] = [];
      for (const f of files) {
        const r = await api.upload<{ url: string }>("/user/uploads", f);
        results.push(r.url);
      }
      setImages((p) => [...p, ...results].slice(0, MAX_IMAGES));
    } catch (e: any) {
      window.alert(`❌ ${e?.detail || t("marketplace.upload_failed")}`);
    } finally {
      setUploading(null);
    }
  };

  const fingerprintVideo = async (file: File) => {
    const cryptoApi = globalThis.crypto;
    if (!cryptoApi?.subtle) return "";
    const sampleBytes = 32 * 1024;
    const first = new Uint8Array(await file.slice(0, sampleBytes).arrayBuffer());
    const last = file.size > sampleBytes
      ? new Uint8Array(await file.slice(Math.max(sampleBytes, file.size - sampleBytes)).arrayBuffer())
      : new Uint8Array();
    const sample = new Uint8Array(first.length + last.length);
    sample.set(first);
    sample.set(last, first.length);
    const digest = await cryptoApi.subtle.digest("SHA-256", sample);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  };

  const uploadVideos = async (files: File[]) => {
    const remainingSlots = Math.max(0, MAX_VIDEOS - videos.length);
    const selected = files.slice(0, remainingSlots);
    if (!selected.length) return;
    if (selected.length < files.length) window.alert(t("marketplace.video_limit_reached"));

    let retryFrom = [...selected];
    setRetryVideoFiles([]);
    setUploading("vid");
    setVideoProgress(0);
    try {
      for (let fileIndex = 0; fileIndex < selected.length; fileIndex++) {
        const file = selected[fileIndex];
        retryFrom = selected.slice(fileIndex);
        setRetryVideoFiles(retryFrom);
        setVideoProgress(0);
        if (!file.size) throw { detail: t("marketplace.video_empty") };
        if (file.size > MAX_MARKETPLACE_VIDEO_BYTES) {
          throw { detail: t("marketplace.video_too_large") };
        }

        const session = await api.post<{
          id: string;
          chunk_size: number;
          chunk_count: number;
          uploaded_chunks: number[];
          completed: boolean;
          result?: { url?: string };
        }>("/marketplace/uploads/sessions", {
          filename: file.name,
          size: file.size,
          last_modified: file.lastModified || 0,
          fingerprint: await fingerprintVideo(file),
          mime_type: file.type || "",
        });

        let uploadedBytes = 0;
        const uploadedChunks = new Set(session.uploaded_chunks || []);
        for (const index of uploadedChunks) {
          uploadedBytes += Math.min(session.chunk_size, file.size - index * session.chunk_size);
        }
        setVideoProgress(Math.floor((uploadedBytes / file.size) * 100));

        let completedResult = session.completed ? session.result : undefined;
        if (!session.completed) {
          for (let index = 0; index < session.chunk_count; index++) {
            if (uploadedChunks.has(index)) continue;
            const start = index * session.chunk_size;
            const chunk = file.slice(start, Math.min(start + session.chunk_size, file.size));
            await api.uploadChunk(
              `/marketplace/uploads/sessions/${session.id}/chunks/${index}`,
              chunk,
              (loaded) => {
                const currentBytes = Math.min(chunk.size, Math.max(0, loaded));
                setVideoProgress(Math.min(99, Math.floor(((uploadedBytes + currentBytes) / file.size) * 100)));
              },
            );
            uploadedBytes += chunk.size;
            setVideoProgress(Math.min(99, Math.floor((uploadedBytes / file.size) * 100)));
          }
          completedResult = await api.post<{ url: string }>(
            `/marketplace/uploads/sessions/${session.id}/complete`,
          );
        }
        if (!completedResult?.url) throw { detail: t("marketplace.video_finalize_failed") };
        setVideos((previous) => (
          previous.includes(completedResult!.url!)
            ? previous
            : [...previous, completedResult!.url!].slice(0, MAX_VIDEOS)
        ));
        retryFrom = selected.slice(fileIndex + 1);
        setRetryVideoFiles(retryFrom);
        setVideoProgress(100);
      }
    } catch (error: any) {
      setRetryVideoFiles(retryFrom);
      window.alert(`❌ ${error?.detail || t("marketplace.video_network_error")}`);
    } finally {
      setUploading(null);
    }
  };

  const uploadAudio = async (file: File) => {
    setUploading("aud");
    try {
      const r = await api.upload<{ url: string }>("/user/uploads", file);
      setAudio(r.url);
    } catch (e: any) {
      window.alert(`❌ ${e?.detail || t("marketplace.upload_failed")}`);
    } finally {
      setUploading(null);
    }
  };

  const moveImage = (from: number, to: number) => {
    if (to < 0 || to >= images.length) return;
    setImages((v) => {
      const c = [...v];
      const [x] = c.splice(from, 1);
      c.splice(to, 0, x);
      return c;
    });
  };

  const submit = async () => {
    if (!images.length || !name || !city || !whatsapp || !price) { window.alert(t("marketplace.required")); return; }
    setSaving(true);
    try {
      await api.post("/marketplace", {
        images, videos, audio: audio || null,
        name, category,
        price: parseFloat(price) || 0,
        promo_price: promoPrice ? parseFloat(promoPrice) : null,
        city, whatsapp, description,
        comments_enabled: commentsEnabled,
      });
      window.alert(t("marketplace.submitted"));
      router.replace("/(app)/marketplace" as any);
    } catch (e: any) { window.alert(`❌ ${e?.detail || t("marketplace.failed")}`); }
    finally { setSaving(false); }
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn} testID="mkc-back"><Ionicons name="arrow-back" size={22} color="#fff" /></TouchableOpacity>
        <Text style={styles.title}>{t("marketplace.create_title")}</Text>
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 10 }}>
        {/* ─── PHOTOS ────────────────────────────────────────── */}
        <Text style={styles.section}>{t("marketplace.photos", { count: images.length, max: MAX_IMAGES })}</Text>
        <Text style={styles.hint}>{t("marketplace.photos_hint")}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {images.map((url, i) => (
            <View key={i} style={styles.imgBox} testID={`mkc-img-${i}`}>
              <Image source={{ uri: resolveMediaUrl(url) }} style={{ width: 90, height: 90, borderRadius: 10 }} />
              {i === 0 && <View style={styles.thumbBadge}><Text style={styles.thumbBadgeT}>{t("marketplace.thumbnail")}</Text></View>}
              <TouchableOpacity style={styles.imgRm} onPress={() => setImages((v) => v.filter((_, x) => x !== i))} testID={`mkc-remove-img-${i}`}>
                <Ionicons name="close" size={12} color="#fff" />
              </TouchableOpacity>
              <View style={styles.moveRow}>
                <TouchableOpacity style={styles.moveBtn} onPress={() => moveImage(i, i - 1)} disabled={i === 0} testID={`mkc-move-up-${i}`}>
                  <Ionicons name="chevron-back" size={14} color={i === 0 ? "#94A3B8" : "#fff"} />
                </TouchableOpacity>
                <TouchableOpacity style={styles.moveBtn} onPress={() => moveImage(i, i + 1)} disabled={i === images.length - 1} testID={`mkc-move-down-${i}`}>
                  <Ionicons name="chevron-forward" size={14} color={i === images.length - 1 ? "#94A3B8" : "#fff"} />
                </TouchableOpacity>
              </View>
            </View>
          ))}
        </View>
        <TouchableOpacity style={styles.uploadBtn} disabled={!!uploading || images.length >= MAX_IMAGES} onPress={() => imgInput.current?.click()} testID="mkc-add-img">
          <Ionicons name="camera" size={18} color="#fff" />
          <Text style={styles.uploadT}>{uploading === "img" ? t("ads.uploading") : images.length ? t("marketplace.add_more_photos") : t("marketplace.add_photos")}</Text>
        </TouchableOpacity>

        {/* ─── VIDÉOS ─────────────────────────────────────────── */}
        <Text style={styles.section}>{t("marketplace.videos", { count: videos.length, max: MAX_VIDEOS })}</Text>
        <Text style={styles.hint}>{t("marketplace.videos_hint")}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {videos.map((url, i) => (
            <View key={i} style={styles.videoBox} testID={`mkc-vid-${i}`}>
              {Platform.OS === "web" ? (
                // @ts-ignore raw video element for RN web preview
                <video src={resolveMediaUrl(url)} controls style={{ width: 140, height: 90, borderRadius: 10, background: "#000" }} />
              ) : (
                <View style={{ width: 140, height: 90, backgroundColor: "#000", alignItems: "center", justifyContent: "center", borderRadius: 10 }}>
                  <Ionicons name="videocam" size={24} color="#fff" />
                </View>
              )}
              <TouchableOpacity style={styles.imgRm} onPress={() => setVideos((v) => v.filter((_, x) => x !== i))} testID={`mkc-remove-vid-${i}`}>
                <Ionicons name="close" size={12} color="#fff" />
              </TouchableOpacity>
            </View>
          ))}
        </View>
        <TouchableOpacity style={[styles.uploadBtn, { backgroundColor: "#7B61FF" }]} disabled={!!uploading || videos.length >= MAX_VIDEOS} onPress={() => vidInput.current?.click()} testID="mkc-add-vid">
          <Ionicons name="videocam" size={18} color="#fff" />
          <Text style={styles.uploadT}>{uploading === "vid" ? t("ads.uploading") : videos.length ? t("marketplace.add_more_videos") : t("marketplace.add_videos")}</Text>
        </TouchableOpacity>
        {(uploading === "vid" || retryVideoFiles.length > 0) && (
          <View style={styles.videoProgress} testID="mkc-video-progress">
            <Text style={styles.videoProgressText}>
              {uploading === "vid"
                ? t("marketplace.video_upload_progress", { percent: videoProgress ?? 0 })
                : t("marketplace.video_upload_interrupted")}
            </Text>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${videoProgress ?? 0}%` }]} />
            </View>
            {uploading !== "vid" && retryVideoFiles.length > 0 && (
              <TouchableOpacity
                style={styles.retryUpload}
                onPress={() => uploadVideos(retryVideoFiles)}
                testID="mkc-resume-video"
              >
                <Ionicons name="refresh" size={16} color="#fff" />
                <Text style={styles.uploadT}>{t("marketplace.resume_video_upload")}</Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* ─── MUSIQUE ────────────────────────────────────────── */}
        <Text style={styles.section}>{t("marketplace.music")}</Text>
        <Text style={styles.hint}>{t("marketplace.music_hint")}</Text>
        {audio ? (
          <View style={styles.audioBox} testID="mkc-audio">
            <Ionicons name="musical-notes" size={22} color="#7B61FF" />
            <View style={{ flex: 1 }}>
              {Platform.OS === "web" ? (
                // @ts-ignore raw audio element for RN web preview
                <audio src={resolveMediaUrl(audio)} controls style={{ width: "100%" }} />
              ) : (
                <Text style={{ color: theme.colors.textPrimary, fontWeight: "700" }}>{t("marketplace.imported_music")}</Text>
              )}
            </View>
            <TouchableOpacity onPress={() => setAudio("")} style={styles.audioRm} testID="mkc-remove-audio">
              <Ionicons name="close" size={14} color="#fff" />
            </TouchableOpacity>
          </View>
        ) : (
          <TouchableOpacity style={[styles.uploadBtn, { backgroundColor: "#EC4899" }]} disabled={!!uploading} onPress={() => audInput.current?.click()} testID="mkc-add-audio">
            <Ionicons name="musical-notes" size={18} color="#fff" />
            <Text style={styles.uploadT}>{uploading === "aud" ? t("ads.uploading") : t("marketplace.add_music")}</Text>
          </TouchableOpacity>
        )}

        {/* Hidden file inputs */}
        {/* @ts-ignore RN Web */}
        <input ref={imgInput} type="file" accept="image/*" multiple style={{ display: "none" }}
          onChange={(e: any) => { const fs = Array.from(e.target.files || []) as File[]; if (fs.length) uploadImages(fs); e.target.value = ""; }} />
        {/* @ts-ignore RN Web */}
        <input ref={vidInput} type="file" accept="video/*" multiple style={{ display: "none" }}
          onChange={(e: any) => { const fs = Array.from(e.target.files || []) as File[]; if (fs.length) uploadVideos(fs); e.target.value = ""; }} />
        {/* @ts-ignore RN Web */}
        <input ref={audInput} type="file" accept="audio/*" style={{ display: "none" }}
          onChange={(e: any) => { const f = e.target.files?.[0]; if (f) uploadAudio(f); e.target.value = ""; }} />

        <Text style={styles.section}>{t("marketplace.info")}</Text>
        <TextInput style={styles.input} placeholder={t("marketplace.product_name")} value={name} onChangeText={setName} testID="mkc-name" />
        <Text style={styles.lbl}>{t("marketplace.category")}</Text>
        <View style={styles.chipRow}>
          {CATEGORIES.map((c) => (
            <TouchableOpacity key={c} style={[styles.chip, category === c && styles.chipOn]} onPress={() => setCategory(c)} testID={`mkc-cat-${c}`}>
              <Text style={[styles.chipT, category === c && { color: "#fff" }]}>{c}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <View style={{ flexDirection: "row", gap: 6 }}>
          <View style={{ flex: 1 }}><TextInput style={styles.input} placeholder={t("marketplace.price")} keyboardType="numeric" value={price} onChangeText={setPrice} testID="mkc-price" /></View>
          <View style={{ flex: 1 }}><TextInput style={styles.input} placeholder={t("marketplace.promo_price")} keyboardType="numeric" value={promoPrice} onChangeText={setPromoPrice} testID="mkc-promo" /></View>
        </View>
        <TextInput style={styles.textarea} placeholder={t("marketplace.product_description")} value={description} onChangeText={setDescription} multiline numberOfLines={4} testID="mkc-desc" />
        <TouchableOpacity
          style={styles.commentsSetting}
          onPress={() => setCommentsEnabled(value => !value)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: commentsEnabled }}
          testID="mkc-comments-enabled"
        >
          <Ionicons name={commentsEnabled ? "checkbox" : "square-outline"} size={21} color={commentsEnabled ? theme.colors.primary : theme.colors.textSecondary} />
          <View style={{ flex: 1 }}>
            <Text style={styles.commentsSettingTitle}>Autoriser les commentaires</Text>
            <Text style={styles.commentsSettingHint}>Vous pourrez aussi fermer ou rouvrir les commentaires après publication.</Text>
          </View>
        </TouchableOpacity>

        <Text style={styles.section}>{t("marketplace.location")}</Text>
        <TextInput style={styles.input} placeholder={t("marketplace.city")} value={city} onChangeText={setCity} testID="mkc-city" />

        <Text style={styles.section}>{t("marketplace.contact")}</Text>
        <TextInput style={styles.input} placeholder="Ex : +22890123456 *" keyboardType="phone-pad" value={whatsapp} onChangeText={setWhatsapp} testID="mkc-whatsapp" />

        <TouchableOpacity style={styles.publish} onPress={submit} disabled={saving} testID="mkc-publish">
          {saving ? <ActivityIndicator color="#fff" /> : <><Ionicons name="rocket" size={16} color="#fff" /><Text style={styles.publishT}>{t("marketplace.publish")}</Text></>}
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 12, padding: 16, backgroundColor: theme.colors.primary },
  backBtn: { width: 36, height: 36, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.2)", alignItems: "center", justifyContent: "center" },
  title: { color: "#fff", fontWeight: "900", fontSize: 16 },
  section: { fontSize: 14, fontWeight: "900", color: theme.colors.textPrimary, marginTop: 10 },
  hint: { fontSize: 11, color: theme.colors.textSecondary },
  lbl: { fontSize: 11, fontWeight: "700", color: theme.colors.textPrimary },
  input: { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 10, padding: 10, backgroundColor: theme.colors.surface, fontSize: 13 },
  textarea: { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 10, padding: 10, backgroundColor: theme.colors.surface, minHeight: 80, textAlignVertical: "top" },
  commentsSetting: { flexDirection: "row", alignItems: "flex-start", gap: 9, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface },
  commentsSettingTitle: { color: theme.colors.textPrimary, fontSize: 13, fontWeight: "800" },
  commentsSettingHint: { color: theme.colors.textSecondary, fontSize: 11, lineHeight: 16, marginTop: 3 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
  chip: { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: theme.colors.surface },
  chipOn: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  chipT: { fontSize: 11, fontWeight: "700", color: theme.colors.textPrimary },
  imgBox: { position: "relative" },
  imgRm: { position: "absolute", top: -4, right: -4, backgroundColor: theme.colors.danger, borderRadius: 12, width: 20, height: 20, alignItems: "center", justifyContent: "center" },
  thumbBadge: { position: "absolute", bottom: 4, left: 4, backgroundColor: "rgba(11,45,111,0.85)", paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 },
  thumbBadgeT: { color: "#fff", fontSize: 9, fontWeight: "800" },
  moveRow: { position: "absolute", bottom: 4, right: 4, flexDirection: "row", gap: 2 },
  moveBtn: { backgroundColor: "rgba(0,0,0,0.55)", width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  videoBox: { position: "relative" },
  audioBox: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "#F5F3FF", borderWidth: 1, borderColor: "#DDD6FE", padding: 10, borderRadius: 12 },
  audioRm: { backgroundColor: theme.colors.danger, borderRadius: 14, width: 24, height: 24, alignItems: "center", justifyContent: "center" },
  uploadBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, backgroundColor: theme.colors.primary, padding: 10, borderRadius: 12 },
  uploadT: { color: "#fff", fontWeight: "800", fontSize: 13 },
  videoProgress: { gap: 7, padding: 10, backgroundColor: theme.colors.surface, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.border },
  videoProgressText: { color: theme.colors.textPrimary, fontSize: 12, fontWeight: "700" },
  progressTrack: { height: 8, overflow: "hidden", borderRadius: 8, backgroundColor: theme.colors.border },
  progressFill: { height: "100%", borderRadius: 8, backgroundColor: "#7B61FF" },
  retryUpload: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, backgroundColor: "#7B61FF", padding: 9, borderRadius: 10 },
  publish: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, backgroundColor: theme.colors.success, padding: 14, borderRadius: 12, marginTop: 16 },
  publishT: { color: "#fff", fontWeight: "900" },
});


export default function MarketplaceCreate() {
  const { t } = useI18n();
  return (
    <FeatureGuard featureKey="marketplace_publish" title={t("marketplace.disabled_publish")}>
      <MarketplaceCreateInner />
    </FeatureGuard>
  );
}
