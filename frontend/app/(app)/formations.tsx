import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Linking,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { Image } from "expo-image";
import { useRouter } from "expo-router";

import { api, resolveMediaUrl } from "@/src/api";
import { theme } from "@/src/theme";
import { EmptySoon } from "@/src/components/EmptySoon";
import { getPublicCatalog, getStoredPublicCatalog, setPublicCatalog } from "@/src/media/publicCatalogCache";
import { useAuth } from "@/src/auth";
import { setScreenProtection } from "@/src/utils/screenProtection";

type Formation = {
  id: string;
  title: string;
  description?: string;
  image_url?: string;
  video_url?: string;
  pdf_url?: string;
  audio_url?: string;
  server_video?: boolean;
  category?: string;
  multi_part?: boolean;
  parts?: { number: number; server_video?: boolean; video_url?: string }[];
};

async function openUrl(url: string) {
  const u = resolveMediaUrl(url);
  if (!u) return;
  if (Platform.OS === "web" && typeof window !== "undefined") {
    window.open(u, "_blank");
  } else {
    try {
      await Linking.openURL(u);
    } catch {}
  }
}

export default function FormationsScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const userId = user?.id;
  const [catalog, setCatalog] = useState(() => ({
    userId,
    items: getPublicCatalog<Formation>(userId, "formations") || [],
  }));
  const [loading, setLoading] = useState(() => !getPublicCatalog(userId, "formations"));
  const [loadError, setLoadError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState<string | null>(null); // expanded card
  const [player, setPlayer] = useState<Formation | null>(null);
  const [videoSource, setVideoSource] = useState("");
  const [videoLoading, setVideoLoading] = useState(false);
  const [videoError, setVideoError] = useState("");
  const playerRequest = useRef(0);
  const items = catalog.userId === userId ? catalog.items : [];
  const [courseId, setCourseId] = useState<string | null>(null);
  const course = items.find((item) => item.id === courseId) || null;

  const playServerVideo = async (item: Formation, part?: number) => {
    const requestId = ++playerRequest.current;
    setPlayer(part ? { ...item, title: `${item.title} — Partie ${part}` } : item);
    setVideoSource("");
    setVideoError("");
    setVideoLoading(true);
    void setScreenProtection(true);
    try {
      const ticket = await api.get<{ url: string }>(
        `/formations/${encodeURIComponent(item.id)}/video-ticket${part ? `?part=${part}` : ""}`,
      );
      if (playerRequest.current === requestId) setVideoSource(resolveMediaUrl(ticket.url));
    } catch (error: any) {
      if (playerRequest.current === requestId) {
        setVideoError(error?.detail || error?.message || "La vidéo n’a pas pu être ouverte.");
      }
    } finally {
      if (playerRequest.current === requestId) setVideoLoading(false);
    }
  };

  const closePlayer = () => {
    playerRequest.current += 1;
    setPlayer(null);
    setVideoSource("");
    setVideoLoading(false);
    setVideoError("");
    void setScreenProtection(false);
  };

  useEffect(() => () => {
    void setScreenProtection(false);
  }, []);

  const load = useCallback(async () => {
    let cached = getPublicCatalog<Formation>(userId, "formations");
    if (!cached) cached = await getStoredPublicCatalog<Formation>(userId, "formations");
    if (cached) {
      setCatalog({ userId, items: cached });
      setLoading(false);
    }
    try {
      const r = await api.get<Formation[]>("/formations");
      const rows = Array.isArray(r) ? r : [];
      setPublicCatalog(userId, "formations", rows);
      setCatalog({ userId, items: rows });
      setLoadError(false);
    } catch {
      if (!cached) setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [userId]);
  useEffect(() => {
    load();
    if (typeof window === "undefined") return;
    window.addEventListener("online", load);
    return () => window.removeEventListener("online", load);
  }, [load]);

  return (
    <SafeAreaView style={styles.container}>
      <LinearGradient colors={theme.colors.primaryGradient} style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.back} testID="back-btn">
          <Ionicons name="chevron-back" size={22} color="#fff" />
        </TouchableOpacity>
        <View style={styles.titleRow}>
          <Ionicons name="school" size={24} color="#fff" />
          <Text style={styles.title}>Formations</Text>
        </View>
        <Text style={styles.sub}>Vidéos, PDFs et audios pour accélérer votre apprentissage.</Text>
      </LinearGradient>

      {loading ? (
        <ActivityIndicator color={theme.colors.primary} style={{ marginTop: 32 }} />
      ) : loadError && items.length === 0 ? (
        <View style={styles.offlineState}>
          <Text style={styles.offlineTitle}>Connexion nécessaire</Text>
          <Text style={styles.offlineText}>Ces formations n’ont pas encore été enregistrées sur cet appareil. Connectez-vous à Internet pour les charger.</Text>
          <TouchableOpacity style={styles.retryButton} onPress={load}>
            <Text style={styles.retryText}>Réessayer</Text>
          </TouchableOpacity>
        </View>
      ) : items.length === 0 ? (
        <EmptySoon icon="school" />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(i) => i.id}
          contentContainerStyle={{ padding: 14, paddingBottom: 60 }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={async () => {
                setRefreshing(true);
                await load();
                setRefreshing(false);
              }}
            />
          }
          renderItem={({ item }) => (
            <View style={styles.card} testID={`formation-card-${item.id}`}>
              <View style={styles.cardTop}>
                {item.image_url ? (
                  <Image
                    source={{ uri: resolveMediaUrl(item.image_url) }}
                    style={styles.cover}
                    contentFit="cover"
                    cachePolicy="memory-disk"
                    transition={120}
                    recyclingKey={item.id}
                  />
                ) : (
                  <View style={[styles.cover, styles.coverPlaceholder]}>
                    <Ionicons name="school" size={28} color={theme.colors.primary} />
                  </View>
                )}
                <View style={{ flex: 1 }}>
                  {item.category ? (
                    <Text style={styles.category}>{item.category.toUpperCase()}</Text>
                  ) : null}
                  <Text style={styles.cardTitle} numberOfLines={2}>{item.title}</Text>
                  {item.description ? (
                    <Text style={styles.cardBody} numberOfLines={open === item.id ? undefined : 2}>
                      {item.description}
                    </Text>
                  ) : null}
                  {item.description && item.description.length > 90 ? (
                    <TouchableOpacity onPress={() => setOpen(open === item.id ? null : item.id)}>
                      <Text style={styles.more}>{open === item.id ? "Voir moins" : "Voir plus"}</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              </View>

              {item.server_video || item.multi_part ? (
                <TouchableOpacity
                  style={styles.followButton}
                  onPress={() => item.multi_part ? setCourseId(item.id) : playServerVideo(item)}
                  testID={`formation-follow-${item.id}`}
                >
                  <Ionicons name="play-circle" size={20} color="#fff" />
                  <Text style={styles.followButtonTxt}>Suivre la formation</Text>
                </TouchableOpacity>
              ) : null}
              <View style={styles.actions}>
                {!item.server_video && item.video_url ? (
                  <ActionChip icon="play-circle" label="Vidéo" onPress={() => openUrl(item.video_url!)} testID={`formation-video-${item.id}`} />
                ) : null}
                {item.pdf_url ? (
                  <ActionChip icon="document-text" label="PDF" onPress={() => openUrl(item.pdf_url!)} testID={`formation-pdf-${item.id}`} />
                ) : null}
                {item.audio_url ? (
                  <ActionChip icon="headset" label="Audio" onPress={() => openUrl(item.audio_url!)} testID={`formation-audio-${item.id}`} />
                ) : null}
              </View>
            </View>
          )}
        />
      )}

      {/* Declared before the player so that the player opens on top of it. */}
      <Modal visible={!!course} animationType="slide" onRequestClose={() => setCourseId(null)}>
        <SafeAreaView style={styles.container} testID="formation-parts">
          <LinearGradient colors={theme.colors.primaryGradient} style={styles.header}>
            <TouchableOpacity onPress={() => setCourseId(null)} style={styles.back} testID="formation-parts-back">
              <Ionicons name="chevron-back" size={22} color="#fff" />
            </TouchableOpacity>
            <Text style={styles.title}>{course?.title}</Text>
          </LinearGradient>
          <ScrollView contentContainerStyle={{ padding: 14, paddingBottom: 60 }}>
            {course && !course.parts?.length ? (
              <Text style={styles.offlineText}>Aucune partie disponible pour le moment.</Text>
            ) : null}
            {course?.parts?.map((part) => (
              <View key={part.number} style={styles.card} testID={`formation-part-${part.number}`}>
                <Text style={styles.cardTitle}>Partie {part.number}</Text>
                <TouchableOpacity
                  style={styles.followButton}
                  onPress={() => part.server_video ? playServerVideo(course, part.number) : openUrl(part.video_url || "")}
                  testID={`formation-part-follow-${part.number}`}
                >
                  <Ionicons name="play-circle" size={20} color="#fff" />
                  <Text style={styles.followButtonTxt}>Suivre la formation</Text>
                </TouchableOpacity>
              </View>
            ))}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      <Modal
        visible={!!player}
        animationType="slide"
        onRequestClose={closePlayer}
        statusBarTranslucent
      >
        <SafeAreaView style={styles.playerScreen}>
          <View style={styles.playerHeader}>
            <TouchableOpacity style={styles.playerClose} onPress={closePlayer} accessibilityLabel="Fermer la vidéo">
              <Ionicons name="close" size={23} color="#fff" />
            </TouchableOpacity>
            <Text style={styles.playerTitle} numberOfLines={2}>{player?.title || "Formation"}</Text>
          </View>
          <View style={styles.playerBody}>
            {videoLoading ? (
              <View style={styles.playerMessage}>
                <ActivityIndicator color="#fff" size="large" />
                <Text style={styles.playerMessageText}>Ouverture de la vidéo…</Text>
              </View>
            ) : videoError ? (
              <View style={styles.playerMessage}>
                <Ionicons name="alert-circle" size={32} color="#FCA5A5" />
                <Text style={styles.playerMessageText}>{videoError}</Text>
              </View>
            ) : videoSource && Platform.OS === "web" ? (
              // @ts-ignore RN Web uses the browser's native video controls.
              <video
                src={videoSource}
                controls
                autoPlay
                playsInline
                preload="metadata"
                controlsList="nodownload noremoteplayback"
                disablePictureInPicture
                draggable={false}
                onContextMenu={(event: any) => event.preventDefault()}
                onError={() => setVideoError("La lecture a échoué. Vérifiez votre connexion puis rouvrez la vidéo.")}
                style={{
                  width: "100%",
                  maxHeight: "82vh",
                  borderRadius: 14,
                  backgroundColor: "#000",
                  objectFit: "contain",
                } as any}
              />
            ) : videoSource ? (
              <View style={styles.playerMessage}>
                <Ionicons name="play-circle" size={32} color="#fff" />
                <Text style={styles.playerMessageText}>La lecture intégrée est disponible dans l’application Android officielle.</Text>
              </View>
            ) : null}
          </View>
          <Text style={styles.playerHint}>Lecture en ligne — aucun bouton de téléchargement n’est proposé.</Text>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

function ActionChip({
  icon, label, onPress, testID,
}: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; testID?: string }) {
  return (
    <TouchableOpacity style={styles.chip} onPress={onPress} testID={testID}>
      <Ionicons name={icon} size={16} color="#fff" />
      <Text style={styles.chipTxt}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background },
  header: { padding: 16, paddingTop: 22, paddingBottom: 18 },
  back: { width: 36, height: 36, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.2)", alignItems: "center", justifyContent: "center", marginBottom: 6 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { color: "#fff", fontSize: 22, fontWeight: "800" },
  sub: { color: "#C7D9FF", marginTop: 2, fontSize: 12 },
  offlineState: { alignItems: "center", padding: 28, gap: 8 },
  offlineTitle: { color: theme.colors.textPrimary, fontSize: 16, fontWeight: "800" },
  offlineText: { color: theme.colors.textSecondary, textAlign: "center", lineHeight: 20 },
  retryButton: { marginTop: 8, backgroundColor: theme.colors.primary, borderRadius: 18, paddingHorizontal: 18, paddingVertical: 9 },
  retryText: { color: "#fff", fontWeight: "700" },
  card: {
    backgroundColor: theme.colors.surface,
    borderRadius: 20, marginBottom: 12, padding: 12,
    borderWidth: 1, borderColor: theme.colors.border,
    ...theme.shadow.card,
  },
  cardTop: { flexDirection: "row", gap: 12 },
  cover: { width: 96, height: 96, borderRadius: 14, backgroundColor: theme.colors.surfaceSecondary },
  coverPlaceholder: { alignItems: "center", justifyContent: "center" },
  category: { color: theme.colors.primary, fontWeight: "800", fontSize: 10, letterSpacing: 0.8 },
  cardTitle: { color: theme.colors.textPrimary, fontWeight: "800", fontSize: 15, marginTop: 2, lineHeight: 18 },
  cardBody: { color: theme.colors.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 4 },
  more: { color: theme.colors.primary, fontWeight: "700", marginTop: 4, fontSize: 11 },
  actions: { flexDirection: "row", gap: 8, marginTop: 10, flexWrap: "wrap" },
  followButton: {
    alignSelf: "center",
    width: "100%",
    minHeight: 50,
    marginTop: 12,
    borderRadius: 16,
    backgroundColor: theme.colors.primary,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    ...theme.shadow.card,
  },
  followButtonTxt: { color: "#fff", fontWeight: "800", fontSize: 15 },
  chip: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 22, backgroundColor: theme.colors.primary },
  chipTxt: { color: "#fff", fontWeight: "700", fontSize: 12 },
  playerScreen: { flex: 1, backgroundColor: "#050A15" },
  playerHeader: {
    minHeight: 64, paddingHorizontal: 14, paddingVertical: 10,
    flexDirection: "row", alignItems: "center", gap: 12,
    backgroundColor: "#0D1B3C",
  },
  playerClose: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.12)" },
  playerTitle: { flex: 1, color: "#fff", fontWeight: "800", fontSize: 16 },
  playerBody: { flex: 1, alignItems: "center", justifyContent: "center", padding: 14 },
  playerMessage: { alignItems: "center", gap: 14, padding: 24 },
  playerMessageText: { color: "#fff", textAlign: "center", fontSize: 14, lineHeight: 20 },
  playerHint: { color: "#CBD5E1", textAlign: "center", fontSize: 11, paddingHorizontal: 16, paddingBottom: 10 },
});
