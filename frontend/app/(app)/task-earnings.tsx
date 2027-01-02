import React, { useCallback, useState } from "react";
import {
  ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text,
  TouchableOpacity, View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useRouter } from "expo-router";

import { BottomNav } from "@/src/components/BottomNav";
import { useActivationGuard } from "@/src/components/ActivationGuard";
import { useBottomNavContentPadding } from "@/src/components/BottomNavClearance";
import { api, peek } from "@/src/api";
import { openWithdrawal } from "@/src/openWithdrawal";
import { theme } from "@/src/theme";

type EarningItem = {
  id: string;
  task_id: string;
  action_type?: string;
  network?: string;
  status: string;
  amount: number;
  credited: number;
  at?: string;
  proof_url?: string;
};

type EarningsResponse = {
  total_earned: number;
  items: EarningItem[];
};

const ACTION_LABELS: Record<string, string> = {
  video: "Visionnage",
  subscribe: "Abonnement",
  share: "Partage",
  like: "J’aime",
  comment: "Commentaire",
  group: "Groupe",
};

const STATUS: Record<string, { label: string; color: string; background: string }> = {
  pending_admin_review: {
    label: "En attente de validation",
    color: theme.colors.warning,
    background: theme.colors.warningBg,
  },
  approving: {
    label: "Validation en cours",
    color: theme.colors.warning,
    background: theme.colors.warningBg,
  },
  approved: {
    label: "Validée",
    color: theme.colors.success,
    background: theme.colors.successBg,
  },
  rejected: {
    label: "Refusée",
    color: theme.colors.danger,
    background: theme.colors.dangerBg,
  },
};

function money(value: number): string {
  return `${Math.round(Number(value) || 0).toLocaleString("fr-FR")} FCFA`;
}

function dateLabel(value?: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("fr-FR", {
    day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

export default function TaskEarningsScreen() {
  const router = useRouter();
  const bottomNavPadding = useBottomNavContentPadding();
  const { isPending, showModal } = useActivationGuard();
  const [tab, setTab] = useState<"summary" | "history">("summary");
  const [data, setData] = useState<EarningsResponse | null>(() => peek("/special-tasks/earnings"));
  const [loading, setLoading] = useState(() => !peek("/special-tasks/earnings"));
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true);
    try {
      const result = await api.get<EarningsResponse>("/special-tasks/earnings");
      setData({
        total_earned: Number(result.total_earned) || 0,
        items: Array.isArray(result.items) ? result.items : [],
      });
      setError("");
    } catch (e: any) {
      setError(e?.detail || "Impossible de charger les gains des tâches spéciales.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(useCallback(() => {
    void load();
  }, [load]));

  const pendingCount = (data?.items || []).filter(
    (item) => item.status === "pending_admin_review" || item.status === "approving",
  ).length;
  const approvedCount = (data?.items || []).filter((item) => item.status === "approved").length;

  const withdraw = () => {
    if (isPending) {
      showModal("Activez votre compte pour retirer les gains de tâches spéciales.");
      return;
    }
    openWithdrawal(router);
  };

  return (
    <View style={styles.screen}>
      <LinearGradient colors={theme.colors.primaryGradient} style={styles.header}>
        <SafeAreaView edges={["top"]}>
          <View style={styles.headerRow}>
            <TouchableOpacity
              onPress={() => router.back()}
              style={styles.back}
              accessibilityRole="button"
              accessibilityLabel="Retour"
              testID="task-earnings-back"
            >
              <Ionicons name="chevron-back" size={22} color={theme.colors.textInverse} />
            </TouchableOpacity>
            <View style={styles.headerCopy}>
              <Text style={styles.eyebrow}>RÉCOMPENSES VALIDÉES</Text>
              <Text style={styles.title}>Gains des tâches</Text>
              <Text style={styles.subtitle}>Les publicités ne donnent pas de gains avant activation.</Text>
            </View>
            <View style={styles.headerIcon}>
              <Ionicons name="cash-outline" size={21} color={theme.colors.textInverse} />
            </View>
          </View>
        </SafeAreaView>
      </LinearGradient>

      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: bottomNavPadding }]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void load(true)}
            tintColor={theme.colors.primary}
            colors={[theme.colors.primary]}
          />
        }
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.balanceCard} testID="task-earnings-summary">
          <View style={styles.balanceTop}>
            <View style={styles.balanceIcon}>
              <Ionicons name="sparkles" size={19} color={theme.colors.brandGold} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.balanceLabel}>Total gagné sur les tâches spéciales</Text>
              <Text style={styles.balanceValue}>{money(data?.total_earned || 0)}</Text>
            </View>
            <View style={styles.totalPill}>
              <Text style={styles.totalPillText}>{approvedCount} validée{approvedCount === 1 ? "" : "s"}</Text>
            </View>
          </View>
          <View style={styles.balanceDivider} />
          <View style={styles.balanceBottom}>
            <View style={styles.summaryMetric}>
              <Text style={styles.metricNumber}>{approvedCount}</Text>
              <Text style={styles.metricLabel}>Payées</Text>
            </View>
            <View style={styles.metricDivider} />
            <View style={styles.summaryMetric}>
              <Text style={styles.metricNumber}>{pendingCount}</Text>
              <Text style={styles.metricLabel}>En validation</Text>
            </View>
          </View>
        </View>

        <TouchableOpacity
          style={styles.withdrawButton}
          onPress={withdraw}
          activeOpacity={0.86}
          testID="task-earnings-withdraw"
        >
          <Ionicons name={isPending ? "lock-closed" : "arrow-up-circle"} size={19} color="#fff" />
          <Text style={styles.withdrawText}>{isPending ? "Activer pour retirer" : "Retirer mes gains"}</Text>
          <Ionicons name="chevron-forward" size={18} color="#fff" />
        </TouchableOpacity>

        <View style={styles.tabs} testID="task-earnings-tabs">
          <TouchableOpacity
            style={[styles.tab, tab === "summary" && styles.tabActive]}
            onPress={() => setTab("summary")}
            testID="task-earnings-tab-summary"
          >
            <Ionicons name="analytics-outline" size={16} color={tab === "summary" ? "#fff" : theme.colors.textSecondary} />
            <Text style={[styles.tabText, tab === "summary" && styles.tabTextActive]}>Résumé</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.tab, tab === "history" && styles.tabActive]}
            onPress={() => setTab("history")}
            testID="task-earnings-tab-history"
          >
            <Ionicons name="time-outline" size={16} color={tab === "history" ? "#fff" : theme.colors.textSecondary} />
            <Text style={[styles.tabText, tab === "history" && styles.tabTextActive]}>Historique</Text>
          </TouchableOpacity>
        </View>

        {tab === "summary" ? (
          <View style={styles.infoCard}>
            <Ionicons name="shield-checkmark-outline" size={20} color={theme.colors.primary} />
            <View style={{ flex: 1 }}>
              <Text style={styles.infoTitle}>Paiement après contrôle</Text>
              <Text style={styles.infoBody}>
                Chaque capture est vérifiée par l’administration. Le montant rejoint votre solde après validation.
              </Text>
            </View>
            <TouchableOpacity
              onPress={() => setTab("history")}
              accessibilityRole="button"
              accessibilityLabel="Ouvrir l’historique des tâches"
              testID="task-earnings-open-history"
            >
              <Ionicons name="chevron-forward" size={20} color={theme.colors.primary} />
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.historySection}>
            <View style={styles.historyHeading}>
              <View>
                <Text style={styles.sectionTitle}>Historique</Text>
                <Text style={styles.sectionSubtitle}>Tâches spéciales envoyées et paiements validés</Text>
              </View>
              <TouchableOpacity
                style={styles.refreshButton}
                onPress={() => void load(true)}
                accessibilityLabel="Actualiser l’historique"
                testID="task-earnings-refresh"
              >
                <Ionicons name="refresh" size={17} color={theme.colors.primary} />
              </TouchableOpacity>
            </View>

            {error ? (
              <View style={styles.errorCard}>
                <Ionicons name="cloud-offline-outline" size={19} color={theme.colors.danger} />
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}
            {loading ? <ActivityIndicator color={theme.colors.primary} style={{ marginVertical: 24 }} /> : null}
            {!loading && !error && (data?.items.length || 0) === 0 ? (
              <View style={styles.emptyCard} testID="task-earnings-empty">
                <View style={styles.emptyIcon}>
                  <Ionicons name="receipt-outline" size={24} color={theme.colors.primary} />
                </View>
                <Text style={styles.emptyTitle}>Aucune tâche spéciale envoyée</Text>
                <Text style={styles.emptyBody}>Vos preuves et les gains approuvés apparaîtront ici.</Text>
              </View>
            ) : null}
            {(data?.items || []).map((item) => {
              const status = STATUS[item.status] || STATUS.pending_admin_review;
              const action = ACTION_LABELS[item.action_type || ""] || "Tâche spéciale";
              return (
                <View key={item.id} style={styles.historyCard} testID={`task-earning-${item.id}`}>
                  <View style={styles.historyIcon}>
                    <Ionicons name="flash-outline" size={19} color={theme.colors.primary} />
                  </View>
                  <View style={styles.historyCopy}>
                    <Text style={styles.historyTitle} numberOfLines={1}>
                      {action}{item.network ? ` · ${item.network}` : ""}
                    </Text>
                    {dateLabel(item.at) ? <Text style={styles.historyDate}>{dateLabel(item.at)}</Text> : null}
                    <View style={[styles.statusPill, { backgroundColor: status.background }]}>
                      <Text style={[styles.statusText, { color: status.color }]}>{status.label}</Text>
                    </View>
                  </View>
                  <Text style={[styles.historyAmount, item.status !== "approved" && styles.unpaidAmount]}>
                    {item.status === "approved"
                      ? `+${money(item.credited)}`
                      : item.status === "rejected"
                        ? money(0)
                        : money(item.amount)}
                  </Text>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>
      <BottomNav />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.background },
  header: { paddingHorizontal: 16, paddingBottom: 16 },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 8 },
  back: {
    width: 40, height: 40, borderRadius: 15,
    backgroundColor: "rgba(255,255,255,0.16)",
    alignItems: "center", justifyContent: "center",
  },
  headerCopy: { flex: 1 },
  eyebrow: { color: "rgba(255,255,255,0.76)", fontSize: 9, fontWeight: "900", letterSpacing: 1 },
  title: { color: theme.colors.textInverse, fontSize: 20, fontWeight: "900", marginTop: 3, letterSpacing: -0.4 },
  subtitle: { color: "rgba(255,255,255,0.84)", fontSize: 11, marginTop: 4 },
  headerIcon: {
    width: 42, height: 42, borderRadius: 15,
    backgroundColor: "rgba(255,255,255,0.14)",
    borderWidth: 1, borderColor: "rgba(255,255,255,0.22)",
    alignItems: "center", justifyContent: "center",
  },
  content: { width: "100%", maxWidth: 760, alignSelf: "center", padding: 16, gap: 13 },
  balanceCard: {
    borderRadius: 22, padding: 18,
    backgroundColor: theme.colors.primaryDark,
    ...theme.shadow.card,
  },
  balanceTop: { flexDirection: "row", alignItems: "center", gap: 11 },
  balanceIcon: {
    width: 42, height: 42, borderRadius: 14,
    backgroundColor: "rgba(255,255,255,0.14)",
    alignItems: "center", justifyContent: "center",
  },
  balanceLabel: { color: "rgba(255,255,255,0.78)", fontSize: 11, fontWeight: "700" },
  balanceValue: { color: "#fff", fontSize: 24, fontWeight: "900", letterSpacing: -0.6, marginTop: 3 },
  totalPill: { paddingHorizontal: 9, paddingVertical: 6, borderRadius: 99, backgroundColor: "rgba(255,255,255,0.13)" },
  totalPillText: { color: "#fff", fontSize: 9, fontWeight: "800" },
  balanceDivider: { height: 1, backgroundColor: "rgba(255,255,255,0.16)", marginVertical: 15 },
  balanceBottom: { flexDirection: "row", alignItems: "center" },
  summaryMetric: { flex: 1 },
  metricNumber: { color: "#fff", fontSize: 16, fontWeight: "900" },
  metricLabel: { color: "rgba(255,255,255,0.7)", fontSize: 10, marginTop: 2 },
  metricDivider: { width: 1, height: 28, backgroundColor: "rgba(255,255,255,0.2)", marginHorizontal: 16 },
  withdrawButton: {
    minHeight: 52, borderRadius: 16, paddingHorizontal: 16,
    backgroundColor: theme.colors.success,
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10,
    ...theme.shadow.button,
  },
  withdrawText: { color: "#fff", fontWeight: "900", fontSize: 13, flex: 1, textAlign: "center" },
  tabs: {
    flexDirection: "row", gap: 6, backgroundColor: theme.colors.surface,
    borderRadius: 16, padding: 5, borderWidth: 1, borderColor: theme.colors.border,
  },
  tab: { flex: 1, minHeight: 40, borderRadius: 12, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  tabActive: { backgroundColor: theme.colors.primary },
  tabText: { color: theme.colors.textSecondary, fontSize: 12, fontWeight: "800" },
  tabTextActive: { color: "#fff" },
  infoCard: {
    flexDirection: "row", alignItems: "center", gap: 11,
    padding: 15, borderRadius: 18, backgroundColor: theme.colors.surface,
    borderWidth: 1, borderColor: theme.colors.border, ...theme.shadow.card,
  },
  infoTitle: { color: theme.colors.textPrimary, fontSize: 13, fontWeight: "900" },
  infoBody: { color: theme.colors.textSecondary, fontSize: 11.5, lineHeight: 17, marginTop: 4 },
  historySection: { gap: 10 },
  historyHeading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 2 },
  sectionTitle: { color: theme.colors.textPrimary, fontSize: 16, fontWeight: "900" },
  sectionSubtitle: { color: theme.colors.textSecondary, fontSize: 11, marginTop: 3 },
  refreshButton: {
    width: 36, height: 36, borderRadius: 12,
    backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border,
    alignItems: "center", justifyContent: "center",
  },
  errorCard: {
    flexDirection: "row", alignItems: "center", gap: 9, padding: 13,
    borderRadius: 14, backgroundColor: theme.colors.dangerBg,
  },
  errorText: { flex: 1, color: theme.colors.danger, fontSize: 12, fontWeight: "700" },
  emptyCard: {
    alignItems: "center", padding: 24, borderRadius: 18,
    borderWidth: 1, borderStyle: "dashed", borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  emptyIcon: {
    width: 48, height: 48, borderRadius: 16, backgroundColor: theme.colors.primaryBg,
    alignItems: "center", justifyContent: "center",
  },
  emptyTitle: { color: theme.colors.textPrimary, fontSize: 13, fontWeight: "900", marginTop: 12 },
  emptyBody: { color: theme.colors.textSecondary, fontSize: 11.5, textAlign: "center", lineHeight: 17, marginTop: 5 },
  historyCard: {
    flexDirection: "row", alignItems: "center", gap: 10,
    backgroundColor: theme.colors.surface, borderRadius: 16, padding: 12,
    borderWidth: 1, borderColor: theme.colors.border, ...theme.shadow.card,
  },
  historyIcon: { width: 38, height: 38, borderRadius: 13, backgroundColor: theme.colors.primaryBg, alignItems: "center", justifyContent: "center" },
  historyCopy: { flex: 1, minWidth: 0 },
  historyTitle: { color: theme.colors.textPrimary, fontSize: 12, fontWeight: "900" },
  historyDate: { color: theme.colors.textMuted, fontSize: 10, marginTop: 3 },
  statusPill: { alignSelf: "flex-start", paddingHorizontal: 7, paddingVertical: 3, borderRadius: 20, marginTop: 5 },
  statusText: { fontSize: 9, fontWeight: "900" },
  historyAmount: { color: theme.colors.success, fontSize: 12, fontWeight: "900", textAlign: "right", maxWidth: 100 },
  unpaidAmount: { color: theme.colors.textSecondary },
});
