import React, { useCallback, useState } from "react";
import {
  ActivityIndicator,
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
import { useFocusEffect, useRouter } from "expo-router";
import { api } from "@/src/api";
import { BottomNav } from "@/src/components/BottomNav";
import { useBottomNavContentPadding } from "@/src/components/BottomNavClearance";
import { theme } from "@/src/theme";

type Campaign = {
  id: string;
  title?: string;
  description?: string;
  media_type?: "video" | "poster";
  action_type?: string;
  network?: string;
  status?: string;
  quantity_target?: number;
  quantity_completed?: number;
  duration_days?: number;
  views_count?: number;
  shares_count?: number;
  likes?: unknown[] | number;
  comments?: unknown[] | number;
  created_at?: string;
};

type CampaignEntry = {
  kind: "ad" | "task";
  campaign: Campaign;
};

const ACTION_LABELS: Record<string, string> = {
  video: "Vues vidéo",
  subscribe: "Abonnements",
  share: "Partages",
  like: "Mentions J’aime",
  comment: "Commentaires",
  group: "Adhésions au groupe",
};

const NETWORK_LABELS: Record<string, string> = {
  tiktok: "TikTok",
  facebook: "Facebook",
  instagram: "Instagram",
  youtube: "YouTube",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
};

const STATUS_LABELS: Record<string, string> = {
  draft: "Brouillon",
  pending_payment: "Paiement en attente",
  pending_admin_review: "En validation",
  active: "En cours",
  published: "En diffusion",
  completed: "Terminée",
  expired: "Terminée",
  rejected: "Refusée",
  paused: "En pause",
  refund_required: "Remboursement à vérifier",
};

const STATUS_COLORS: Record<string, { text: string; background: string }> = {
  draft: { text: theme.colors.textSecondary, background: theme.colors.surfaceSecondary },
  pending_payment: { text: theme.colors.warning, background: theme.colors.warningBg },
  pending_admin_review: { text: theme.colors.primary, background: theme.colors.primaryBg },
  active: { text: theme.colors.success, background: theme.colors.successBg },
  published: { text: theme.colors.success, background: theme.colors.successBg },
  completed: { text: theme.colors.success, background: theme.colors.successBg },
  expired: { text: theme.colors.textSecondary, background: theme.colors.surfaceSecondary },
  rejected: { text: theme.colors.danger, background: theme.colors.dangerBg },
  paused: { text: theme.colors.warning, background: theme.colors.warningBg },
  refund_required: { text: theme.colors.danger, background: theme.colors.dangerBg },
};

function positiveCount(value: unknown): number {
  const count = Number(value);
  return Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
}

function collectionCount(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  return positiveCount(value);
}

function campaignDate(value?: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("fr-FR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export default function CampaignHistoryScreen() {
  const router = useRouter();
  const bottomNavPadding = useBottomNavContentPadding();
  const [ads, setAds] = useState<Campaign[]>([]);
  const [tasks, setTasks] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [partialError, setPartialError] = useState(false);

  const loadCampaigns = useCallback(async (showRefresh = false) => {
    if (showRefresh) setRefreshing(true);
    try {
      const [adsResult, tasksResult] = await Promise.allSettled([
        api.get<{ items: Campaign[] }>("/ads/mine"),
        api.get<{ items: Campaign[] }>("/special-tasks/mine"),
      ]);
      const adsOk = adsResult.status === "fulfilled";
      const tasksOk = tasksResult.status === "fulfilled";
      if (adsOk) setAds(adsResult.value.items || []);
      if (tasksOk) setTasks(tasksResult.value.items || []);
      setPartialError(!adsOk || !tasksOk);
      if (!adsOk && !tasksOk) {
        setError("Impossible de charger vos campagnes. Vérifiez votre connexion puis réessayez.");
      } else {
        setError("");
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(useCallback(() => {
    void loadCampaigns();
    const timer = setInterval(() => { void loadCampaigns(); }, 15000);
    return () => clearInterval(timer);
  }, [loadCampaigns]));

  const entries: CampaignEntry[] = [
    ...ads.map(campaign => ({ kind: "ad" as const, campaign })),
    ...tasks.map(campaign => ({ kind: "task" as const, campaign })),
  ].sort((left, right) => {
    const leftDate = new Date(left.campaign.created_at || 0).getTime();
    const rightDate = new Date(right.campaign.created_at || 0).getTime();
    return rightDate - leftDate;
  });

  const openCampaigns = () => router.push("/(app)/advertising" as any);

  return (
    <View style={styles.safe}>
      <LinearGradient
        colors={theme.colors.primaryGradient}
        style={[styles.header, Platform.OS === "web" ? styles.webHeader : null]}
      >
        <SafeAreaView edges={["top"]} style={styles.headerSafeArea}>
          <View style={styles.headerContents}>
            <TouchableOpacity
              style={styles.backButton}
              onPress={() => router.back()}
              accessibilityRole="button"
              accessibilityLabel="Retour"
            >
              <Ionicons name="arrow-back" size={21} color={theme.colors.textInverse} />
            </TouchableOpacity>
            <View style={styles.headerCopy}>
              <Text style={styles.eyebrow}>SUIVI PERSONNEL</Text>
              <Text style={styles.title}>Historique des campagnes</Text>
              <Text style={styles.subtitle}>Statuts et résultats actualisés automatiquement</Text>
            </View>
            <View style={styles.headerIcon}>
              <Ionicons name="megaphone-outline" size={23} color={theme.colors.textInverse} />
            </View>
          </View>
        </SafeAreaView>
      </LinearGradient>

      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: Math.max(bottomNavPadding, Platform.OS === "web" ? 34 : 0) },
        ]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => { void loadCampaigns(true); }}
            tintColor={theme.colors.primary}
            colors={[theme.colors.primary]}
          />
        }
      >
        <View style={styles.summaryCard}>
          <View style={styles.summaryIcon}>
            <Ionicons name="layers-outline" size={21} color={theme.colors.primary} />
          </View>
          <View style={styles.summaryCopy}>
            <Text style={styles.summaryTitle}>Vos campagnes</Text>
            <Text style={styles.summaryCaption}>
              {entries.length} campagne{entries.length === 1 ? "" : "s"} au total
            </Text>
          </View>
          <TouchableOpacity
            onPress={() => { void loadCampaigns(true); }}
            style={styles.refreshButton}
            accessibilityRole="button"
            accessibilityLabel="Actualiser les campagnes"
            testID="campaign-history-refresh"
          >
            <Ionicons name="refresh" size={18} color={theme.colors.primary} />
          </TouchableOpacity>
        </View>

        {partialError ? (
          <View style={styles.notice}>
            <Ionicons name="alert-circle-outline" size={18} color={theme.colors.warning} />
            <Text style={styles.noticeText}>
              Certaines campagnes n’ont pas pu être actualisées. Tirez vers le bas pour réessayer.
            </Text>
          </View>
        ) : null}

        {error ? (
          <View style={styles.errorCard}>
            <Ionicons name="cloud-offline-outline" size={27} color={theme.colors.danger} />
            <Text style={styles.errorTitle}>Historique indisponible</Text>
            <Text style={styles.errorText}>{error}</Text>
            <TouchableOpacity style={styles.retryButton} onPress={() => { void loadCampaigns(true); }}>
              <Text style={styles.retryText}>Réessayer</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {loading ? (
          <View style={styles.loading}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={styles.loadingText}>Chargement de vos campagnes…</Text>
          </View>
        ) : null}

        {!loading && !error && entries.length === 0 ? (
          <View style={styles.emptyCard}>
            <View style={styles.emptyIcon}>
              <Ionicons name="megaphone-outline" size={31} color={theme.colors.primary} />
            </View>
            <Text style={styles.emptyTitle}>Aucune campagne lancée</Text>
            <Text style={styles.emptyText}>
              Vos campagnes vidéo, affiche et sociales apparaîtront ici après leur création.
            </Text>
            <TouchableOpacity style={styles.primaryButton} onPress={openCampaigns}>
              <Ionicons name="add" size={19} color={theme.colors.textInverse} />
              <Text style={styles.primaryButtonText}>Lancer une campagne</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {!loading && entries.length > 0 ? (
          <View style={styles.list}>
            <Text style={styles.sectionTitle}>Campagnes lancées</Text>
            {entries.map(({ kind, campaign }) => (
              <CampaignCard key={`${kind}-${campaign.id}`} kind={kind} campaign={campaign} />
            ))}
            <TouchableOpacity style={styles.secondaryButton} onPress={openCampaigns}>
              <Ionicons name="add-circle-outline" size={19} color={theme.colors.primary} />
              <Text style={styles.secondaryButtonText}>Créer une autre campagne</Text>
            </TouchableOpacity>
          </View>
        ) : null}
      </ScrollView>
      <BottomNav />
    </View>
  );
}

function CampaignCard({ kind, campaign }: CampaignEntry) {
  const status = campaign.status || "draft";
  const statusColor = STATUS_COLORS[status] || STATUS_COLORS.draft;
  const title = kind === "task"
    ? ACTION_LABELS[campaign.action_type || ""] || "Campagne sociale"
    : campaign.media_type === "poster" ? "Campagne affiche" : "Campagne vidéo";
  const subtitle = kind === "task"
    ? NETWORK_LABELS[campaign.network || ""] || campaign.network || ""
    : campaign.title || campaign.description || "";
  const createdAt = campaignDate(campaign.created_at);

  return (
    <View style={styles.card} testID={`campaign-card-${kind}-${campaign.id}`}>
      <View style={styles.cardTop}>
        <View style={[styles.campaignIcon, kind === "task" && styles.taskIcon]}>
          <Ionicons
            name={kind === "task" ? "clipboard-outline" : campaign.media_type === "poster" ? "image-outline" : "videocam-outline"}
            size={21}
            color={kind === "task" ? theme.colors.secondary : theme.colors.primary}
          />
        </View>
        <View style={styles.cardHeading}>
          <Text style={styles.cardTitle}>{title}</Text>
          <Text style={styles.cardSubtitle} numberOfLines={2}>{subtitle}</Text>
        </View>
        <View style={[styles.statusBadge, { backgroundColor: statusColor.background }]}>
          <Text style={[styles.statusText, { color: statusColor.text }]}>
            {STATUS_LABELS[status] || status.replace(/_/g, " ")}
          </Text>
        </View>
      </View>

      {kind === "task" ? (
        <TaskProgress campaign={campaign} />
      ) : (
        <AdMetrics campaign={campaign} />
      )}

      <View style={styles.cardFooter}>
        <Text style={styles.cardFooterLabel}>
          {kind === "task" ? "Campagne sociale" : "Publicité"}{createdAt ? ` · ${createdAt}` : ""}
        </Text>
        <Ionicons name="time-outline" size={14} color={theme.colors.textMuted} />
      </View>
    </View>
  );
}

function TaskProgress({ campaign }: { campaign: Campaign }) {
  const requested = positiveCount(campaign.quantity_target);
  const completed = Math.min(requested, positiveCount(campaign.quantity_completed));
  const remaining = Math.max(0, requested - completed);
  const progress = requested ? Math.min(100, Math.round((completed / requested) * 100)) : 0;
  const metrics = [
    { label: "Demandés", value: requested },
    { label: "Réalisés", value: completed },
    { label: "Restants", value: remaining },
  ];

  return (
    <View style={styles.progressWrap}>
      <View style={styles.progressTrack}>
        <View style={[styles.progressFill, { width: `${progress}%` }]} />
      </View>
      <View style={styles.metricsRow}>
        {metrics.map(metric => (
          <View key={metric.label} style={styles.metric}>
            <Text style={styles.metricValue}>{metric.value.toLocaleString("fr-FR")}</Text>
            <Text style={styles.metricLabel}>{metric.label}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function AdMetrics({ campaign }: { campaign: Campaign }) {
  const metrics = [
    { label: "Durée", value: `${positiveCount(campaign.duration_days)} j` },
    { label: "Vues", value: positiveCount(campaign.views_count).toLocaleString("fr-FR") },
    { label: "J’aime", value: collectionCount(campaign.likes).toLocaleString("fr-FR") },
    { label: "Partages", value: positiveCount(campaign.shares_count).toLocaleString("fr-FR") },
    { label: "Commentaires", value: collectionCount(campaign.comments).toLocaleString("fr-FR") },
  ];
  return (
    <View style={styles.adMetrics}>
      {metrics.map(metric => (
        <View key={metric.label} style={styles.adMetric}>
          <Text style={styles.metricValue}>{metric.value}</Text>
          <Text style={styles.metricLabel}>{metric.label}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.colors.background },
  header: {
    minHeight: 130,
    paddingHorizontal: 17,
    paddingVertical: 17,
  },
  headerSafeArea: { flex: 1, justifyContent: "center" },
  headerContents: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  webHeader: { paddingTop: 67 },
  backButton: {
    width: 40, height: 40, borderRadius: 14,
    backgroundColor: "rgba(255,255,255,0.16)",
    alignItems: "center", justifyContent: "center",
  },
  headerCopy: { flex: 1 },
  eyebrow: { color: "rgba(255,255,255,0.72)", fontSize: 10, fontWeight: "800", letterSpacing: 1 },
  title: { color: theme.colors.textInverse, fontSize: 19, fontWeight: "900", marginTop: 3, letterSpacing: -0.35 },
  subtitle: { color: "rgba(255,255,255,0.85)", fontSize: 11, marginTop: 3 },
  headerIcon: {
    width: 42, height: 42, borderRadius: 15,
    borderColor: "rgba(255,255,255,0.24)", borderWidth: 1,
    backgroundColor: "rgba(255,255,255,0.12)",
    alignItems: "center", justifyContent: "center",
  },
  content: { padding: 16, gap: 14 },
  summaryCard: {
    flexDirection: "row", alignItems: "center", gap: 12,
    backgroundColor: theme.colors.surface, borderRadius: 19, borderWidth: 1,
    borderColor: theme.colors.border, padding: 15, ...theme.shadow.card,
  },
  summaryIcon: {
    width: 43, height: 43, borderRadius: 14, backgroundColor: theme.colors.primaryBg,
    alignItems: "center", justifyContent: "center",
  },
  summaryCopy: { flex: 1 },
  summaryTitle: { color: theme.colors.textPrimary, fontSize: 14, fontWeight: "900" },
  summaryCaption: { color: theme.colors.textSecondary, fontSize: 12, marginTop: 3 },
  refreshButton: {
    width: 36, height: 36, borderRadius: 12, backgroundColor: theme.colors.primaryBg,
    alignItems: "center", justifyContent: "center",
  },
  notice: {
    flexDirection: "row", alignItems: "center", gap: 9, backgroundColor: theme.colors.warningBg,
    borderColor: theme.colors.warning, borderWidth: 1, borderRadius: 13, padding: 12,
  },
  noticeText: { flex: 1, color: theme.colors.warning, fontSize: 12, lineHeight: 17 },
  errorCard: {
    alignItems: "center", gap: 9, backgroundColor: theme.colors.surface,
    borderWidth: 1, borderColor: theme.colors.border, borderRadius: 20,
    padding: 22, ...theme.shadow.card,
  },
  errorTitle: { color: theme.colors.textPrimary, fontSize: 16, fontWeight: "900" },
  errorText: { color: theme.colors.textSecondary, textAlign: "center", fontSize: 13, lineHeight: 19 },
  retryButton: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 12, backgroundColor: theme.colors.primary },
  retryText: { color: theme.colors.textInverse, fontSize: 13, fontWeight: "800" },
  loading: { alignItems: "center", justifyContent: "center", paddingVertical: 42, gap: 12 },
  loadingText: { color: theme.colors.textSecondary, fontSize: 13 },
  emptyCard: {
    alignItems: "center", gap: 11, backgroundColor: theme.colors.surface,
    borderWidth: 1, borderColor: theme.colors.border, borderRadius: 22,
    paddingHorizontal: 22, paddingVertical: 28, ...theme.shadow.card,
  },
  emptyIcon: {
    width: 62, height: 62, borderRadius: 21, backgroundColor: theme.colors.primaryBg,
    alignItems: "center", justifyContent: "center", marginBottom: 2,
  },
  emptyTitle: { color: theme.colors.textPrimary, fontSize: 17, fontWeight: "900", textAlign: "center" },
  emptyText: { color: theme.colors.textSecondary, fontSize: 13, lineHeight: 19, textAlign: "center" },
  primaryButton: {
    marginTop: 7, minHeight: 47, paddingHorizontal: 18, borderRadius: 14,
    backgroundColor: theme.colors.primary, flexDirection: "row",
    alignItems: "center", justifyContent: "center", gap: 8, ...theme.shadow.button,
  },
  primaryButtonText: { color: theme.colors.textInverse, fontWeight: "900", fontSize: 13 },
  list: { gap: 12 },
  sectionTitle: { color: theme.colors.textPrimary, fontSize: 16, fontWeight: "900", marginBottom: 1 },
  card: {
    backgroundColor: theme.colors.surface, borderRadius: 20, borderWidth: 1,
    borderColor: theme.colors.border, padding: 15, gap: 14, ...theme.shadow.card,
  },
  cardTop: { flexDirection: "row", alignItems: "center", gap: 11 },
  campaignIcon: {
    width: 43, height: 43, borderRadius: 14, backgroundColor: theme.colors.primaryBg,
    alignItems: "center", justifyContent: "center",
  },
  taskIcon: { backgroundColor: theme.colors.primaryBg },
  cardHeading: { flex: 1, minWidth: 0 },
  cardTitle: { color: theme.colors.textPrimary, fontSize: 14, fontWeight: "900" },
  cardSubtitle: { color: theme.colors.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 3 },
  statusBadge: { maxWidth: 125, paddingHorizontal: 9, paddingVertical: 6, borderRadius: 999 },
  statusText: { fontSize: 10, fontWeight: "800", textAlign: "center" },
  progressWrap: { gap: 11 },
  progressTrack: { height: 7, borderRadius: 999, overflow: "hidden", backgroundColor: theme.colors.border },
  progressFill: { height: "100%", borderRadius: 999, backgroundColor: theme.colors.success },
  metricsRow: { flexDirection: "row", gap: 8 },
  metric: {
    flex: 1, alignItems: "center", backgroundColor: theme.colors.surfaceMuted,
    borderRadius: 12, paddingVertical: 9, paddingHorizontal: 4,
  },
  metricValue: { color: theme.colors.textPrimary, fontSize: 14, fontWeight: "900" },
  metricLabel: { color: theme.colors.textSecondary, fontSize: 10, marginTop: 3, textAlign: "center" },
  adMetrics: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  adMetric: {
    minWidth: "30%", flexGrow: 1, alignItems: "center", backgroundColor: theme.colors.surfaceMuted,
    borderRadius: 12, paddingVertical: 9, paddingHorizontal: 5,
  },
  cardFooter: {
    borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 10,
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
  },
  cardFooterLabel: { color: theme.colors.textMuted, fontSize: 10, fontWeight: "700" },
  secondaryButton: {
    minHeight: 47, backgroundColor: theme.colors.surface, borderRadius: 14, borderWidth: 1,
    borderColor: theme.colors.border, flexDirection: "row", alignItems: "center",
    justifyContent: "center", gap: 8,
  },
  secondaryButtonText: { color: theme.colors.primary, fontWeight: "800", fontSize: 13 },
});
