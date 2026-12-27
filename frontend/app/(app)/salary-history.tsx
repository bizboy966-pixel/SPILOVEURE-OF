import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator, Alert, Platform, ScrollView, StyleSheet, Text,
  TouchableOpacity, View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";

import { api } from "@/src/api";
import { useAuth } from "@/src/auth";
import { BottomNav } from "@/src/components/BottomNav";
import { useBottomNavContentPadding } from "@/src/components/BottomNavClearance";
import { useI18n } from "@/src/i18n";
import { theme } from "@/src/theme";
import { formatDateTime, formatFCFA } from "@/src/utils/format";

type SalaryHistoryItem = {
  period_key: string;
  label: string;
  sales_count: number;
  minimum_referrals: number;
  unit_amount_xof: number;
  amount: number;
  status: "paid" | "available" | "not_eligible";
  can_verify: boolean;
  verified_at?: string | null;
  credited_at?: string | null;
  transaction_ref?: string | null;
};

type SalaryHistoryPage = {
  items: SalaryHistoryItem[];
  has_more: boolean;
  next_before: string | null;
};

export default function PromoterSalaryHistoryScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const { t } = useI18n();
  const bottomNavPadding = useBottomNavContentPadding();
  const [items, setItems] = useState<SalaryHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [busyPeriod, setBusyPeriod] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (user && !user.promoter_salary_enabled) router.replace("/(app)/dashboard" as any);
  }, [user?.id, user?.promoter_salary_enabled, router]);

  const load = useCallback(async () => {
    if (!user?.promoter_salary_enabled) return;
    setLoading(true);
    setError("");
    try {
      const page = await api.get<SalaryHistoryPage>("/promoter-salary/history?limit=12");
      setItems(page.items);
      setHasMore(page.has_more);
      setNextBefore(page.next_before);
    } catch (e: any) {
      setError(e?.detail || t("salary.error"));
    } finally {
      setLoading(false);
    }
  }, [user?.promoter_salary_enabled, t]);

  useEffect(() => { void load(); }, [load]);

  const loadEarlier = async () => {
    if (!user?.promoter_salary_enabled || !hasMore || !nextBefore || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const cursor = encodeURIComponent(nextBefore);
      const page = await api.get<SalaryHistoryPage>(
        `/promoter-salary/history?limit=12&before=${cursor}`,
      );
      setItems((current) => [...current, ...page.items]);
      setHasMore(page.has_more);
      setNextBefore(page.next_before);
    } catch (e: any) {
      setError(e?.detail || t("salary.error"));
    } finally {
      setLoadingMore(false);
    }
  };

  const verify = async (periodKey: string) => {
    setBusyPeriod(periodKey);
    try {
      const result = await api.post<{
        already_paid?: boolean;
        amount: number;
        sales_count: number;
        transaction_ref?: string;
        credited_at?: string;
      }>(`/promoter-salary/periods/${encodeURIComponent(periodKey)}/verify`, {});
      setItems((current) => current.map((item) => item.period_key === periodKey
        ? {
            ...item,
            status: "paid",
            can_verify: false,
            amount: result.amount,
            sales_count: result.sales_count,
            transaction_ref: result.transaction_ref || item.transaction_ref,
            verified_at: result.credited_at || new Date().toISOString(),
            credited_at: result.credited_at || new Date().toISOString(),
          }
        : item));
      const message = result.already_paid
        ? t("salary.already_paid")
        : t("salary.verify_success");
      if (typeof window !== "undefined") window.alert(message);
      else Alert.alert(t("salary.title"), message);
    } catch (e: any) {
      const message = e?.detail || t("salary.error");
      if (typeof window !== "undefined") window.alert(message);
      else Alert.alert(t("salary.title"), message);
    } finally {
      setBusyPeriod(null);
    }
  };

  const askVerify = (periodKey: string) => {
    const run = () => { void verify(periodKey); };
    if (Platform.OS === "web" && typeof window !== "undefined") {
      if (window.confirm(`${t("salary.confirm_title")}\n\n${t("salary.confirm_body")}`)) run();
      return;
    }
    Alert.alert(t("salary.confirm_title"), t("salary.confirm_body"), [
      { text: t("salary.cancel"), style: "cancel" },
      { text: t("salary.confirm"), onPress: run },
    ]);
  };

  const statusText = (status: SalaryHistoryItem["status"]) =>
    status === "paid" ? t("salary.status_paid")
      : status === "available" ? t("salary.status_available")
        : t("salary.status_not_eligible");
  const statusColor = (status: SalaryHistoryItem["status"]) =>
    status === "paid" ? theme.colors.success
      : status === "available" ? theme.colors.warning
        : theme.colors.textMuted;
  const neededSalesText = (count: number) =>
    count === 1 ? t("salary.one_sale_needed") : t("salary.sales_needed", { count });

  return (
    <View style={styles.container}>
      <LinearGradient colors={theme.colors.primaryGradient} style={styles.header}>
        <SafeAreaView edges={["top"]}>
          <View style={styles.headerRow}>
            <TouchableOpacity
              onPress={() => router.back()}
              style={styles.back}
              accessibilityRole="button"
              accessibilityLabel={t("salary.back")}
              testID="salary-history-back"
            >
              <Ionicons name="chevron-back" size={22} color={theme.colors.textInverse} />
            </TouchableOpacity>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>{t("salary.history")}</Text>
              <Text style={styles.subtitle}>{t("salary.title")}</Text>
            </View>
            <TouchableOpacity
              onPress={() => load()}
              style={styles.refresh}
              disabled={loading}
              accessibilityLabel={t("common.refresh")}
              testID="salary-history-refresh"
            >
              {loading
                ? <ActivityIndicator size="small" color={theme.colors.textInverse} />
                : <Ionicons name="refresh-outline" size={20} color={theme.colors.textInverse} />}
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      </LinearGradient>

      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: bottomNavPadding }]}
        showsVerticalScrollIndicator={false}
        testID="salary-history-page"
      >
        {error ? (
          <TouchableOpacity style={styles.errorCard} onPress={() => load()} testID="salary-history-retry">
            <Ionicons name="alert-circle-outline" size={20} color={theme.colors.danger} />
            <Text style={styles.errorText}>{error}</Text>
          </TouchableOpacity>
        ) : null}

        {loading ? (
          <View style={styles.loadingCard}>
            <ActivityIndicator color={theme.colors.primary} />
            <Text style={styles.loadingText}>{t("salary.loading_overview")}</Text>
          </View>
        ) : items.length ? items.map((item) => (
          <View key={item.period_key} style={styles.periodCard} testID={`salary-history-${item.period_key}`}>
            <View style={styles.rowTop}>
              <View style={styles.monthIcon}>
                <Ionicons name="calendar-outline" size={19} color={theme.colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.month}>{item.label}</Text>
                <Text style={styles.meta}>
                  {item.sales_count} / {item.minimum_referrals} · {t("salary.direct_sales_plural").toLowerCase()}
                </Text>
              </View>
              <View style={[styles.statusPill, { backgroundColor: `${statusColor(item.status)}18` }]}>
                <View style={[styles.statusDot, { backgroundColor: statusColor(item.status) }]} />
                <Text style={[styles.statusText, { color: statusColor(item.status) }]}>
                  {statusText(item.status)}
                </Text>
              </View>
            </View>

            <Text style={styles.amount}>{formatFCFA(item.amount)}</Text>
            {item.status === "not_eligible" ? (
              <Text style={styles.notice}>
                {neededSalesText(Math.max(0, item.minimum_referrals - item.sales_count))}
              </Text>
            ) : null}
            {item.can_verify ? (
              <TouchableOpacity
                style={styles.verifyButton}
                onPress={() => askVerify(item.period_key)}
                disabled={busyPeriod === item.period_key}
                accessibilityRole="button"
                testID={`salary-history-verify-${item.period_key}`}
              >
                {busyPeriod === item.period_key
                  ? <ActivityIndicator size="small" color={theme.colors.textInverse} />
                  : <Ionicons name="checkmark-circle-outline" size={18} color={theme.colors.textInverse} />}
                <Text style={styles.verifyButtonText}>
                  {busyPeriod === item.period_key ? t("salary.loading") : t("salary.verify")}
                </Text>
              </TouchableOpacity>
            ) : null}

            {item.status === "paid" ? (
              <>
                <View style={styles.divider} />
                <InfoRow label={t("salary.verified_on")} value={formatDateTime(item.verified_at || undefined)} />
                <InfoRow label={t("salary.credited_on")} value={formatDateTime(item.credited_at || undefined)} />
                <InfoRow label={t("salary.transaction_ref")} value={item.transaction_ref || "—"} />
              </>
            ) : null}
          </View>
        )) : !error ? (
          <View style={styles.empty}>
            <Ionicons name="receipt-outline" size={30} color={theme.colors.textMuted} />
            <Text style={styles.emptyText}>{t("salary.history_empty")}</Text>
          </View>
        ) : null}

        {hasMore ? (
          <TouchableOpacity
            style={styles.loadMore}
            onPress={() => void loadEarlier()}
            disabled={loadingMore}
            accessibilityRole="button"
            testID="salary-history-load-more"
          >
            {loadingMore
              ? <ActivityIndicator size="small" color={theme.colors.primary} />
              : <Ionicons name="chevron-down" size={18} color={theme.colors.primary} />}
            <Text style={styles.loadMoreText}>
              {loadingMore ? t("salary.loading") : t("salary.history_earlier")}
            </Text>
          </TouchableOpacity>
        ) : null}
      </ScrollView>
      <BottomNav />
    </View>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue} numberOfLines={1}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background },
  header: { paddingHorizontal: 16, paddingBottom: 14 },
  headerRow: {
    flexDirection: "row", alignItems: "center", gap: 12,
    paddingTop: Platform.OS === "web" ? 67 : 6,
  },
  back: {
    width: 38, height: 38, borderRadius: 19, backgroundColor: "rgba(255,255,255,0.15)",
    alignItems: "center", justifyContent: "center",
  },
  refresh: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
  title: { color: theme.colors.textInverse, fontSize: 19, fontWeight: "800" },
  subtitle: { color: "#D6E2FF", fontSize: 11, marginTop: 3 },
  content: { padding: 16, gap: 12 },
  loadingCard: {
    minHeight: 112, alignItems: "center", justifyContent: "center", gap: 9,
    backgroundColor: theme.colors.surface, borderRadius: 17,
    borderWidth: 1, borderColor: theme.colors.border,
  },
  loadingText: { color: theme.colors.textSecondary, fontSize: 12 },
  periodCard: {
    padding: 16, borderRadius: 17, backgroundColor: theme.colors.surface,
    borderWidth: 1, borderColor: theme.colors.border, ...theme.shadow.card,
  },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 10 },
  monthIcon: {
    width: 37, height: 37, borderRadius: 12, backgroundColor: theme.colors.primaryBg,
    alignItems: "center", justifyContent: "center",
  },
  month: { color: theme.colors.textPrimary, fontSize: 14, fontWeight: "800" },
  meta: { color: theme.colors.textSecondary, fontSize: 11, marginTop: 4 },
  statusPill: { flexDirection: "row", alignItems: "center", gap: 5, borderRadius: 14, paddingHorizontal: 9, paddingVertical: 5 },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  statusText: { fontSize: 10, fontWeight: "800" },
  amount: { color: theme.colors.primaryDark, fontSize: 24, fontWeight: "900", marginTop: 16 },
  notice: { color: theme.colors.textSecondary, fontSize: 11, lineHeight: 16, marginTop: 7 },
  verifyButton: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7,
    minHeight: 42, paddingHorizontal: 14, borderRadius: 11,
    backgroundColor: theme.colors.primary, marginTop: 12,
  },
  verifyButtonText: { color: theme.colors.textInverse, fontSize: 12, fontWeight: "800" },
  divider: { height: 1, backgroundColor: theme.colors.border, marginVertical: 12 },
  infoRow: { flexDirection: "row", justifyContent: "space-between", gap: 12, paddingVertical: 5 },
  infoLabel: { color: theme.colors.textSecondary, fontSize: 10, flex: 1 },
  infoValue: { color: theme.colors.textPrimary, fontSize: 10, fontWeight: "700", flex: 1.25, textAlign: "right" },
  loadMore: {
    minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    borderRadius: 12, borderWidth: 1, borderColor: theme.colors.borderStrong,
    backgroundColor: theme.colors.surface,
  },
  loadMoreText: { color: theme.colors.primary, fontSize: 12, fontWeight: "800" },
  empty: {
    minHeight: 140, alignItems: "center", justifyContent: "center", gap: 9,
    backgroundColor: theme.colors.surface, borderRadius: 17,
    borderWidth: 1, borderColor: theme.colors.border,
  },
  emptyText: { color: theme.colors.textSecondary, fontSize: 12, textAlign: "center", paddingHorizontal: 18 },
  errorCard: {
    flexDirection: "row", alignItems: "center", gap: 8, padding: 12,
    borderRadius: 12, backgroundColor: theme.colors.dangerBg,
  },
  errorText: { color: theme.colors.danger, fontSize: 12, flex: 1 },
});
