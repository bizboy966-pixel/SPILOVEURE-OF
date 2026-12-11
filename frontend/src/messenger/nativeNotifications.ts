import { Platform } from "react-native";
import { chatNotificationAvailability, requestChatNotificationPermission } from "./browserNotificationPermission";

export type NativeChannelKind = "private" | "group";

export type NativeChannelSettings = {
  privateSoundTitle: string;
  privateSoundUri: string;
  groupSoundTitle: string;
  groupSoundUri: string;
  osEnabled: boolean;
};

export type NativeRingtoneChoice = {
  channel: NativeChannelKind;
  title: string;
  uri: string;
  silent: boolean;
};

export type NativeChatNotificationPayload = {
  conversationId: string;
  messageId?: string;
  title: string;
  body: string;
  avatar?: string | null;
  conversationTitle?: string | null;
  soundEnabled?: boolean;
  channel?: NativeChannelKind;
  test?: boolean;
};

type CapacitorChatNotificationsPlugin = {
  checkPermission: () => Promise<{ permission: NotificationPermission | "unsupported"; osEnabled?: boolean }>;
  requestPermission: () => Promise<{ permission: NotificationPermission | "unsupported"; osEnabled?: boolean }>;
  getChannelSettings: () => Promise<NativeChannelSettings>;
  pickRingtone: (options: { channel: NativeChannelKind }) => Promise<NativeRingtoneChoice>;
  openNotificationSettings: (options: { channel?: NativeChannelKind }) => Promise<{ ok: boolean }>;
  showNotification: (options: {
    conversationId: string;
    messageId?: string;
    title: string;
    body: string;
    soundEnabled: boolean;
    channel: NativeChannelKind;
  }) => Promise<{ ok: boolean }>;
};

function getNativeAndroidPlugin(): CapacitorChatNotificationsPlugin | null {
  if (typeof window === "undefined") return null;
  return ((window as any).__SPV_CHAT_NOTIFICATIONS__ as CapacitorChatNotificationsPlugin | undefined) || null;
}

export function isNativeAndroidNotificationsAvailable(): boolean {
  return !!getNativeAndroidPlugin();
}

export async function getNativeNotificationPermission(): Promise<NotificationPermission | "unsupported"> {
  const plugin = getNativeAndroidPlugin();
  if (plugin) {
    try {
      const result = await plugin.checkPermission();
      return result?.permission || "default";
    } catch {
      return "default";
    }
  }
  if (Platform.OS !== "web" || typeof window === "undefined" || typeof Notification === "undefined") {
    return "unsupported";
  }
  return Notification.permission;
}

export async function ensureNotificationServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === "undefined" || typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return null;
  }
  if (isNativeAndroidNotificationsAvailable()) return null;
  try {
    const existing = await navigator.serviceWorker.getRegistration("/");
    if (existing) {
      if (existing.active) return existing;
      return await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<ServiceWorkerRegistration>(resolve => window.setTimeout(() => resolve(existing), 2500)),
      ]);
    }
    const registered = await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<ServiceWorkerRegistration>(resolve => window.setTimeout(() => resolve(registered), 2500)),
    ]);
  } catch {
    return null;
  }
}

export async function requestNativeNotificationPermission(): Promise<NotificationPermission | "unsupported"> {
  const plugin = getNativeAndroidPlugin();
  if (plugin) {
    const result = await plugin.requestPermission();
    return result?.permission || "default";
  }
  const availability = chatNotificationAvailability();
  if (!availability.canRequest) {
    throw new Error(availability.message);
  }
  // Keep Notification.requestPermission() synchronous inside the click gesture.
  const granted = await requestChatNotificationPermission();
  if (granted === "granted") {
    void ensureNotificationServiceWorker();
  }
  return granted;
}

export async function getNativeNotificationChannelSettings(): Promise<NativeChannelSettings | null> {
  const plugin = getNativeAndroidPlugin();
  if (!plugin) return null;
  try {
    return await plugin.getChannelSettings();
  } catch {
    return null;
  }
}

export async function pickNativeNotificationRingtone(channel: NativeChannelKind): Promise<NativeRingtoneChoice> {
  const plugin = getNativeAndroidPlugin();
  if (!plugin) {
    throw new Error("Le sélecteur de sonnerie du téléphone est disponible dans l’application Android SPILOVEURE.");
  }
  return await plugin.pickRingtone({ channel });
}

export async function openNativeNotificationSettings(channel?: NativeChannelKind): Promise<boolean> {
  const plugin = getNativeAndroidPlugin();
  if (!plugin) return false;
  const result = await plugin.openNotificationSettings({ channel });
  return Boolean(result?.ok);
}

export async function showNativeChatNotification(
  payload: NativeChatNotificationPayload,
  onWebClick?: (conversationId: string) => void,
): Promise<{ delivered: boolean; via: "android" | "service_worker" | "window" | "none" }> {
  const channel: NativeChannelKind = payload.channel || (payload.conversationTitle ? "group" : "private");
  const soundEnabled = payload.soundEnabled !== false;
  const title = payload.conversationTitle
    ? `${payload.title} · ${payload.conversationTitle}`
    : payload.title;
  const body = payload.body || "Nouveau message";

  const plugin = getNativeAndroidPlugin();
  if (plugin) {
    const status = await plugin.checkPermission().catch(() => ({ permission: "default" as const }));
    if (status.permission !== "granted") {
      return { delivered: false, via: "none" };
    }
    const res = await plugin.showNotification({
      conversationId: payload.conversationId,
      messageId: payload.messageId,
      title,
      body,
      soundEnabled,
      channel,
    });
    return { delivered: Boolean(res?.ok), via: res?.ok ? "android" : "none" };
  }

  if (Platform.OS !== "web" || typeof window === "undefined" || typeof Notification === "undefined") {
    return { delivered: false, via: "none" };
  }
  if (Notification.permission !== "granted") {
    return { delivered: false, via: "none" };
  }

  const tag = payload.test ? "chat-native-test" : `chat-${payload.conversationId}`;
  const url = payload.conversationId
    ? `/messenger?conversation=${encodeURIComponent(payload.conversationId)}`
    : "/messenger";

  // Prefer ServiceWorkerRegistration.showNotification because Android Chrome
  // rejects `new Notification(...)` with TypeError: Illegal constructor.
  const registration = await ensureNotificationServiceWorker();
  if (registration && typeof registration.showNotification === "function") {
    try {
      const swOptions: NotificationOptions & {
        renotify?: boolean;
        vibrate?: number[];
        actions?: { action: string; title: string }[];
      } = {
        body,
        icon: payload.avatar || "/icon-192.png",
        badge: "/icon-192.png",
        tag,
        renotify: true,
        silent: !soundEnabled,
        vibrate: soundEnabled ? [200, 100, 200] : undefined,
        data: {
          url,
          conversation_id: payload.conversationId,
          message_id: payload.messageId || "",
          kind: "chat",
        },
        ...(payload.test ? {} : {
          actions: [
            { action: "reply", title: "Répondre" },
            { action: "unread", title: "Marquer comme non lu" },
          ],
        }),
      };
      await registration.showNotification(title, swOptions);
      return { delivered: true, via: "service_worker" };
    } catch {
      // Fall back to window Notification on browsers where SW showNotification fails.
    }
  }

  try {
    const notice = new Notification(title, {
      body,
      icon: payload.avatar || "/icon-192.png",
      tag,
      silent: !soundEnabled,
    });
    notice.onclick = () => {
      window.focus();
      notice.close();
      if (payload.conversationId) onWebClick?.(payload.conversationId);
    };
    return { delivered: true, via: "window" };
  } catch {
    return { delivered: false, via: "none" };
  }
}
