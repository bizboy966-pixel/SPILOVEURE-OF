import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator, FlatList, RefreshControl,
  SafeAreaView, StyleSheet, Text, TouchableOpacity, View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { theme } from "../../src/theme";
import { api, peek, resolveMediaUrl } from "../../src/api";
import { useLiveRefresh } from "@/src/hooks/use-live-refresh";
import { JobCard, type JobCardData, type JobCountry } from "@/src/components/jobs/JobCard";
import { MediaLightbox, useMediaLightbox } from "@/src/components/MediaLightbox";

/**
 * Emploi — public read-only listing of jobs published by the admin.
 *
 * Business rules baked into this screen:
 *   • The full description MUST be shown at once (no "voir plus" toggle).
 *   • Images are optional; when present, tapping opens the fullscreen viewer.
 *   • Card layout and recruiter contact live in `JobCard`, also used for the
 *     preview shown to the admin before publishing.
 */

type Job = JobCardData & {
  image_url: string | null;
  active: boolean;
  created_at: string;
};

type Country = JobCountry;

export default function EmploiScreen() {
  const router = useRouter();
  const [items, setItems] = useState<Job[]>(() => peek<Job[]>("/jobs") || []);
  const [countries, setCountries] = useState<Country[]>(() => peek("/config")?.countries || []);
  const [loading, setLoading] = useState(() => !peek("/jobs"));
  const [refreshing, setRefreshing] = useState(false);
  const lightbox = useMediaLightbox();

  const load = useCallback(async () => {
    try {
      const [jobs, cfg] = await Promise.all([
        api.get<Job[]>("/jobs"),
        api.get<{ countries: Country[] }>("/config", { auth: false } as any).catch(() => ({ countries: [] })),
      ]);
      setItems(Array.isArray(jobs) ? jobs : []);
      setCountries(Array.isArray(cfg?.countries) ? cfg.countries : []);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useLiveRefresh(() => api.get<Job[]>("/jobs")
    .then((jobs) => setItems(Array.isArray(jobs) ? jobs : [])), 15000);

  useEffect(() => {
    load();
    // Mark jobs as seen so the BottomNav badge clears on next poll.
    api.post("/jobs/mark-seen", {}).catch(() => {});
  }, [load]);

  const openImage = (job: Job) => {
    if (!job.image_url) return;
    lightbox.openAt(
      [{ kind: "image", url: resolveMediaUrl(job.image_url) }],
      0,
      { title: job.title, description: job.description },
    );
  };

  const renderItem = ({ item }: { item: Job }) => (
    <JobCard
      job={item}
      countries={countries}
      imageUri={item.image_url ? resolveMediaUrl(item.image_url) : undefined}
      onImagePress={() => openImage(item)}
    />
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/(app)/dashboard" as any))}
          style={styles.backBtn}
          testID="emploi-back"
        >
          <Ionicons name="chevron-back" size={22} color="#fff" />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={styles.htitle}>💼 Emploi</Text>
          <Text style={styles.hsub}>{items.length} offre{items.length > 1 ? "s" : ""} disponible{items.length > 1 ? "s" : ""}</Text>
        </View>
      </View>

      {loading ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(i) => i.id}
          renderItem={renderItem}
          contentContainerStyle={{ padding: 12, paddingBottom: 40 }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => { setRefreshing(true); load(); }}
            />
          }
          ListEmptyComponent={
            <View style={styles.empty} testID="emploi-empty">
              <Ionicons name="briefcase-outline" size={54} color={theme.colors.textSecondary} />
              <Text style={styles.emptyT}>Aucune offre d'emploi pour le moment</Text>
              <Text style={styles.emptyS}>
                Les nouvelles opportunités publiées par SPILOVEURE apparaîtront ici. Revenez plus tard !
              </Text>
            </View>
          }
        />
      )}

      <MediaLightbox
        open={lightbox.open}
        slides={lightbox.slides}
        index={lightbox.index}
        onClose={lightbox.close}
        onIndexChange={lightbox.setIndex}
        title={lightbox.title}
        description={lightbox.description}
        testID="emploi-lightbox"
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row", alignItems: "center", gap: 12,
    padding: 16, backgroundColor: theme.colors.primary,
  },
  backBtn: {
    width: 36, height: 36, borderRadius: 22,
    backgroundColor: "rgba(255,255,255,0.2)",
    alignItems: "center", justifyContent: "center",
  },
  htitle: { color: "#fff", fontWeight: "900", fontSize: 20 },
  hsub: { color: "rgba(255,255,255,0.9)", fontSize: 11, fontWeight: "600", marginTop: 2 },

  empty: { alignItems: "center", padding: 50 },
  emptyT: { fontWeight: "900", fontSize: 15, marginTop: 12, color: theme.colors.textPrimary },
  emptyS: {
    fontSize: 12, color: theme.colors.textSecondary,
    marginTop: 6, textAlign: "center", lineHeight: 18, paddingHorizontal: 20,
  },
});
