import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator, Alert, Modal, Platform, Pressable, ScrollView,
  StyleSheet, Text, TouchableOpacity, View,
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

type SalaryPeriod = {
  period_key: string;
  label: string;
  sales_count: number;
  amount: number;
  status: "current" | "available" | "paid";
  can_verify: boolean;
  verified_at?: string | null;
  credited_at?: string | null;
  transaction_ref?: string | null;
};
type SalaryOverview = {
  enabled: boolean;
  unit_amount: number;
  current_period: SalaryPeriod;
  periods: SalaryPeriod[];
};
type SalarySale = {
  date: string | null;
  reference: string;
  product: string;
  amount: number;
};
type SalarySales = {
  period_key: string;
  label: string;
  sales_count: number;
  amount: number;
  items: SalarySale[];
};

export default function PromoterSalaryScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const { t } = useI18n();
  const bottomNavPadding = useBottomNavContentPadding();
  const [overview, setOverview] = useState<SalaryOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyPeriod, setBusyPeriod] = useState<string | null>(null);
  const [salesPeriod, setSalesPeriod] = useState<string | null>(null);
  const [sales, setSales] = useState<SalarySales | null>(null);
  const [salesLoading, setSalesLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (user && !user.promoter_salary_enabled) {
      router.replace("/(app)/dashboard" as any);
    }
  }, [user?.id, user?.promoter_salary_enabled, router]);

  const load = useCallback(async (quiet = false) => {
    if (!user?.promoter_salary_enabled) return;
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError("");
    try {
      const data = await api.get<SalaryOverview>("/promoter-salary");
      setOverview(data);
    } catch (e: any) {
      setError(e?.detail || t("salary.error"));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.promoter_salary_enabled, t]);

  useEffect(() => { void load(); }, [load]);

  const openSales = async (periodKey: string) => {
    setSalesPeriod(periodKey);
    setSales(null);
    setSalesLoading(true);
    try {
      setSales(await api.get<SalarySales>(
        `/promoter-salary/periods/${encodeURIComponent(periodKey)}/sales`,
      ));
    } catch (e: any) {
      setSalesPeriod(null);
      Alert.alert("Erreur", e?.detail || t("salary.error"));
    } finally {
      setSalesLoading(false);
    }
  };

  const verify = async (periodKey: string) => {
    setBusyPeriod(periodKey);
    try {
      const result = await api.post<{ already_paid?: boolean }>(
        `/promoter-salary/periods/${encodeURIComponent(periodKey)}/verify`,
        {},
      );
      setSalesPeriod(null);
      await load(true);
      const message = result.already_paid
        ? t("salary.already_paid")
        : t("salary.verify_success");
      if (typeof window !== "undefined") window.alert(message);
      else Alert.alert(t("salary.title"), message);
    } catch (e: any) {
      const message = e?.detail || t("salary.error");
      if (typeof window !== "undefined") window.alert(message);
      else Alert.alert("Erreur", message);
      await load(true);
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

  const statusText = (status: SalaryPeriod["status"]) =>
    status === "paid" ? t("salary.status_paid")
      : status === "available" ? t("salary.status_available")
        : t("salary.status_current");
  const statusColor = (status: SalaryPeriod["status"]) =>
    status === "paid" ? theme.colors.success
      : status === "available" ? theme.colors.warning
        : theme.colors.info;

  if (loading || !user?.promoter_salary_enabled) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator color={theme.colors.primary} />
      </View>
    );
  }

  const current = overview?.current_period;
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
              testID="salary-back"
            >
              <Ionicons name="chevron-back" size={22} color={theme.colors.textInverse} />
            </TouchableOpacity>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>{t("salary.title")}</Text>
              <Text style={styles.subtitle}>{t("salary.subtitle")}</Text>
            </View>
            <TouchableOpacity
              onPress={() => router.push("/(app)/salary-history" as any)}
              style={styles.headerAction}
              accessibilityRole="button"
              accessibilityLabel={t("salary.history")}
              testID="salary-open-history"
            >
              <Ionicons name="time-outline" size={20} color={theme.colors.textInverse} />
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      </LinearGradient>

      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: bottomNavPadding }]}
        showsVerticalScrollIndicator={false}
        testID="salary-page"
      >
        {error ? (
          <TouchableOpacity style={styles.errorCard} onPress={() => load()} testID="salary-error-retry">
            <Ionicons name="alert-circle-outline" size={20} color={theme.colors.danger} />
            <Text style={styles.errorText}>{error}</Text>
          </TouchableOpacity>
        ) : null}
        {current ? (
          <View style={styles.hero} testID="salary-current-summary">
            <View style={styles.heroTop}>
              <View>
                <Text style={styles.heroEyebrow}>{t("salary.current_period")}</Text>
                <Text style={styles.heroMonth}>{current.label}</Text>
              </View>
              <View style={[styles.statusPill, { backgroundColor: `${statusColor(current.status)}20` }]}>
                <View style={[styles.statusDot, { backgroundColor: statusColor(current.status) }]} />
                <Text style={[styles.statusPillText, { color: statusColor(current.status) }]}>
                  {statusText(current.status)}
                </Text>
              </View>
            </View>
            <Text style={styles.heroAmount}>{formatFCFA(current.amount)}</Text>
            <Text style={styles.heroLabel}>{t("salary.estimate")}</Text>
            <View style={styles.heroDivider} />
            <View style={styles.heroStats}>
              <Stat label={t("salary.eligible_sales")} value={String(current.sales_count)} />
              <Stat label={t("salary.unit")} value={formatFCFA(overview?.unit_amount || 150)} />
            </View>
            <Text style={styles.estimateNotice}>{t("salary.period_status")}: {statusText(current.status)}</Text>
          </View>
        ) : null}

        <View style={styles.sectionHead}>
          <Text style={styles.sectionTitle}>{t("salary.periods")}</Text>
          <TouchableOpacity
            onPress={() => load(true)}
            disabled={refreshing}
            style={styles.refresh}
            accessibilityLabel={t("common.refresh")}
            testID="salary-refresh"
          >
            <Ionicons name="refresh-outline" size={19} color={theme.colors.primary} />
          </TouchableOpacity>
        </View>

        {overview?.periods.length ? overview.periods.map((period) => (
          <View key={period.period_key} style={styles.periodCard} testID={`salary-period-${period.period_key}`}>
            <View style={styles.periodTop}>
              <View style={{ flex: 1 }}>
                <Text style={styles.periodTitle}>{period.label}</Text>
                <Text style={styles.periodMeta}>
                  {period.sales_count} · {t("salary.eligible_sales").toLowerCase()}
                </Text>
              </View>
              <View style={{ alignItems: "flex-end" }}>
                <Text style={styles.periodAmount}>{formatFCFA(period.amount)}</Text>
                <Text style={[styles.periodStatus, { color: statusColor(period.status) }]}>
                  {statusText(period.status)}
                </Text>
              </View>
            </View>
            <View style={styles.periodActions}>
              <TouchableOpacity
                onPress={() => openSales(period.period_key)}
                style={styles.detailsButton}
                testID={`salary-view-sales-${period.period_key}`}
              >
                <Ionicons name="list-outline" size={17} color={theme.colors.primary} />
                <Text style={styles.detailsButtonText}>{t("salary.view_sales")}</Text>
              </TouchableOpacity>
              {period.can_verify ? (
                <TouchableOpacity
                  onPress={() => askVerify(period.period_key)}
                  disabled={busyPeriod === period.period_key}
                  style={styles.verifyButton}
                  testID={`salary-verify-${period.period_key}`}
                >
                  {busyPeriod === period.period_key
                    ? <ActivityIndicator size="small" color={theme.colors.textInverse} />
                    : <Ionicons name="checkmark-circle-outline" size={17} color={theme.colors.textInverse} />}
                  <Text style={styles.verifyButtonText}>
                    {busyPeriod === period.period_key ? t("salary.loading") : t("salary.verify")}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        )) : (
          <View style={styles.empty}>
            <Ionicons name="receipt-outline" size={28} color={theme.colors.textMuted} />
            <Text style={styles.emptyText}>{t("salary.empty_periods")}</Text>
          </View>
        )}
      </ScrollView>
      <BottomNav />

      <Modal
        visible={!!salesPeriod}
        transparent
        animationType="slide"
        onRequestClose={() => setSalesPeriod(null)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setSalesPeriod(null)}>
          <Pressable style={styles.salesSheet} onPress={() => {}}>
            <View style={styles.sheetHandle} />
            <View style={styles.sheetHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.sheetTitle}>{t("salary.sales_details")}</Text>
                <Text style={styles.sheetSubtitle}>{sales?.label || salesPeriod}</Text>
              </View>
              <TouchableOpacity onPress={() => setSalesPeriod(null)} testID="salary-sales-close">
                <Ionicons name="close" size={23} color={theme.colors.textSecondary} />
              </TouchableOpacity>
            </View>
            {salesLoading ? (
              <ActivityIndicator color={theme.colors.primary} style={{ marginVertical: 28 }} />
            ) : !sales?.items.length ? (
              <Text style={styles.emptyText}>{t("salary.empty_sales")}</Text>
            ) : (
              <ScrollView style={{ maxHeight: 440 }} contentContainerStyle={{ paddingBottom: 20 }}>
                {sales.items.map((sale, index) => (
                  <View key={`${sale.reference}-${index}`} style={styles.saleRow} testID={`salary-sale-${index}`}>
                    <View style={styles.saleIcon}>
                      <Ionicons name="flash-outline" size={18} color={theme.colors.brandGold} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.saleProduct}>{t("salary.product")}</Text>
                      <Text style={styles.saleMeta}>{formatDateTime(sale.date || undefined)}</Text>
                      <Text style={styles.saleRef} numberOfLines={1}>
                        {t("salary.payment_ref")}: {sale.reference}
                      </Text>
                    </View>
                    <Text style={styles.saleAmount}>{formatFCFA(sale.amount)}</Text>
                  </View>
                ))}
              </ScrollView>
            )}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={styles.statValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background },
  loading: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.background },
  header: { paddingHorizontal: 16, paddingBottom: 14 },
  headerRow: {
    flexDirection: "row", alignItems: "center", gap: 12,
    paddingTop: Platform.OS === "web" ? 67 : 6,
  },
  back: {
    width: 38, height: 38, borderRadius: 19, backgroundColor: "rgba(255,255,255,0.15)",
    alignItems: "center", justifyContent: "center",
  },
  headerAction: {
    width: 38, height: 38, borderRadius: 19, backgroundColor: "rgba(255,255,255,0.15)",
    alignItems: "center", justifyContent: "center",
  },
  title: { color: theme.colors.textInverse, fontSize: 19, fontWeight: "800" },
  subtitle: { color: "#D6E2FF", fontSize: 11, marginTop: 3 },
  content: { padding: 16, gap: 12 },
  hero: {
    padding: 20, borderRadius: 22, backgroundColor: theme.colors.surface,
    borderWidth: 1, borderColor: theme.colors.border, ...theme.shadow.card,
  },
  heroTop: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 10 },
  heroEyebrow: { color: theme.colors.textSecondary, fontSize: 12, fontWeight: "700" },
  heroMonth: { color: theme.colors.textPrimary, fontSize: 19, fontWeight: "800", marginTop: 4 },
  statusPill: { flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 6 },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  statusPillText: { fontSize: 10, fontWeight: "800" },
  heroAmount: { color: theme.colors.primaryDark, fontSize: 34, fontWeight: "900", marginTop: 22, letterSpacing: -0.8 },
  heroLabel: { color: theme.colors.textSecondary, fontSize: 12, fontWeight: "700" },
  heroDivider: { height: 1, backgroundColor: theme.colors.border, marginVertical: 16 },
  heroStats: { flexDirection: "row", gap: 18 },
  stat: { flex: 1 },
  statLabel: { color: theme.colors.textSecondary, fontSize: 11, fontWeight: "600" },
  statValue: { color: theme.colors.textPrimary, fontSize: 15, fontWeight: "800", marginTop: 5 },
  estimateNotice: { color: theme.colors.textMuted, fontSize: 10, marginTop: 16 },
  sectionHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 4 },
  sectionTitle: { color: theme.colors.textPrimary, fontSize: 15, fontWeight: "800" },
  refresh: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  periodCard: {
    padding: 15, borderRadius: 17, backgroundColor: theme.colors.surface,
    borderWidth: 1, borderColor: theme.colors.border, ...theme.shadow.card,
  },
  periodTop: { flexDirection: "row", alignItems: "center", gap: 12 },
  periodTitle: { color: theme.colors.textPrimary, fontSize: 14, fontWeight: "800" },
  periodMeta: { color: theme.colors.textSecondary, fontSize: 11, marginTop: 5 },
  periodAmount: { color: theme.colors.textPrimary, fontSize: 14, fontWeight: "800" },
  periodStatus: { fontSize: 10, fontWeight: "700", marginTop: 4 },
  periodActions: { flexDirection: "row", gap: 9, marginTop: 13, flexWrap: "wrap" },
  detailsButton: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    minHeight: 38, paddingHorizontal: 12, borderRadius: 11, borderWidth: 1,
    borderColor: theme.colors.borderStrong, backgroundColor: theme.colors.surface,
  },
  detailsButtonText: { color: theme.colors.primary, fontSize: 11, fontWeight: "700" },
  verifyButton: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    minHeight: 38, paddingHorizontal: 13, borderRadius: 11, backgroundColor: theme.colors.primary,
  },
  verifyButtonText: { color: theme.colors.textInverse, fontSize: 11, fontWeight: "800" },
  empty: {
    minHeight: 116, alignItems: "center", justifyContent: "center", gap: 9,
    backgroundColor: theme.colors.surface, borderRadius: 17, borderWidth: 1, borderColor: theme.colors.border,
  },
  emptyText: { color: theme.colors.textSecondary, fontSize: 12, textAlign: "center", padding: 12 },
  errorCard: {
    flexDirection: "row", alignItems: "center", gap: 8, padding: 12,
    borderRadius: 12, backgroundColor: theme.colors.dangerBg,
  },
  errorText: { color: theme.colors.danger, fontSize: 12, flex: 1 },
  modalBackdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(7,18,39,0.44)" },
  salesSheet: {
    maxHeight: "78%", paddingHorizontal: 18, paddingTop: 10, paddingBottom: 24,
    borderTopLeftRadius: 24, borderTopRightRadius: 24, backgroundColor: theme.colors.surface,
  },
  sheetHandle: { width: 38, height: 4, borderRadius: 3, backgroundColor: theme.colors.borderStrong, alignSelf: "center", marginBottom: 16 },
  sheetHeader: { flexDirection: "row", alignItems: "center", marginBottom: 12 },
  sheetTitle: { color: theme.colors.textPrimary, fontSize: 17, fontWeight: "800" },
  sheetSubtitle: { color: theme.colors.textSecondary, fontSize: 11, marginTop: 3 },
  saleRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  saleIcon: { width: 34, height: 34, borderRadius: 17, backgroundColor: theme.colors.warningBg, alignItems: "center", justifyContent: "center" },
  saleProduct: { color: theme.colors.textPrimary, fontSize: 11, fontWeight: "700" },
  saleMeta: { color: theme.colors.textSecondary, fontSize: 10, marginTop: 3 },
  saleRef: { color: theme.colors.textMuted, fontSize: 9, marginTop: 3, maxWidth: 210 },
  saleAmount: { color: theme.colors.primaryDark, fontSize: 11, fontWeight: "800" },
});
