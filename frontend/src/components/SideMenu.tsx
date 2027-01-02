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
import { setAdminStepUpToken } from "@/src/api";

export function SideMenu({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { user, signOut, refresh } = useAuth();
  const { t } = useI18n();
  const router = useRouter();
  const isPending = user?.role !== "admin" && user?.status === "pending" && Number(user?.max_level ?? 0) === 0;
  const [adminGateOpen, setAdminGateOpen] = useState(false);
  const levelTaps = useRef(0);
  const levelTapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (visible) void refresh();
  }, [visible, refresh]);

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
            <View style={{ flex: 1 }}>
              <Text style={styles.username}>{user?.username}</Text>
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
    flexDirection: "row", alignItems: "center", gap: 12,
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
