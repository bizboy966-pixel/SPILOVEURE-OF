import React, { useCallback, useEffect, useRef, useState } from "react";
import { Animated, AppState, Modal, StyleSheet, Text, TouchableOpacity, View, Platform, Linking } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter, usePathname } from "expo-router";
import { theme } from "../theme";
import { api } from "../api";
import { useActivationGuard } from "./ActivationGuard";
import { useAuth } from "../auth";
import { useNavigationTransition } from "../messenger/NavigationTransition";
import { messengerApi } from "../messenger/api";
import { saveCachedConversations } from "../messenger/offlineCache";
import { sumUnreadMessages, unreadBadgeLabel } from "../messenger/unreadBadge";
import { useChat } from "../chat/ChatContext";
import { useI18n } from "../i18n";
import { clearChatLogoutMarker, wasChatExplicitlyLoggedOut } from "../chat/chatLaunchState";
import {
  floatingBottomNavBottomInset,
  floatingBottomNavVisualBottomInset,
  floatingBottomNavStyles,
} from "./floatingBottomNavStyles";
import { useBottomNavMeasurement } from "./BottomNavClearance";
import { useSafeAreaInsets } from "react-native-safe-area-context";

type ChatEntryResult =
  | { status: "ready" }
  | { status: "verification" }
  | { status: "unavailable" };

/**
 * Shared bottom navigation (v14 — mockup-driven refresh).
 * 5 items with the centre "Tâches" pill elevated above the bar:
 *   [ Accueil ] [ IA SPV ] ( Tâches ) [ Chat ] [ Profil ]
 *
 * The default wrapper floats with rounded pill shape + shadow to match the
 * user's mockup. A docked variant supports immersive feeds. All secondary destinations (Marketplace, Emploi,
 * Ads, Services, Coupons, Support, etc.) are reachable from the
 * "Nos services" section on the dashboard, from the ⋮ menu, or from
 * their dedicated screens — keeping the bottom nav clean.
 */
type Item = {
  key: string;
  icon: any;
  label: string;
  route: string;
  matchers?: string[];   // pathname substrings that light up this tab
};

const LEFT: Item[] = [
  { key: "home", icon: "home", label: "Accueil", route: "/(app)/dashboard", matchers: ["/dashboard", "/(app)"] },
  { key: "spvia", icon: "sparkles", label: "IA SPV", route: "/(app)/spvia", matchers: ["/spvia"] },
];

const RIGHT: Item[] = [
  { key: "chat", icon: "chatbubbles", label: "Chat", route: "/(app)/messenger", matchers: ["/messenger"] },
  { key: "profile", icon: "person", label: "Profil", route: "/(app)/profile", matchers: ["/profile"] },
];

const PLUS_MENU: { key: string; icon: any; label: string; route?: string }[] = [
  { key: "marketplace", icon: "cart", label: "Marketplace", route: "/(app)/marketplace" },
  { key: "emploi", icon: "briefcase", label: "Emploi", route: "/(app)/emploi" },
  { key: "ads", icon: "megaphone", label: "Publicité", route: "/(app)/ads" },
  { key: "services", icon: "laptop", label: "Services", route: "/(app)/services" },
  { key: "formations", icon: "school", label: "Formations", route: "/(app)/formations" },
  { key: "ebooks", icon: "book", label: "E-books", route: "/(app)/ebooks" },
  { key: "lottery", icon: "gift", label: "Jackpot", route: "/(app)/lottery" },
  { key: "matrices", icon: "grid", label: "Matrices", route: "/(app)/matrices" },
  { key: "team", icon: "people", label: "Équipe", route: "/(app)/equipe" },
  { key: "support", icon: "headset", label: "Support" },
];

function isActive(pathname: string, matchers: string[] | undefined): boolean {
  if (!matchers || !matchers.length) return false;
  return matchers.some((m) => pathname.includes(m));
}

export const BottomNav: React.FC<{
  onHeightChange?: (height: number) => void;
  bottomInsetOverride?: number;
  variant?: "floating" | "docked";
}> = ({ onHeightChange, bottomInsetOverride, variant = "floating" }) => {
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const docked = variant === "docked";
  const bottomInset = bottomInsetOverride ?? (
    docked
      ? floatingBottomNavBottomInset(insets.bottom)
      : floatingBottomNavVisualBottomInset(insets.bottom)
  );
  const { register } = useBottomNavMeasurement();
  const navMeasurementKey = useRef({}).current;
  const router = useRouter();
  const pathname = usePathname() || "";
  const [plusOpen, setPlusOpen] = useState(false);
  const [unreadTasks, setUnreadTasks] = useState<number>(0);
  const [unreadMessages, setUnreadMessages] = useState<number>(0);
  const { guardedNavigate, showModal } = useActivationGuard();
  const { user } = useAuth();
  const { user: chatUser, loading: chatLoading, refresh: refreshChat } = useChat();
  const navTransition = useNavigationTransition();
  const navY = React.useRef(new Animated.Value(0)).current;
  const chatEntryRequest = useRef<{ userId: string; promise: Promise<ChatEntryResult> } | null>(null);
  const chatBootstrapAttempted = useRef<string | null>(null);

  useEffect(() => () => register(navMeasurementKey, null), [navMeasurementKey, register]);

  const ensureChatSession = useCallback(async (expectedUserId: string): Promise<ChatEntryResult> => {
    const pending = chatEntryRequest.current;
    if (pending?.userId === expectedUserId) return pending.promise;

    const promise = (async (): Promise<ChatEntryResult> => {
      const main = await api.get<{
        user?: { id: string };
        email_verified: boolean;
        chat_access_allowed?: boolean;
        main_authenticated?: boolean;
        chat_authenticated?: boolean;
      }>("/identity/state", { credentials: "include" });
      if (!main.user?.id || main.user.id !== expectedUserId) return { status: "unavailable" };

      let existing: { user?: { id: string } } | null = null;
      try {
        existing = await api.get("/identity/chat/session", { auth: false, credentials: "include" });
      } catch (error: any) {
        if (error?.status !== 401) throw error;
      }
      if (!(main.chat_access_allowed ?? main.email_verified) ||
          !(main.main_authenticated || main.chat_authenticated)) {
        return { status: "verification" };
      }
      const shouldOpenSelectedAccount = !existing || existing.user?.id !== expectedUserId;
      if (shouldOpenSelectedAccount) {
        await api.post("/identity/chat/open", undefined, { credentials: "include" });
      }
      const opened = await refreshChat();
      if (opened?.id !== expectedUserId) return { status: "unavailable" };
      await clearChatLogoutMarker();
      return { status: "ready" };
    })();
    const request = { userId: expectedUserId, promise };
    chatEntryRequest.current = request;
    try {
      return await promise;
    } finally {
      if (chatEntryRequest.current === request) chatEntryRequest.current = null;
    }
  }, [refreshChat]);

  // Open the verified Chat session while the main platform is active so the
  // unread badge and web-push bootstrap work before the user taps Chat.
  useEffect(() => {
    if (!user?.id || chatLoading || chatUser?.id) {
      if (!user?.id) chatBootstrapAttempted.current = null;
      return;
    }
    const userId = user.id;
    let stopped = false;
    const attemptBootstrap = async () => {
      if (stopped || chatBootstrapAttempted.current === userId) return;
      chatBootstrapAttempted.current = userId;
      try {
        if (await wasChatExplicitlyLoggedOut()) return;
        const result = await ensureChatSession(userId);
        if (!stopped && (result.status === "verification" || result.status === "unavailable")) {
          chatBootstrapAttempted.current = null;
        }
      } catch {
        if (!stopped) chatBootstrapAttempted.current = null;
      }
    };
    const retryOnResume = () => {
      chatBootstrapAttempted.current = null;
      void attemptBootstrap();
    };
    void attemptBootstrap();
    const appStateSubscription = AppState.addEventListener("change", state => {
      if (state === "active") retryOnResume();
    });
    if (Platform.OS === "web" && typeof window !== "undefined") {
      window.addEventListener("focus", retryOnResume);
    }
    return () => {
      stopped = true;
      appStateSubscription.remove();
      if (Platform.OS === "web" && typeof window !== "undefined") {
        window.removeEventListener("focus", retryOnResume);
      }
    };
  }, [chatLoading, chatUser?.id, ensureChatSession, user?.id]);

  useEffect(() => {
    let cancelled = false;
    const fetchCount = async () => {
      try {
        const t = await api.get<{ unread: number }>("/special-tasks/unread-count").catch(() => ({ unread: 0 }));
        if (!cancelled) setUnreadTasks(t.unread || 0);
      } catch {
        if (!cancelled) setUnreadTasks(0);
      }
    };
    fetchCount();
    const iv = setInterval(fetchCount, 60_000);
    return () => { cancelled = true; clearInterval(iv); };
  }, [pathname]);

  useEffect(() => {
    if (!chatUser?.id) {
      setUnreadMessages(0);
      return;
    }

    let stopped = false;
    let socket: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let attempt = 0;
    let refreshSequence = 0;

    const refreshUnread = async () => {
      const sequence = ++refreshSequence;
      try {
        // Archived conversations are included so unread messages do not disappear
        // from the dashboard badge simply because a thread was archived.
        const [active, archived] = await Promise.all([
          messengerApi.conversations(false),
          messengerApi.conversations(true),
        ]);
        if (!stopped && sequence === refreshSequence) {
          setUnreadMessages(sumUnreadMessages([...active, ...archived]));
          void saveCachedConversations(chatUser.id, active, false);
        }
      } catch {
        // Keep the last known total on temporary network failures.
      }
    };

    const reconnectDelay = () => Math.min(30_000, 1_200 * 2 ** attempt++);
    const connect = async () => {
      if (stopped || typeof WebSocket === "undefined") return;
      if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;

      try {
        const { ticket } = await api.post<{ ticket: string }>("/messenger/socket-ticket");
        if (stopped) return;
        const base = process.env.EXPO_PUBLIC_BACKEND_URL
          || (typeof window !== "undefined" ? window.location.origin : "");
        if (!base) throw new Error("Adresse du serveur Chat non configurée.");
        const wsBase = base.replace(/^http/, "ws").replace(/\/$/, "");
        socket = new WebSocket(`${wsBase}/api/messenger/ws?ticket=${encodeURIComponent(ticket)}`);
        socket.onopen = () => {
          attempt = 0;
          void refreshUnread();
        };
        socket.onmessage = (event) => {
          try {
            const data = JSON.parse(event.data);
            if (["message", "updated", "read", "delivered"].includes(data.type)) {
              void refreshUnread();
            }
          } catch {
            // Ignore malformed or unrelated socket events.
          }
        };
        socket.onclose = () => {
          if (!stopped) retryTimer = setTimeout(connect, reconnectDelay());
        };
        socket.onerror = () => socket?.close();
      } catch {
        if (!stopped) retryTimer = setTimeout(connect, reconnectDelay());
      }
    };

    void refreshUnread();
    void connect();
    pollTimer = setInterval(() => { void refreshUnread(); }, 30_000);
    const appStateSubscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        void refreshUnread();
        void connect();
      }
    });
    const handleFocus = () => {
      void refreshUnread();
      void connect();
    };
    if (Platform.OS === "web" && typeof window !== "undefined") {
      window.addEventListener("focus", handleFocus);
    }

    return () => {
      stopped = true;
      refreshSequence++;
      if (retryTimer) clearTimeout(retryTimer);
      if (pollTimer) clearInterval(pollTimer);
      socket?.close();
      appStateSubscription.remove();
      if (Platform.OS === "web" && typeof window !== "undefined") {
        window.removeEventListener("focus", handleFocus);
      }
    };
  }, [chatUser?.id]);

  // Preserve the pre-existing dashboard entrance motion on dashboard mounts.
  // Chat's persistent transition overlay owns the two-bar synchronized return.
  useEffect(() => {
    if ((pathname.includes("/dashboard") || pathname === "/(app)") && !navTransition.active) {
      navY.setValue(100);
      Animated.timing(navY, { toValue: 0, duration: 340, useNativeDriver: true }).start();
    }
  // Only path changes should replay the existing dashboard mount animation.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  const openSupport = async () => {
    try {
      const sup = await api.get<any>("/settings/support", { auth: false } as any);
      const url = sup?.whatsapp_url || sup?.telegram_url;
      if (url) {
        if (Platform.OS === "web" && typeof window !== "undefined") window.open(url, "_blank");
        else Linking.openURL(url).catch(() => {});
        return;
      }
    } catch {}
    if (typeof window !== "undefined") window.alert(t("nav.service_unavailable"));
  };

  const goto = (route: string) => {
    if (route.includes("/messenger")) {
      if (chatUser && (!user || chatUser.id === user.id)) {
        void clearChatLogoutMarker();
        navTransition.toChat(() => router.push("/messenger" as any));
        return;
      }
      (async () => {
        try {
          if (!user?.id) {
            router.push("/verify-email?source=chat&returnTo=%2Fmessenger" as any);
            return;
          }
          const result = await ensureChatSession(user.id);
          if (result.status === "verification") {
            router.push("/verify-email?source=chat&returnTo=%2Fmessenger" as any);
            return;
          }
          if (result.status !== "ready") throw new Error("Impossible d’ouvrir la session Chat.");
          navTransition.toChat(() => router.push("/messenger" as any));
        } catch (e: any) {
          if (e?.status === 401) router.push("/verify-email?source=chat&returnTo=%2Fmessenger" as any);
          else if (e?.detail && typeof window !== "undefined") window.alert(e.detail);
          else if (e?.message && typeof window !== "undefined") window.alert(e.message);
          else router.push("/verify-email" as any);
        }
      })();
      return;
    }
    guardedNavigate(route);
  };
  const tasksActive = pathname.includes("/tasks");

  const renderItem = (it: Item, side: "L" | "R") => {
    const active = isActive(pathname, it.matchers);
    const chatBadge = it.key === "chat" ? unreadBadgeLabel(unreadMessages) : null;
    return (
      <TouchableOpacity
        key={`${side}-${it.key}`}
        style={styles.item}
        onPress={() => goto(it.route)}
        testID={`bottom-nav-${it.key}`}
      >
        {it.key === "chat" ? (
          <View style={styles.chatIconWrap}>
            <Ionicons
              name={it.icon}
              size={22}
              color={active ? theme.colors.primary : "#8FA6C4"}
            />
            {chatBadge ? (
              <View
                style={styles.chatBadge}
                testID="bottom-nav-chat-badge"
                accessibilityRole="text"
                accessibilityLabel={`${unreadMessages} messages non lus`}
              >
                <Text style={styles.chatBadgeText}>{chatBadge}</Text>
              </View>
            ) : null}
          </View>
        ) : (
          <Ionicons
            name={it.icon}
            size={22}
            color={active ? theme.colors.primary : "#8FA6C4"}
          />
        )}
        <Text style={[styles.label, active && styles.labelActive]}>
          {t(`nav.${it.key === "home" ? "home" : it.key}`)}
        </Text>
      </TouchableOpacity>
    );
  };

  return (
    <>
      {!navTransition.active && <Animated.View
        style={[
          styles.floater,
          docked && styles.dockedFloater,
          {
            bottom: bottomInset,
            transform: [{ translateY: navY }],
          },
          docked && { bottom: 0, paddingBottom: bottomInset },
        ]}
        pointerEvents="box-none"
        onLayout={event => {
          const height = Math.round(event.nativeEvent.layout.height) + bottomInset;
          const measuredHeight = docked ? height - bottomInset : height;
          register(navMeasurementKey, measuredHeight);
          onHeightChange?.(measuredHeight);
        }}
      >
        <View style={[styles.bar, docked && styles.dockedBar]} testID="bottom-nav">
          {LEFT.map((it) => renderItem(it, "L"))}

          {/* Centre — elevated Tâches pill */}
          <View style={[styles.centreSlot, docked && styles.dockedCentreSlot]}>
            <TouchableOpacity
              style={[styles.centreBtn, tasksActive && styles.centreBtnActive, docked && styles.dockedCentreBtn]}
              onPress={() => router.push("/(app)/tasks" as any)}
              onLongPress={() => showModal()}
              testID="bottom-nav-tasks"
              activeOpacity={0.88}
            >
              <Ionicons name="clipboard" size={docked ? 21 : 26} color="#fff" />
              {unreadTasks > 0 ? (
                <View style={styles.centreDot} testID="bottom-nav-tasks-badge">
                  <Text style={styles.centreDotTxt}>{unreadTasks > 9 ? "9+" : unreadTasks}</Text>
                </View>
              ) : null}
            </TouchableOpacity>
            <Text style={styles.centreLabel}>{t("nav.tasks")}</Text>
          </View>

          {RIGHT.map((it) => renderItem(it, "R"))}
        </View>
      </Animated.View>}

      {/* Long-press on the central pill opens the extra services sheet */}
      <Modal
        visible={plusOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setPlusOpen(false)}
      >
        <TouchableOpacity
          style={styles.sheetBackdrop}
          activeOpacity={1}
          onPress={() => setPlusOpen(false)}
        />
        <View style={styles.sheet} testID="bottom-nav-plus-menu">
          <View style={styles.sheetHandle} />
          <Text style={styles.sheetTitle}>{t("dashboard.services")}</Text>
          <View style={styles.grid}>
            {PLUS_MENU.map((it) => (
              <TouchableOpacity
                key={it.key}
                style={styles.gridItem}
                onPress={() => {
                  setPlusOpen(false);
                  if (it.key === "support") { openSupport(); return; }
                  if (it.route) router.push(it.route as any);
                }}
                testID={`bottom-nav-plus-${it.key}`}
              >
                <View style={styles.gridIcon}>
                  <Ionicons name={it.icon} size={22} color={theme.colors.primary} />
                </View>
                <Text style={styles.gridLabel}>{t(`nav.${it.key === "emploi" ? "jobs" : it.key}`)}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <TouchableOpacity
            style={styles.sheetClose}
            onPress={() => setPlusOpen(false)}
            testID="bottom-nav-plus-close"
          >
            <Text style={styles.sheetCloseText}>{t("common.close")}</Text>
          </TouchableOpacity>
        </View>
      </Modal>
    </>
  );
};

const styles = StyleSheet.create({
  floater: {
    position: "absolute", left: 0, right: 0, bottom: 0,
    paddingHorizontal: 14, paddingTop: 10, paddingBottom: 10,
    zIndex: 100,
  },
  dockedFloater: {
    paddingHorizontal: 0,
    paddingTop: 0,
    backgroundColor: "#000",
  },
  bar: floatingBottomNavStyles.bar,
  dockedBar: {
    width: "100%",
    maxWidth: 680,
    alignSelf: "center",
    backgroundColor: "#000",
    borderRadius: 0,
    borderWidth: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "#292929",
    shadowOpacity: 0,
    shadowRadius: 0,
    elevation: 0,
  },
  item: floatingBottomNavStyles.item,
  label: {
    fontSize: 10,
    color: "#8FA6C4",
    fontWeight: "700",
  },
  labelActive: {
    color: theme.colors.primary,
    fontWeight: "900",
  },
  chatIconWrap: {
    width: 26,
    height: 26,
    alignItems: "center",
    justifyContent: "center",
  },
  chatBadge: {
    position: "absolute",
    top: -3,
    right: -8,
    minWidth: 18,
    height: 18,
    borderRadius: 10,
    backgroundColor: "#EF4444",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: theme.colors.surface,
    paddingHorizontal: 3,
  },
  chatBadgeText: {
    color: "#fff",
    fontWeight: "900",
    fontSize: 9,
    lineHeight: 12,
  },
  centreSlot: floatingBottomNavStyles.centerSlot,
  centreBtn: floatingBottomNavStyles.centerButton,
  centreBtnActive: { backgroundColor: theme.colors.primaryDark },
  centreLabel: floatingBottomNavStyles.centerLabel,
  dockedCentreSlot: { marginTop: -8 },
  dockedCentreBtn: {
    width: 42,
    height: 42,
    borderRadius: 22,
    borderWidth: 3,
    borderColor: "#000",
    shadowOpacity: 0,
    shadowRadius: 0,
    elevation: 0,
  },
  centreDot: {
    position: "absolute", top: -4, right: -4,
    minWidth: 20, height: 20, borderRadius: 12,
    backgroundColor: "#EF4444",
    alignItems: "center", justifyContent: "center",
    borderWidth: 2, borderColor: theme.colors.surface,
    paddingHorizontal: 4,
  },
  centreDotTxt: { color: "#fff", fontWeight: "900", fontSize: 10 },

  sheetBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.4)",
  },
  sheet: {
    backgroundColor: theme.colors.background,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    padding: 16,
    paddingBottom: 24,
  },
  sheetHandle: {
    width: 40, height: 4, backgroundColor: theme.colors.border,
    borderRadius: 2, alignSelf: "center", marginBottom: 12,
  },
  sheetTitle: {
    fontSize: 16, fontWeight: "900",
    color: theme.colors.textPrimary,
    marginBottom: 16,
    textAlign: "center",
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    justifyContent: "flex-start",
  },
  gridItem: {
    width: "31%",
    padding: 12,
    borderRadius: 14,
    backgroundColor: theme.colors.surface,
    alignItems: "center",
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  gridIcon: {
    width: 44, height: 44, borderRadius: 22,
    backgroundColor: theme.colors.primaryBg,
    alignItems: "center", justifyContent: "center",
    marginBottom: 6,
  },
  gridLabel: {
    fontSize: 11,
    fontWeight: "800",
    color: theme.colors.textPrimary,
    textAlign: "center",
  },
  sheetClose: {
    marginTop: 16,
    backgroundColor: theme.colors.primary,
    borderRadius: 14,
    paddingVertical: 12,
    alignItems: "center",
  },
  sheetCloseText: {
    color: "#fff",
    fontWeight: "900",
    fontSize: 13,
  },
});
