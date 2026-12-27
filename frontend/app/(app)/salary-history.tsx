import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity, View, Platform,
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

type SalaryPayment = {
  period_key: string;
  label: string;
  sales_count: number;
  amount: number;
  verified_at?: string | null;
  credited_at?: string | null;
  transaction_ref?: string | null;
  status: "paid";
};

export default function PromoterSalaryHistoryScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const { t } = useI18n();
  const bottomNavPadding = useBottomNavContentPadding();
  const [items, setItems] = useState<SalaryPayment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    if (user && !user.promoter_salary_enabled) router.replace("/(app)/dashboard" as any);
  }, [user?.id, user?.promoter_salary_enabled, router]);

  const load = useCallback(async () => {
    if (!user?.promoter_salary_enabled) return;
    setLoading(true);
    setError("");
    try {
      setItems(await api.get<SalaryPayment[]>("/promoter-salary/history"));
    } catch (e: any) {
      setError(e?.detail || t("salary.error"));
    } finally {
      setLoading(false);
    }
  }, [user?.promoter_salary_enabled, t]);

  useEffect(() => { void load(); }, [load]);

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
            <TouchableOpacity onPress={() => load()} style={styles.refresh} testID="salary-history-refresh">
              <Ionicons name="refresh-outline" size={20} color={theme.colors.textInverse} />
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      </LinearGradient>

      {loading ? (
        <View style={styles.center}><ActivityIndicator color={theme.colors.primary} /></View>
      ) : (
        <ScrollView contentContainerStyle={[styles.content, { paddingBottom: bottomNavPadding }]} testID="salary-history-page">
          {error ? (
            <TouchableOpacity style={styles.errorCard} onPress={load} testID="salary-history-retry">
              <Ionicons name="alert-circle-outline" size={20} color={theme.colors.danger} />
              <Text style={styles.errorText}>{error}</Text>
            </TouchableOpacity>
          ) : null}
          {items.length ? items.map((item) => (
            <View key={item.period_key} style={styles.paymentCard} testID={`salary-history-${item.period_key}`}>
              <View style={styles.rowTop}>
                <View style={styles.monthIcon}>
                  <Ionicons name="calendar-outline" size={19} color={theme.colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.month}>{item.label}</Text>
                  <Text style={styles.meta}>{item.sales_count} · {t("salary.eligible_sales").toLowerCase()}</Text>
                </View>
                <View style={styles.paidPill}>
                  <View style={styles.paidDot} />
                  <Text style={styles.paidText}>{t("salary.status_paid")}</Text>
                </View>
              </View>
              <Text style={styles.amount}>{formatFCFA(item.amount)}</Text>
              <View style={styles.divider} />
              <InfoRow label={t("salary.verified_on")} value={formatDateTime(item.verified_at || undefined)} />
              <InfoRow label={t("salary.credited_on")} value={formatDateTime(item.credited_at || undefined)} />
              <InfoRow label={t("salary.transaction_ref")} value={item.transaction_ref || "—"} />
            </View>
          )) : (
            <View style={styles.empty}>
              <Ionicons name="receipt-outline" size={30} color={theme.colors.textMuted} />
              <Text style={styles.emptyText}>{t("salary.history_empty")}</Text>
            </View>
          )}
        </ScrollView>
      )}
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
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  content: { padding: 16, gap: 12 },
  paymentCard: {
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
  paidPill: { flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: theme.colors.successBg, borderRadius: 14, paddingHorizontal: 9, paddingVertical: 5 },
  paidDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.success },
  paidText: { color: theme.colors.success, fontSize: 10, fontWeight: "800" },
  amount: { color: theme.colors.primaryDark, fontSize: 24, fontWeight: "900", marginTop: 16 },
  divider: { height: 1, backgroundColor: theme.colors.border, marginVertical: 12 },
  infoRow: { flexDirection: "row", justifyContent: "space-between", gap: 12, paddingVertical: 5 },
  infoLabel: { color: theme.colors.textSecondary, fontSize: 10, flex: 1 },
  infoValue: { color: theme.colors.textPrimary, fontSize: 10, fontWeight: "700", flex: 1.25, textAlign: "right" },
  empty: {
    minHeight: 140, alignItems: "center", justifyContent: "center", gap: 9,
    backgroundColor: theme.colors.surface, borderRadius: 17,
    borderWidth: 1, borderColor: theme.colors.border,
  },
  emptyText: { color: theme.colors.textSecondary, fontSize: 12, textAlign: "center", paddingHorizontal: 18 },
  errorCard: { flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderRadius: 12, backgroundColor: theme.colors.dangerBg },
  errorText: { color: theme.colors.danger, fontSize: 12, flex: 1 },
});
