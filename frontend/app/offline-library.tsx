import React, { useEffect, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";

import { getOfflineCatalogOwner, getStoredPublicCatalog } from "@/src/media/publicCatalogCache";
import { theme } from "@/src/theme";

type SavedContent = { id: string; title: string; description?: string; category?: string };

export default function OfflineLibraryScreen() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [ownerFound, setOwnerFound] = useState(false);
  const [formations, setFormations] = useState<SavedContent[]>([]);
  const [ebooks, setEbooks] = useState<SavedContent[]>([]);

  useEffect(() => {
    let active = true;
    (async () => {
      const owner = await getOfflineCatalogOwner();
      if (!owner) {
        if (active) { setOwnerFound(false); setLoading(false); }
        return;
      }
      const [savedFormations, savedEbooks] = await Promise.all([
        getStoredPublicCatalog<SavedContent>(owner, "formations"),
        getStoredPublicCatalog<SavedContent>(owner, "ebooks"),
      ]);
      if (active) {
        setOwnerFound(true);
        setFormations(savedFormations || []);
        setEbooks(savedEbooks || []);
        setLoading(false);
      }
    })();
    return () => { active = false; };
  }, []);

  return (
    <SafeAreaView style={styles.page}>
      <ScrollView contentContainerStyle={styles.content}>
        <TouchableOpacity accessibilityRole="button" onPress={() => router.back()} style={styles.back}>
          <Text style={styles.backText}>‹ Retour</Text>
        </TouchableOpacity>
        <Text style={styles.eyebrow}>SPILOVEURE</Text>
        <Text style={styles.title}>Contenus enregistrés</Text>
        <Text style={styles.subtitle}>Consultation hors connexion des formations et e-books déjà chargés.</Text>

        {loading ? <ActivityIndicator color={theme.colors.primary} style={{ marginTop: 28 }} /> : !ownerFound ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>Aucun contenu enregistré</Text>
            <Text style={styles.copy}>Connectez-vous à Internet et ouvrez les formations ou les e-books pour les préparer sur cet appareil.</Text>
          </View>
        ) : (
          <>
            <ContentSection title="Formations" rows={formations} />
            <ContentSection title="E-books" rows={ebooks} />
            <Text style={styles.note}>Les fichiers PDF, vidéo et audio ne sont pas téléchargés automatiquement.</Text>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function ContentSection({ title, rows }: { title: string; rows: SavedContent[] }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {rows.length === 0 ? (
        <Text style={styles.muted}>Connexion nécessaire pour charger ce contenu.</Text>
      ) : rows.map((row) => (
        <View key={row.id} style={styles.card}>
          {row.category ? <Text style={styles.category}>{row.category}</Text> : null}
          <Text style={styles.cardTitle}>{row.title}</Text>
          {row.description ? <Text style={styles.copy}>{row.description}</Text> : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: theme.colors.background },
  content: { padding: 20, paddingBottom: 48 },
  back: { alignSelf: "flex-start", paddingVertical: 8, paddingRight: 18 },
  backText: { color: theme.colors.primary, fontSize: 16, fontWeight: "700" },
  eyebrow: { color: theme.colors.primary, fontSize: 12, fontWeight: "800", letterSpacing: 1.2, marginTop: 12 },
  title: { color: theme.colors.textPrimary, fontSize: 27, fontWeight: "800", marginTop: 4 },
  subtitle: { color: theme.colors.textSecondary, fontSize: 14, lineHeight: 20, marginTop: 6 },
  section: { marginTop: 26 },
  sectionTitle: { color: theme.colors.textPrimary, fontSize: 19, fontWeight: "800", marginBottom: 10 },
  card: { backgroundColor: theme.colors.surface, borderRadius: 14, borderWidth: 1, borderColor: theme.colors.border, padding: 14, marginBottom: 10 },
  category: { color: theme.colors.primary, fontSize: 11, fontWeight: "800", textTransform: "uppercase", marginBottom: 4 },
  cardTitle: { color: theme.colors.textPrimary, fontSize: 15, fontWeight: "800" },
  copy: { color: theme.colors.textSecondary, fontSize: 13, lineHeight: 19, marginTop: 5 },
  muted: { color: theme.colors.textSecondary, fontSize: 13 },
  empty: { marginTop: 32, backgroundColor: theme.colors.surface, borderRadius: 16, padding: 18 },
  emptyTitle: { color: theme.colors.textPrimary, fontSize: 16, fontWeight: "800" },
  note: { color: theme.colors.textSecondary, fontSize: 12, lineHeight: 18, marginTop: 24 },
});
