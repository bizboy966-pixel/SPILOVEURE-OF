import { openWithdrawal } from "@/src/openWithdrawal";
import { openAdminConsole } from "@/src/adminConsoleHost";
import React, { useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, TouchableOpacity } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { theme } from "@/src/theme";
import { useAuth } from "@/src/auth";
import { useI18n } from "@/src/i18n";
import { AdminTwoFactorGate } from "@/src/components/admin/AdminTwoFactorGate";
import { api, peek, setAdminStepUpToken } from "@/src/api";
import { formatAssetAmount, formatFCFA } from "@/src/utils/format";

function accountBalances(user: any) {
  const codes = user?.wallet_asset_codes || {};
  return {
    wallet_deposit_balance: user?.wallet_deposit_balance,
    balance_profit: user?.balance_profit,
    balance_crypto: user?.balance_crypto,
    wallet_balances: Object.fromEntries(
      Object.entries(user?.wallet_balances || {}).map(
        ([key, value]) => [codes[key] || key.replace(/_/g, "."), value],
      ),
    ),
  };
}

export function SideMenu({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { user, signOut, refresh } = useAuth();
  const { t } = useI18n();
  const router = useRouter();
  const isPending = user?.role !== "admin" && user?.status === "pending" && Number(user?.max_level ?? 0) === 0;
  const [adminGateOpen, setAdminGateOpen] = useState(false);
  const [dashboard, setPortfolio] = useState<any>(() => peek("/dashboard"));
  // /auth/me already carries the account's balances: show them at once and let
  // /dashboard complete them (currency catalogue) when it answers.
  const portfolio = dashboard ?? accountBalances(user);
  const [selectedAsset, setSelectedAsset] = useState("XOF");
  const [assetSelectorOpen, setAssetSelectorOpen] = useState(false);
  const levelTaps = useRef(0);
  const levelTapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!visible) return;
    void refresh();
    if (!isPending) return;
    let mounted = true;
    api.get<any>("/dashboard")
      .then((result) => { if (mounted) setPortfolio(result); })
      .catch(() => {});
    return () => { mounted = false; };
  }, [visible, refresh, isPending]);

  const currencyOptions = (() => {
    const balances = portfolio?.wallet_balances || {};
    const options = [
      { asset_code: "XOF", balance: Number(portfolio?.wallet_deposit_balance || 0) },
      ...Object.entries(balances).map(([asset_code, balance]) => ({
        asset_code, balance: Number(balance) || 0,
      })),
    ];
    if (!options.some((item) => item.asset_code === "XAF")) {
      options.push({ asset_code: "XAF", balance: 0 });
    }
    return options.filter((item, index, all) =>
      all.findIndex((other) => other.asset_code === item.asset_code) === index,
    );
  })();
  const selectedBalance = currencyOptions.find((item) => item.asset_code === selectedAsset)
    || currencyOptions[0];

  const openAdminGate = () => {
    if (user?.role !== "admin") return;
    if (levelTapTimer.current) clearTimeout(levelTapTimer.current);
    levelTaps.current = 0;
    onClose();
    // On the web the panel opens at its own address, like chat and withdrawal;
    // the code is asked there. The app and test addresses stay in this page.
    if (Platform.OS === "web" && typeof window !== "undefined"
      && process.env.EXPO_PUBLIC_CAPACITOR_NATIVE !== "1"
      && /^(www\.)?spiloveure\.org$/.test(window.location.hostname)) {
      openAdminConsole();
      return;
    }
    setAdminGateOpen(true);
  };

  const onLevelPress = () => {
    if (user?.role !== "admin") return;
    if (levelTapTimer.current) clearTimeout(levelTapTimer.current);
    levelTaps.current += 1;
    if (levelTaps.current >= 4) {
      openAdminGate();
      return;
    }
    levelTapTimer.current = setTimeout(() => {
      levelTaps.current = 0;
      levelTapTimer.current = null;
    }, 2200);
  };

  React.useEffect(() => () => {
    if (levelTapTimer.current) clearTimeout(levelTapTimer.current);
  }, []);

  const go = (path: any) => {
    onClose();
    setTimeout(() => path === "/(app)/withdrawal" ? openWithdrawal(router) : router.push(path), 50);
  };

  const refreshPage = () => {
    onClose();
    if (typeof window !== "undefined" && window.location) {
      window.location.reload();
    } else {
      // On native: re-push current route to force a refresh
      setTimeout(() => router.replace("/(app)/services"), 50);
    }
  };

  const items: { icon: keyof typeof Ionicons.glyphMap; label: string; path: string; testID: string; color: string }[] = isPending
    ? [{
        icon: "cash-outline",
        label: "menu.task_earnings",
        path: "/(app)/task-earnings",
        testID: "menu-task-earnings",
        color: theme.colors.success,
      }]
    : [
    { icon: "home", label: "menu.dashboard", path: "/(app)/dashboard", testID: "menu-dashboard", color: "#3B82F6" },
    ...(user?.promoter_salary_enabled ? [{
      icon: "cash-outline" as const,
      label: "nav.salary",
      path: "/(app)/salary",
      testID: "menu-promoter-salary",
      color: theme.colors.brandGold,
    }] : []),
    { icon: "list", label: "menu.team_details", path: "/(app)/team-details", testID: "menu-team-details", color: theme.colors.warning },
    { icon: "person", label: "menu.profile", path: "/(app)/profile", testID: "menu-profile", color: "#0EA5E9" },
    { icon: "wallet", label: "menu.withdrawal_wallet", path: "/(app)/wallet", testID: "menu-wallet", color: "#A855F7" },
    { icon: "cash", label: "menu.withdrawal", path: "/(app)/withdrawal", testID: "menu-withdrawal", color: theme.colors.success },
    { icon: "receipt", label: "menu.transactions", path: "/(app)/transactions", testID: "menu-transactions", color: "#EC4899" },
    { icon: "megaphone", label: "menu.community", path: "/(app)/community", testID: "menu-community", color: "#F97316" },
    { icon: "settings", label: "menu.settings", path: "/(app)/settings", testID: "menu-settings", color: theme.colors.textSecondary },
    ];

  return (
    <>
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.panel} onPress={() => {}}>
          <View style={styles.header}>
            <Text style={styles.title}>{t("menu.title")}</Text>
            <TouchableOpacity onPress={onClose} hitSlop={10} testID="menu-close">
              <Ionicons name="close" size={24} color={theme.colors.textPrimary} />
            </TouchableOpacity>
          </View>
          <View style={styles.userCard}>
            <View style={styles.avatar}>
              <Ionicons name="person" size={28} color="#fff" />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <View>
                  <Text style={styles.username} numberOfLines={1}>{user?.username}</Text>
                  {user?.role === "admin" ? (
                    <TouchableOpacity
                      onPress={onLevelPress}
                      style={styles.levelPill}
                      accessibilityRole="button"
                      accessibilityLabel={t("menu.level", { level: user?.max_level ?? 0 })}
                      accessibilityHint="Appuyez quatre fois rapidement pour demander la vérification administrateur."
                      accessibilityActions={[{ name: "verify-admin-access", label: "Vérifier l’accès administrateur" }]}
                      onAccessibilityAction={(event) => {
                        if (event.nativeEvent.actionName === "verify-admin-access") openAdminGate();
                      }}
                      testID="menu-admin-level-trigger"
                    >
                      <Text style={styles.levelPillText}>{t("menu.level", { level: user?.max_level ?? 0 })}</Text>
                    </TouchableOpacity>
                  ) : (
                    <View style={styles.levelPill}>
                      <Text style={styles.levelPillText}>{t("menu.level", { level: user?.max_level ?? 0 })}</Text>
                    </View>
                  )}
              </View>
              {isPending ? (<>
              <TouchableOpacity
                style={styles.balanceSelector}
                onPress={() => setAssetSelectorOpen((open) => !open)}
                accessibilityRole="button"
                accessibilityLabel="Choisir la devise du solde affiché"
                testID="menu-balance-selector"
              >
                <Text style={styles.selectedBalance} numberOfLines={1} adjustsFontSizeToFit>
                  {formatAssetAmount(selectedBalance?.balance || 0, selectedBalance?.asset_code || "XOF")}
                </Text>
                <Ionicons name={assetSelectorOpen ? "chevron-up" : "chevron-down"} size={16} color={theme.colors.primary} />
              </TouchableOpacity>
              {assetSelectorOpen ? (
                <View style={styles.balanceOptions} testID="menu-balance-options">
                  {currencyOptions.map((option) => (
                    <TouchableOpacity
                      key={option.asset_code}
                      onPress={() => { setSelectedAsset(option.asset_code); setAssetSelectorOpen(false); }}
                      style={styles.balanceOption}
                      testID={`menu-balance-option-${option.asset_code}`}
                    >
                      <Text style={styles.balanceOptionText}>{option.asset_code}</Text>
                      <Text style={styles.balanceOptionValue}>
                        {formatAssetAmount(option.balance, option.asset_code)}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              ) : null}
              <View style={styles.balanceBreakdown}>
                <Text style={styles.balanceBreakdownText}>
                  Dépôts confirmés · XOF  {formatFCFA(Number(portfolio?.wallet_deposit_balance || 0))}
                </Text>
                <Text style={styles.balanceBreakdownText}>
                  Revenus  {formatFCFA(Number(portfolio?.balance_profit || 0))}
                </Text>
                <Text style={styles.balanceBreakdownText}>
                  Crypto dédié · USDT.BEP20  {formatAssetAmount(Number(portfolio?.balance_crypto || 0), "USDT.BEP20")}
                </Text>
              </View>
              </>) : null}
            </View>
          </View>
          <ScrollView style={{ flex: 1 }}>
            {items.map((it) => (
              <TouchableOpacity
                key={it.path}
                style={styles.item}
                onPress={() => go(it.path)}
                testID={it.testID}
              >
                <View style={[styles.itemIcon, { backgroundColor: `${it.color}22` }]}>
                  <Ionicons name={it.icon} size={20} color={it.color} />
                </View>
                <Text style={styles.itemLabel}>{t(it.label)}</Text>
                <Ionicons name="chevron-forward" size={18} color={theme.colors.textSecondary} />
              </TouchableOpacity>
            ))}
            {!isPending ? (
              <>
                <TouchableOpacity
                  style={[styles.item, { marginTop: 4 }]}
                  onPress={refreshPage}
                  testID="menu-refresh"
                >
                  <View style={[styles.itemIcon, { backgroundColor: "#0EA5E922" }]}>
                    <Ionicons name="refresh" size={20} color="#0EA5E9" />
                  </View>
                  <Text style={styles.itemLabel}>{t("menu.refresh")}</Text>
                  <Ionicons name="chevron-forward" size={18} color={theme.colors.textSecondary} />
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.item, { marginTop: 8 }]}
                  onPress={async () => {
                    await signOut();
                    onClose();
                    router.replace("/(auth)/login");
                  }}
                  testID="menu-signout"
                >
                  <View style={[styles.itemIcon, { backgroundColor: theme.colors.dangerBg }]}>
                    <Ionicons name="power" size={20} color={theme.colors.danger} />
                  </View>
                  <Text style={[styles.itemLabel, { color: theme.colors.danger, fontWeight: "700" }]}>{t("menu.signout")}</Text>
                </TouchableOpacity>
              </>
            ) : null}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
    <AdminTwoFactorGate
      visible={adminGateOpen}
      username={user?.username}
      onClose={() => setAdminGateOpen(false)}
      onSuccess={(token, expiresIn) => {
        setAdminStepUpToken(token, expiresIn);
        setAdminGateOpen(false);
        onClose();
        router.push("/(admin)" as any);
      }}
    />
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.4)" },
  panel: {
    position: "absolute",
    top: 0, right: 0, bottom: 0,
    width: "85%",
    maxWidth: 360,
    backgroundColor: "#fff",
    paddingTop: 56,
    paddingHorizontal: 16,
    borderTopLeftRadius: 24,
    borderBottomLeftRadius: 24,
  },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 16 },
  title: { fontSize: theme.font.h2, fontWeight: theme.font.bold, color: theme.colors.textPrimary },
  userCard: {
    flexDirection: "row", alignItems: "flex-start", gap: 12,
    backgroundColor: theme.colors.surfaceSecondary,
    borderRadius: theme.radius.lg, padding: 12, marginBottom: 16,
  },
  avatar: {
    width: 52, height: 52, borderRadius: 26,
    backgroundColor: theme.colors.primary, alignItems: "center", justifyContent: "center",
  },
  username: { fontSize: theme.font.bodyLg, fontWeight: theme.font.bold, color: theme.colors.textPrimary },
  levelPill: {
    alignSelf: "flex-start",
    backgroundColor: "#DBEAFE",
    paddingHorizontal: 10, paddingVertical: 4,
    borderRadius: 14, marginTop: 4,
  },
  levelPillText: { color: theme.colors.primary, fontWeight: theme.font.semibold, fontSize: 12 },
  balanceSelector: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    gap: 6, marginTop: 9, paddingHorizontal: 9, paddingVertical: 7,
    backgroundColor: "#fff", borderRadius: theme.radius.md,
  },
  selectedBalance: { flex: 1, color: theme.colors.primaryDark, fontSize: 14, fontWeight: "900" },
  balanceOptions: {
    marginTop: 4, paddingVertical: 3, borderRadius: theme.radius.md,
    backgroundColor: "#fff", borderWidth: 1, borderColor: theme.colors.border,
  },
  balanceOption: {
    flexDirection: "row", justifyContent: "space-between", alignItems: "center",
    paddingHorizontal: 9, paddingVertical: 7, gap: 8,
  },
  balanceOptionText: { color: theme.colors.textPrimary, fontSize: 11, fontWeight: "800" },
  balanceOptionValue: { color: theme.colors.textSecondary, fontSize: 10, fontWeight: "700" },
  balanceBreakdown: { marginTop: 7, gap: 3 },
  balanceBreakdownText: { color: theme.colors.textSecondary, fontSize: 9, fontWeight: "600" },
  item: {
    flexDirection: "row", alignItems: "center",
    paddingVertical: 12, paddingHorizontal: 10,
    borderRadius: theme.radius.md,
    marginBottom: 4,
    gap: 12,
  },
  itemIcon: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  itemLabel: { flex: 1, fontSize: theme.font.bodyLg, fontWeight: theme.font.semibold, color: theme.colors.textPrimary },
});
