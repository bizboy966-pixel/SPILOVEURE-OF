import { swipeDismisses } from "@/src/swipeToDismiss";
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, Platform, StyleSheet, Text, TextInput, TouchableOpacity, View, Animated, PanResponder } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, getApiBaseUrl } from "@/src/api";
import { useChat } from "@/src/chat/ChatContext";
import { useI18n } from "@/src/i18n";
import { canUseWebPush, setupWebPush } from "@/src/lib/firebase";
import { messengerApi } from "@/src/messenger/api";
import type { Conversation } from "@/src/messenger/types";
import { playNotificationSound, unlockNotificationAudio, type NotificationSoundSettings } from "@/src/messenger/notificationSound";
import { chatNotificationEvent, getActiveNotificationConversation } from "@/src/messenger/notificationRuntime";
import { storage } from "@/src/utils/storage";
import {
  ensureNotificationServiceWorker,
  isNativeAndroidNotificationsAvailable,
  showNativeChatNotification,
} from "@/src/messenger/nativeNotifications";

type RuntimeSettings = Partial<NotificationSoundSettings> & {
  scope?: string;
  sound_private?: NotificationSoundSettings["sound"]; sound_group?: NotificationSoundSettings["sound"];
  private_enabled?: boolean; groups_enabled?: boolean; channels_enabled?: boolean;
  private_exceptions?: Record<string, boolean>; groups_exceptions?: Record<string, boolean>;
  channels_exceptions?: Record<string, boolean>;
  include_muted?: boolean; count_unread?: boolean; show_badge?: boolean;
  in_app_sound?: boolean; in_app_vibration?: boolean; in_app_preview?: boolean;
  in_chat_sound?: boolean; on_screen_notifications?: boolean;
  keep_app_active?: boolean; background_connection?: boolean;
  repeat_interval_minutes?: number;
};
type Incoming = {
  enabled: boolean; conversation_id: string; message_id: string;
  title: string; body: string; avatar?: string; conversation_title?: string;
  settings: RuntimeSettings;
};

export default function ChatPushBootstrap() {
  const { t } = useI18n();
  const { user, loading } = useChat();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [queue, setQueue] = useState<Incoming[]>([]);
  const [replying, setReplying] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [soundError, setSoundError] = useState("");
  const draftId = useRef("");
  const current = queue[0];
  const replyInput = useRef<TextInput>(null);

  const closedRef = useRef(new Set<string>());
  const dismiss = () => {
    setQueue(old => old.slice(1));
    setReplying(false); setText(""); setError(""); setSoundError(""); draftId.current = "";
  };
  // Closing by hand removes the banner and those waiting behind it, without
  // touching the messages or their read state.
  const close = () => {
    queue.forEach(notice => closedRef.current.add(`${notice.conversation_id}:${notice.message_id}`));
    setQueue([]); setReplying(false); setText(""); setError(""); setSoundError(""); draftId.current = "";
  };
  const offset = useRef(new Animated.ValueXY()).current;
  // The banner follows the finger, so the browser sees a click where a swipe
  // ends: that click must not open or act on anything.
  const draggedAt = useRef(0);
  const closeRef = useRef(close);
  closeRef.current = close;
  const swipe = useRef(PanResponder.create({
    // Claimed only once the finger moves, so that taps reach the buttons.
    onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dx) > 8 || g.dy < -8,
    onPanResponderMove: (_, g) => {
      draggedAt.current = Date.now();
      offset.setValue({ x: g.dx, y: Math.min(0, g.dy) });
    },
    onPanResponderRelease: (_, g) => {
      draggedAt.current = Date.now();
      const side = swipeDismisses(g.dx, g.dy, g.vx, g.vy);
      if (!side) {
        Animated.spring(offset, { toValue: { x: 0, y: 0 }, useNativeDriver: false }).start();
        return;
      }
      const toValue = side === "up" ? { x: 0, y: -240 } : { x: side === "left" ? -600 : 600, y: 0 };
      Animated.timing(offset, { toValue, duration: 140, useNativeDriver: false }).start(() => closeRef.current());
    },
    onPanResponderTerminate: () => offset.setValue({ x: 0, y: 0 }),
  })).current;
  useEffect(() => { offset.setValue({ x: 0, y: 0 }); }, [current?.message_id, offset]);
  useEffect(() => {
    setQueue([]); setReplying(false); setText(""); setError(""); setSoundError("");
    closedRef.current.clear();
  }, [user?.id]);
  useEffect(() => {
    if (!current || replying || busy) return;
    const timer = setTimeout(dismiss, 10_000);
    return () => clearTimeout(timer);
  }, [current?.message_id, replying, busy]);
  useEffect(() => {
    if (!user?.id || loading || Platform.OS !== "web" || typeof WebSocket === "undefined") return;
    let disposed = false, socket: WebSocket | null = null;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let reminderTimer: ReturnType<typeof setInterval> | undefined;
    let backgroundConnection = true;
    let pausedForBackground = false;
    let attempts = 0;
    const seen = new Set<string>();
    const notices = new Set<Notification>();
    const reminders = new Map<string, { messageId: string; lastSentAt: number }>();
    const dismissedNotifications = new Set<string>();
    const conversationIndex = new Map<string, Conversation>();
    let preferences: RuntimeSettings = {};
    const cacheKey = `spiloveure:notification-settings:${user.id}`;
    const loadPreferences = async () => {
      let cached: RuntimeSettings = {};
      try {
        const raw = await storage.getItem<string>(cacheKey, "");
        if (raw) cached = JSON.parse(raw) as RuntimeSettings;
      } catch {}
      try {
        const remote = await api.get<RuntimeSettings>("/messenger/notification-settings");
        preferences = { ...cached, ...remote };
      } catch {
        preferences = cached;
      }
      backgroundConnection = preferences.background_connection !== false
        && preferences.keep_app_active !== false;
    };
    const canNotifyConversation = (chat: Conversation) => {
      if (preferences.enabled === false) return false;
      const category = chat.kind === "private" ? "private"
        : chat.kind === "group" ? "groups"
          : chat.kind === "channel" ? "channels" : null;
      if (!category) return true;
      const enabledKey = `${category}_enabled` as "private_enabled" | "groups_enabled" | "channels_enabled";
      const exceptionsKey = `${category}_exceptions` as "private_exceptions" | "groups_exceptions" | "channels_exceptions";
      const override = preferences[exceptionsKey]?.[chat.id];
      return override ?? preferences[enabledKey] !== false;
    };
    const vibrateInApp = (settings: RuntimeSettings) => {
      if (settings.in_app_vibration === false || typeof navigator === "undefined") return;
      const vibration = (navigator as any).vibrate;
      if (typeof vibration === "function") vibration.call(navigator, [160, 80, 160]);
    };
    const accept = async (cid: string, mid: string) => {
      if (disposed || !cid || !mid || seen.has(mid)) return;
      seen.add(mid);
      if (seen.size > 500) seen.delete(seen.values().next().value!);
      try {
        const notice = await api.get<Incoming>(`/messenger/conversations/${encodeURIComponent(cid)}/messages/${encodeURIComponent(mid)}/notification`);
        if (disposed || !notice.enabled) return;
        const chat = conversationIndex.get(cid) || await messengerApi.conversation(cid).catch(() => null);
        if (disposed || !chat || !canNotifyConversation(chat)) return;
        conversationIndex.set(cid, chat);
        const runtimeSettings = { ...preferences, ...notice.settings };
        if (runtimeSettings.enabled === false) return;
        const completeSettings: NotificationSoundSettings & { scope: string } = {
          enabled: runtimeSettings.enabled ?? true,
          sound_enabled: runtimeSettings.sound_enabled !== false,
          preview: runtimeSettings.preview !== false,
          sound: runtimeSettings.sound || "default",
          scope: runtimeSettings.scope || "global",
        };
        const displayNotice: Incoming = {
          ...notice,
          settings: { ...runtimeSettings, ...completeSettings },
        };
        void messengerApi.markConversationDelivered(cid).catch(() => undefined);
        const visible = document.visibilityState === "visible";
        const activeConversation = visible && getActiveNotificationConversation() === cid;
        if (visible) {
          if (!activeConversation && runtimeSettings.on_screen_notifications !== false) {
            const safeNotice = runtimeSettings.in_app_preview === false
              ? { ...displayNotice, title: "SPILOVEURE Chat", body: "Vous avez reçu un nouveau message.", avatar: undefined, conversation_title: undefined }
              : displayNotice;
            // Never replace the banner being replied to when other messages arrive.
            setQueue(old => old.length < 8 ? [...old, safeNotice] : [old[0], ...old.slice(2), safeNotice]);
          }
          if (!activeConversation || runtimeSettings.in_chat_sound !== false) {
            if (runtimeSettings.in_app_sound !== false && completeSettings.sound_enabled) {
              void playNotificationSound(user.id, completeSettings.scope, completeSettings)
                .catch(() => setSoundError(t("chat.sound_not_played")));
            }
            vibrateInApp(runtimeSettings);
          }
        } else {
          void showNativeChatNotification(
            {
              conversationId: cid,
              messageId: mid,
              title: displayNotice.title,
              body: displayNotice.body,
              avatar: displayNotice.avatar,
              conversationTitle: displayNotice.conversation_title,
              soundEnabled: completeSettings.sound_enabled,
              channel: chat?.kind === "private" ? "private" : "group",
            },
            targetCid => router.push(`/messenger?conversation=${encodeURIComponent(targetCid)}` as any),
          ).catch(() => undefined);
          if (!isNativeAndroidNotificationsAvailable() && completeSettings.sound_enabled) {
            void playNotificationSound(user.id, completeSettings.scope, completeSettings).catch(() => undefined);
          }
        }
      } catch (failure) {
        // A revoked, muted or deleted message must never leak a stale preview.
        console.warn("[Chat] Notification indisponible", failure);
      }
    };
    const refreshUnreadState = async () => {
      if (disposed) return;
      try {
        const chats = await messengerApi.conversations(false);
        if (disposed) return;
        chats.forEach(chat => conversationIndex.set(chat.id, chat));
        const eligible = chats.filter(chat => chat.unread > 0 && (preferences.include_muted === true || !chat.muted));
        const totalUnread = eligible.reduce((sum, chat) => sum + chat.unread, 0);
        const badgeValue = preferences.count_unread === false ? (totalUnread > 0 ? 1 : 0) : totalUnread;
        const badgeApi = typeof navigator !== "undefined" ? navigator as any : null;
        if (badgeApi && preferences.show_badge === false) void badgeApi.clearAppBadge?.().catch?.(() => undefined);
        else if (badgeApi && badgeValue > 0) void badgeApi.setAppBadge?.(badgeValue).catch?.(() => undefined);
        else if (badgeApi) void badgeApi.clearAppBadge?.().catch?.(() => undefined);

        const repeatMinutes = preferences.repeat_interval_minutes ?? 60;
        const activeIds = new Set<string>();
        if (repeatMinutes > 0 && preferences.enabled !== false) {
          const now = Date.now();
          for (const chat of chats) {
            if (chat.unread <= 0 || chat.muted || !canNotifyConversation(chat)
              || chat.last_message?.sender_id === user.id) continue;
            const messageId = chat.last_message?.id;
            if (!messageId) continue;
            activeIds.add(chat.id);
            const prior = reminders.get(chat.id);
            const reminder = prior?.messageId === messageId
              ? prior
              : { messageId, lastSentAt: 0 };
            const createdAt = Date.parse(chat.last_message?.created_at || "");
            const elapsed = Number.isFinite(createdAt) ? now - createdAt : 0;
            const intervalMs = repeatMinutes * 60_000;
            if (elapsed < intervalMs || now - reminder.lastSentAt < intervalMs) {
              reminders.set(chat.id, reminder);
              continue;
            }
            reminder.lastSentAt = now;
            reminders.set(chat.id, reminder);
            if (document.visibilityState === "visible") {
              if (getActiveNotificationConversation() !== chat.id) {
                if (preferences.on_screen_notifications !== false
                  && !dismissedNotifications.has(`${chat.id}:${messageId}`)
                  && !closedRef.current.has(`${chat.id}:${messageId}`)) {
                  setQueue(old => old.length < 8 ? [...old, {
                    enabled: true, conversation_id: chat.id, message_id: messageId,
                    title: "SPILOVEURE Chat", body: "Vous avez des messages non lus.",
                    conversation_title: chat.kind === "private" ? undefined : chat.title,
                    settings: {
                      ...preferences, enabled: true, sound_enabled: false,
                      preview: false, sound: "default", scope: "global",
                    },
                  }] : old);
                }
                if (preferences.in_app_sound !== false && preferences.sound_enabled !== false) {
                  const sound = chat.kind === "private"
                    ? preferences.sound_private || preferences.sound || "default"
                    : preferences.sound_group || preferences.sound || "default";
                  void playNotificationSound(user.id, "global", {
                    enabled: true, sound_enabled: true, preview: false, sound,
                  }).catch(() => undefined);
                }
                vibrateInApp(preferences);
              }
            } else {
              void showNativeChatNotification({
                conversationId: chat.id,
                messageId,
                title: "SPILOVEURE Chat",
                body: "Vous avez des messages non lus.",
                conversationTitle: chat.kind === "private" ? undefined : chat.title,
                soundEnabled: preferences.sound_enabled !== false,
                channel: chat.kind === "private" ? "private" : "group",
              }, targetCid => router.push(`/messenger?conversation=${encodeURIComponent(targetCid)}` as any))
                .catch(() => undefined);
            }
          }
        }
        for (const conversationId of reminders.keys()) {
          if (!activeIds.has(conversationId)) reminders.delete(conversationId);
        }
      } catch {
        // Unread counters and repeat reminders are best-effort when the API is unavailable.
      }
    };
    const connect = async () => {
      if (disposed || pausedForBackground) return;
      try {
        const { ticket } = await api.post<{ ticket: string }>("/messenger/socket-ticket");
        if (disposed || pausedForBackground) return;
        const base = (getApiBaseUrl() || window.location.origin).replace(/^http/, "ws").replace(/\/$/, "");
        socket = new WebSocket(`${base}/api/messenger/ws?ticket=${encodeURIComponent(ticket)}`);
        socket.onopen = () => { attempts = 0; };
        socket.onmessage = event => {
          if (disposed) return;
          try {
            const packet = JSON.parse(event.data);
            if (packet.type === "ping") socket?.send(JSON.stringify({ type: "ping" }));
            if (packet.type === "message" && packet.sender_id !== user.id && !packet.silent) {
              void accept(packet.conversation_id, packet.message_id);
            }
            if (packet.type === "notification_preferences") {
              // Remove already visible previews immediately when privacy/mute preferences change.
              setQueue([]); setReplying(false); setText("");
              chatNotificationEvent("spv-notification-settings-changed", {});
              void loadPreferences().then(() => {
                syncSocketVisibility();
                void refreshUnreadState();
              });
            }
          } catch {}
        };
        socket.onclose = event => {
          if (disposed) return;
          if (event.code === 4401 || event.code === 4403) return;
          if (!disposed && !pausedForBackground) reconnect = setTimeout(connect, Math.min(30_000, 1000 * 2 ** attempts++));
        };
        socket.onerror = () => socket?.close();
      } catch {
        if (!disposed && !pausedForBackground) reconnect = setTimeout(connect, Math.min(30_000, 1000 * 2 ** attempts++));
      }
    };
    const syncSocketVisibility = () => {
      const shouldPause = document.visibilityState !== "visible" && !backgroundConnection;
      if (shouldPause) {
        pausedForBackground = true;
        if (reconnect) clearTimeout(reconnect);
        reconnect = undefined;
        const currentSocket = socket;
        socket = null;
        currentSocket?.close();
        return;
      }
      pausedForBackground = false;
      if (!socket || socket.readyState >= WebSocket.CLOSING) void connect();
    };
    const onPush = (event: Event) => {
      const data = (event as CustomEvent).detail;
      if (data?.conversation_id && data?.message_id) void accept(data.conversation_id, data.message_id);
    };
    const onNativeOpen = (event: Event) => {
      const data = (event as CustomEvent).detail;
      if (data?.conversationId) {
        router.push(`/messenger?conversation=${encodeURIComponent(String(data.conversationId))}` as any);
      }
    };
    const onServiceWorkerMessage = (event: MessageEvent) => {
      const data = event.data;
      if (data?.type !== "SPV_CHAT_NOTIFICATION_DISMISSED"
        || !data.conversation_id || !data.message_id) return;
      dismissedNotifications.add(`${data.conversation_id}:${data.message_id}`);
      setQueue(old => old.filter(notice =>
        notice.conversation_id !== data.conversation_id || notice.message_id !== data.message_id,
      ));
    };
    const clearNotices = () => {
      setQueue([]); setReplying(false); setText(""); setError("");
      notices.forEach(notice => notice.close()); notices.clear();
      void loadPreferences().then(() => {
        syncSocketVisibility();
        void refreshUnreadState();
      });
    };
    const onVisibilityChange = () => {
      syncSocketVisibility();
      void refreshUnreadState();
    };
    window.addEventListener("spv-chat-push", onPush);
    window.addEventListener("spv-native-notification-open", onNativeOpen);
    window.addEventListener("spv-notification-settings-changed", clearNotices);
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("message", onServiceWorkerMessage);
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pointerdown", unlockNotificationAudio);
    window.addEventListener("keydown", unlockNotificationAudio);
    void loadPreferences().then(() => {
      if (disposed) return;
      syncSocketVisibility();
      void refreshUnreadState();
    });
    reminderTimer = setInterval(() => void refreshUnreadState(), 60_000);
    // Never prompt automatically: activation happens from the explicit settings button.
    if (!isNativeAndroidNotificationsAvailable() && typeof Notification !== "undefined" && Notification.permission === "granted") {
      void ensureNotificationServiceWorker();
      void canUseWebPush().then(supported => {
        if (!supported || disposed) return;
        return setupWebPush(() => {}, {
          registerToken: payload => disposed ? Promise.resolve() : api.post("/identity/chat/push-token", payload, {
            auth: false, credentials: "include",
          }),
        });
      }).catch(failure => console.warn("[FCM Chat] Enregistrement indisponible", failure));
    }
    return () => {
      disposed = true; clearTimeout(reconnect); clearInterval(reminderTimer); socket?.close();
      notices.forEach(notice => notice.close());
      window.removeEventListener("spv-chat-push", onPush);
      window.removeEventListener("spv-native-notification-open", onNativeOpen);
      window.removeEventListener("spv-notification-settings-changed", clearNotices);
      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener("message", onServiceWorkerMessage);
      }
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pointerdown", unlockNotificationAudio);
      window.removeEventListener("keydown", unlockNotificationAudio);
    };
  }, [user?.id, loading, router]);

  const open = () => {
    if (!current || Date.now() - draggedAt.current < 300) return;
    router.push(`/messenger?conversation=${encodeURIComponent(current.conversation_id)}` as any);
    dismiss();
  };
  const reply = async () => {
    if (!current || !text.trim() || busy) return;
    setBusy(true); setError("");
    if (!draftId.current) draftId.current = `notification-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      await messengerApi.send(current.conversation_id, {
        text: text.trim(), reply_to: current.message_id, client_id: draftId.current,
      });
      dismiss();
    } catch (failure: any) {
      setError(failure?.detail || t("chat.reply_failed"));
    } finally { setBusy(false); }
  };
  const unread = async () => {
    if (!current || busy) return;
    setBusy(true); setError("");
    try {
      chatNotificationEvent("spv-chat-mark-unread", { conversationId: current.conversation_id });
      await api.post(`/messenger/conversations/${encodeURIComponent(current.conversation_id)}/unread`, {});
      chatNotificationEvent("spv-chat-inbox-refresh", {});
      dismiss();
    } catch (failure: any) { setError(failure?.detail || "Impossible de marquer cette discussion comme non lue."); }
    finally { setBusy(false); }
  };
  if (!user || !current) return null;
  return <View pointerEvents="box-none" style={[styles.overlay, { top: Math.max(insets.top, 10) }]}>
    <Animated.View {...swipe.panHandlers} style={[styles.banner, { transform: offset.getTranslateTransform() }]} testID="chat-live-notification" accessibilityLiveRegion="polite">
      <View style={styles.head}>
        <TouchableOpacity onPress={open} style={styles.identity} accessibilityLabel="Ouvrir la discussion">
          <View style={styles.avatar}>{current.avatar
            ? <Image source={{ uri: current.avatar }} style={styles.photo} />
            : <Text style={styles.initial}>{current.title.slice(0, 1).toUpperCase()}</Text>}</View>
          <View style={styles.copy}><Text numberOfLines={1} style={styles.name}>{current.title}</Text>
            {!!current.conversation_title && <Text numberOfLines={1} style={styles.group}>{current.conversation_title}</Text>}
            <Text numberOfLines={replying ? 1 : 3} style={styles.body}>{current.body}</Text></View>
        </TouchableOpacity>
        <TouchableOpacity onPress={close} hitSlop={12} accessibilityLabel="Fermer la notification" style={styles.close} testID="chat-notification-close"><Ionicons name="close" size={20} color="#687991" /></TouchableOpacity>
      </View>
      {!replying ? <View style={styles.actions}>
        <TouchableOpacity testID="chat-notification-reply" onPress={() => { setReplying(true); requestAnimationFrame(() => replyInput.current?.focus()); }} style={styles.action}><Ionicons name="return-up-back" size={16} color="#1769e8" /><Text style={styles.actionText}>{t("chat.reply")}</Text></TouchableOpacity>
        <TouchableOpacity testID="chat-notification-unread" onPress={unread} disabled={busy} style={styles.action}><Ionicons name="mail-unread-outline" size={16} color="#1769e8" /><Text style={styles.actionText}>Marquer comme non lu</Text></TouchableOpacity>
      </View> : <View style={styles.replyRow}>
        <TextInput ref={replyInput} autoFocus value={text} onChangeText={value => { draftId.current = ""; setText(value); }}
          placeholder={t("chat.reply_placeholder")} style={styles.input} multiline maxLength={8000} editable={!busy} testID="chat-notification-reply-input" />
        <TouchableOpacity style={styles.send} onPress={reply} disabled={busy || !text.trim()} accessibilityLabel={t("chat.send_reply")} testID="chat-notification-send">{busy ? <ActivityIndicator color="#fff" /> : <Ionicons name="send" size={19} color="#fff" />}</TouchableOpacity>
      </View>}
      {!!error && <Text style={styles.error}>{error}</Text>}
      {!!soundError && <Text style={styles.hint}>{soundError}</Text>}
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  overlay: { position: "absolute", left: 10, right: 10, alignItems: "center", zIndex: 10000 },
  banner: { touchAction: "none" as any, userSelect: "none", width: "100%", maxWidth: 500, backgroundColor: "#fff", borderRadius: 20, padding: 12, borderWidth: 1, borderColor: "#dce6f3", shadowColor: "#102042", shadowOpacity: .2, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 15 },
  head: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  identity: { flex: 1, minWidth: 0, flexDirection: "row", gap: 10, alignItems: "center" },
  avatar: { width: 44, height: 44, borderRadius: 23, backgroundColor: "#e7effd", alignItems: "center", justifyContent: "center", overflow: "hidden" },
  photo: { width: 44, height: 44 }, initial: { color: "#1769e8", fontSize: 20, fontWeight: "800" },
  copy: { flex: 1, minWidth: 0 }, name: { color: "#102042", fontSize: 14, fontWeight: "800" },
  group: { color: "#687991", fontSize: 11, marginTop: 2 },
  body: ({ color: "#374a67", fontSize: 13, lineHeight: 18, marginTop: 3, overflowWrap: "anywhere" } as any),
  close: { padding: 8 }, actions: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 9 },
  action: { flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: "#edf4ff", borderRadius: 15, paddingVertical: 8, paddingHorizontal: 10 },
  actionText: { color: "#1769e8", fontSize: 11, fontWeight: "800" },
  replyRow: { flexDirection: "row", gap: 8, marginTop: 10, alignItems: "flex-end" },
  input: { flex: 1, minWidth: 0, minHeight: 42, maxHeight: 130, borderRadius: 14, backgroundColor: "#f0f4fa", padding: 10, fontSize: 14, color: "#102042", outlineStyle: "none" as any },
  send: { width: 42, height: 42, borderRadius: 22, backgroundColor: "#1769e8", alignItems: "center", justifyContent: "center" },
  error: { color: "#b63840", fontSize: 12, marginTop: 8 }, hint: { color: "#687991", fontSize: 11, marginTop: 6 },
});
