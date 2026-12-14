import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Platform, StyleSheet, Switch, Text, TextInput, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { api } from "@/src/api";
import { storage } from "@/src/utils/storage";
import { setupWebPush, currentPermission, isWebPushConfigured } from "@/src/lib/firebase";
import { chatNotificationAvailability } from "./browserNotificationPermission";
import {
  ensureNotificationServiceWorker,
  getNativeNotificationChannelSettings,
  getNativeNotificationPermission,
  isNativeAndroidNotificationsAvailable,
  openNativeNotificationSettings,
  pickNativeNotificationRingtone,
  requestNativeNotificationPermission,
  showNativeChatNotification,
  type NativeChannelKind,
  type NativeChannelSettings,
} from "./nativeNotifications";
import {
  BUILT_IN_NOTIFICATION_SOUNDS,
  getCustomNotificationSound,
  playNotificationSound,
  prepareNotificationSound,
  removeCustomNotificationSound,
  storeCustomNotificationSound,
  unlockNotificationAudio,
  type NotificationSoundSettings,
} from "./notificationSound";
import { useI18n } from "@/src/i18n";
import { chatVisual } from "./chatVisualTokens";
import type { Conversation } from "./types";

type Props = { userId: string; conversationId?: string };
type SoundChoice = NotificationSoundSettings["sound"];
type SoundField = "sound" | "sound_private" | "sound_group";
type Settings = NotificationSoundSettings & {
  sound_private?: SoundChoice;
  sound_group?: SoundChoice;
  custom_name?: string;
  private_enabled: boolean; groups_enabled: boolean; channels_enabled: boolean;
  stories_enabled: boolean; reactions_enabled: boolean;
  private_exceptions: Record<string, boolean>; groups_exceptions: Record<string, boolean>;
  channels_exceptions: Record<string, boolean>; stories_exceptions: Record<string, boolean>;
  call_vibration: "default" | "on" | "off";
  call_sound: SoundChoice;
  show_badge: boolean; include_muted: boolean; count_unread: boolean;
  in_app_sound: boolean; in_app_vibration: boolean; in_app_preview: boolean;
  in_chat_sound: boolean; on_screen_notifications: boolean;
  contact_joined: boolean; pinned_messages: boolean;
  keep_app_active: boolean; background_connection: boolean;
  repeat_interval_minutes: 0 | 5 | 10 | 15 | 30 | 60 | 120;
};
const defaults: Settings = {
  enabled: true, sound_enabled: true, preview: true, sound: "default", inherit: true,
  private_enabled: true, groups_enabled: true, channels_enabled: true, stories_enabled: false, reactions_enabled: true,
  private_exceptions: {}, groups_exceptions: {}, channels_exceptions: {}, stories_exceptions: {},
  call_vibration: "default", call_sound: "default",
  show_badge: true, include_muted: false, count_unread: true,
  in_app_sound: true, in_app_vibration: true, in_app_preview: true, in_chat_sound: true, on_screen_notifications: true,
  contact_joined: true, pinned_messages: true, keep_app_active: true, background_connection: true,
  repeat_interval_minutes: 60,
};
const blue = chatVisual.brand, ink = chatVisual.ink, muted = chatVisual.muted;
const SOUND_LABEL_KEYS: Record<Settings["sound"], string> = {
  default: "chat.notifications.sound_default",
  chime: "chat.notifications.sound_chime",
  bell: "chat.notifications.sound_bell",
  soft: "chat.notifications.sound_soft",
  bright: "chat.notifications.sound_bright",
  bubble: "chat.notifications.sound_bubble",
  pulse: "chat.notifications.sound_pulse",
  marimba: "chat.notifications.sound_marimba",
  custom: "chat.notifications.sound_custom",
};

function errorText(error: any, fallback: string): string {
  return error?.detail || error?.message || fallback;
}

export default function NotificationSettingsPanel({ userId, conversationId }: Props) {
  const { t } = useI18n();
  const isConversation = !!conversationId;
  const scope = conversationId || "global";
  const endpoint = useMemo(() => isConversation
    ? `/messenger/conversations/${encodeURIComponent(conversationId!)}/notification-settings`
    : "/messenger/notification-settings", [conversationId, isConversation]);
  const [open, setOpen] = useState(!conversationId);
  const [settings, setSettings] = useState<Settings>(() => ({ ...defaults, inherit: isConversation }));
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("unsupported");
  const [pushConfigured, setPushConfigured] = useState<boolean | null>(null);
  const [customAvailable, setCustomAvailable] = useState(false);
  const [customName, setCustomName] = useState("");
  const [pushBusy, setPushBusy] = useState(false);
  const [nativeTestBusy, setNativeTestBusy] = useState(false);
  const [nativeRingtoneBusy, setNativeRingtoneBusy] = useState<NativeChannelKind | null>(null);
  const [nativeChannels, setNativeChannels] = useState<NativeChannelSettings | null>(null);
  const [importing, setImporting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [playingSound, setPlayingSound] = useState<Settings["sound"] | null>(null);
  const [activeSoundField, setActiveSoundField] = useState<SoundField>(conversationId ? "sound" : "sound_private");
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [expandedExceptions, setExpandedExceptions] = useState<string | null>(null);
  const [exceptionSearch, setExceptionSearch] = useState("");
  const [contactMatches, setContactMatches] = useState<Array<{ id: string; username: string; avatar?: string; online?: boolean; last_seen?: string }>>([]);
  const [contactSearchUnavailable, setContactSearchUnavailable] = useState(false);
  const [contactSearchLoading, setContactSearchLoading] = useState(false);
  const [expandedChoice, setExpandedChoice] = useState<string | null>(null);
  const [soundDetailsOpen, setSoundDetailsOpen] = useState(false);
  const [systemDetailsOpen, setSystemDetailsOpen] = useState(false);
  const globalRevision = useRef(0);
  const globalSettingsRef = useRef<Settings>({ ...defaults });
  const isNativeAndroid = isNativeAndroidNotificationsAvailable();
  const notificationAvailability = isNativeAndroid
    ? {
      canRequest: true,
      action: permission === "granted" ? "Vérifier l’autorisation Android" : "Autoriser les notifications du téléphone",
      message: permission === "granted"
        ? "Les notifications natives Android sont autorisées sur ce téléphone."
        : permission === "denied"
          ? "Les notifications sont bloquées dans Android. Ouvrez les paramètres système ci-dessous pour les activer."
          : "Autorisez les notifications natives Android pour recevoir les alertes du Chat en haut de l’écran avec la sonnerie du téléphone.",
    }
    : chatNotificationAvailability();

  const controlsDisabled = isConversation && settings.inherit === true;
  const effectiveSettings = useMemo(() => settings, [settings]);

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      if (isConversation) {
        const loaded = await api.get<Settings>(endpoint);
        setSettings({ ...defaults, ...loaded, inherit: loaded.inherit !== false });
      } else {
        const cacheKey = `spiloveure:notification-settings:${userId}`;
        const cachedRaw = await storage.getItem(cacheKey, "");
        let cached: Partial<Settings> = {};
        try { cached = cachedRaw ? JSON.parse(cachedRaw) : {}; } catch { cached = {}; }
        const cachedSettings = { ...defaults, ...cached };
        globalSettingsRef.current = cachedSettings;
        setSettings(cachedSettings);
        const [remote, chats] = await Promise.all([
          api.get<Partial<Settings>>("/messenger/notification-settings"),
          api.get<Conversation[]>("/messenger/conversations").catch(() => []),
        ]);
        const merged = { ...defaults, ...cached, ...remote };
        globalSettingsRef.current = merged;
        setConversations(chats || []);
        setSettings(merged);
        await storage.setItem(cacheKey, JSON.stringify(merged));
      }
      setLoaded(true);
    } catch (e: any) {
      setError(errorText(e, "Impossible de charger les notifications."));
    } finally {
      setLoading(false);
    }
  };

  const loadCapabilities = async () => {
    const resolvedPermission = await getNativeNotificationPermission();
    setPermission(resolvedPermission);
    if (isNativeAndroid) {
      const channels = await getNativeNotificationChannelSettings();
      setNativeChannels(channels);
    }
    try {
      const capabilities = await api.get<{ push_configured?: boolean }>("/messenger/capabilities");
      setPushConfigured(!!capabilities.push_configured);
    } catch {
      setPushConfigured(null);
    }
  };

  const checkCustom = async () => {
    try {
      const custom = await getCustomNotificationSound(userId, scope);
      setCustomAvailable(!!custom);
      setCustomName(custom?.name || "");
    } catch {
      setCustomAvailable(false);
      setCustomName("");
    }
  };

  useEffect(() => {
    setActiveSoundField(isConversation ? "sound" : "sound_private");
    void load();
    void loadCapabilities();
    void checkCustom();
  }, [endpoint, userId, scope]);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const updatePermission = () => {
      void getNativeNotificationPermission().then(setPermission);
      if (isNativeAndroid) void getNativeNotificationChannelSettings().then(setNativeChannels);
    };
    window.addEventListener("focus", updatePermission);
    document.addEventListener("visibilitychange", updatePermission);
    return () => {
      window.removeEventListener("focus", updatePermission);
      document.removeEventListener("visibilitychange", updatePermission);
    };
  }, [isNativeAndroid]);
  useEffect(() => {
    const query = exceptionSearch.trim();
    const digits = query.replace(/\D/g, "");
    const privateIdentifierQuery = query.includes("@") || (digits.length >= 3 && !/[a-z]/i.test(query));
    if (!expandedExceptions || !privateIdentifierQuery) {
      setContactMatches([]);
      setContactSearchUnavailable(false);
      setContactSearchLoading(false);
      return;
    }
    let cancelled = false;
    setContactMatches([]);
    setContactSearchUnavailable(false);
    setContactSearchLoading(false);
    const timer = setTimeout(async () => {
      setContactSearchLoading(true);
      try {
        const result = await api.get<{ matches: Array<{ id: string; username: string; avatar?: string; online?: boolean; last_seen?: string }> }>(
          `/messenger/contacts/search?q=${encodeURIComponent(query)}`,
        );
        if (!cancelled) {
          setContactMatches(Array.isArray(result?.matches) ? result.matches : []);
          setContactSearchUnavailable(false);
        }
      } catch {
        if (!cancelled) {
          setContactMatches([]);
          setContactSearchUnavailable(true);
        }
      } finally {
        if (!cancelled) setContactSearchLoading(false);
      }
    }, 260);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [exceptionSearch, expandedExceptions]);

  const change = (patch: Partial<Settings>) => {
    setSettings(current => ({ ...current, ...patch }));
    setError("");
    setNotice("");
  };

  const saveGlobalPatch = async (patch: Partial<Settings>) => {
    const revision = ++globalRevision.current;
    const next = { ...globalSettingsRef.current, ...patch };
    globalSettingsRef.current = next;
    setSettings(next);
    setError(""); setNotice("");
    const cacheKey = `spiloveure:notification-settings:${userId}`;
    await storage.setItem(cacheKey, JSON.stringify(next));
    try {
      const remote = await api.patch<Partial<Settings>>("/messenger/notification-settings", patch);
      if (revision === globalRevision.current) {
        // Only fields explicitly returned by the server may replace local values.
        const latest = { ...globalSettingsRef.current, ...remote, ...patch };
        globalSettingsRef.current = latest;
        setSettings(latest);
        await storage.setItem(cacheKey, JSON.stringify(latest));
      }
      if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("spv-notification-settings-changed"));
    } catch (e: any) {
      // The optimistic choice remains on this device when a VPS does not yet support the field.
      setError(errorText(e, "Réglage conservé sur cet appareil; synchronisation serveur en attente."));
    }
  };
  const saveGlobalField = async <K extends keyof Settings>(key: K, value: Settings[K]) =>
    saveGlobalPatch({ [key]: value } as Partial<Settings>);

  const resetGlobal = () => {
    const confirm = async () => {
      const revision = ++globalRevision.current;
      const localDefaults = { ...defaults, inherit: undefined } as Settings;
      globalSettingsRef.current = localDefaults;
      setSettings(localDefaults);
      setError("");
      setNotice("");
      await storage.setItem(`spiloveure:notification-settings:${userId}`, JSON.stringify(localDefaults));
      await Promise.all([
        removeCustomNotificationSound(userId, "global").catch(() => undefined),
        ...conversations.map(chat => removeCustomNotificationSound(userId, chat.id).catch(() => undefined)),
      ]);
      setCustomAvailable(false);
      setCustomName("");
      try {
        let remote: Partial<Settings>;
        try {
          remote = await api.post<Partial<Settings>>("/messenger/notification-settings/reset", {});
        } catch {
          // Older VPS builds can still reset legacy values and per-chat overrides.
          await api.patch("/messenger/notification-settings", {
            enabled: true, sound_enabled: true, preview: true, sound: "default",
            sound_private: "default", sound_group: "default", custom_name: "",
          });
          await Promise.all(conversations.map(chat =>
            api.patch(`/messenger/conversations/${encodeURIComponent(chat.id)}/notification-settings`, { inherit: true }),
          ));
          remote = {};
        }
        const restored = { ...defaults, ...remote };
        if (revision === globalRevision.current) {
          globalSettingsRef.current = restored;
          setSettings(restored);
        }
        await storage.setItem(`spiloveure:notification-settings:${userId}`, JSON.stringify(restored));
        setNotice("Les notifications ont été réinitialisées.");
        setError("");
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("spv-notification-settings-changed"));
      } catch (e: any) {
        setError("Réglages réinitialisés sur cet appareil; le serveur n’a pas confirmé la synchronisation.");
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("spv-notification-settings-changed"));
      }
    };
    if (Platform.OS === "web" && typeof window !== "undefined") {
      if (window.confirm("Réinitialiser tous les réglages de notification ?")) void confirm();
    } else {
      Alert.alert("Réinitialiser les notifications", "Tous les réglages seront remplacés par les valeurs par défaut.", [
        { text: "Annuler", style: "cancel" }, { text: "Réinitialiser", style: "destructive", onPress: () => void confirm() },
      ]);
    }
  };

  const save = async () => {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      if (!loaded) throw new Error("Chargez les paramètres avant de les modifier.");
      const usesCustomSound = isConversation
        ? settings.sound === "custom"
        : settings.sound_private === "custom" || settings.sound_group === "custom";
      if (usesCustomSound && !controlsDisabled && !(await getCustomNotificationSound(userId, scope))) {
        throw new Error("Importez le son personnalisé sur cet appareil avant d’enregistrer.");
      }
      const payload: Partial<Settings> = isConversation ? {
        enabled: settings.enabled,
        sound_enabled: settings.sound_enabled,
        preview: settings.preview,
        sound: settings.sound,
        custom_name: settings.custom_name,
        inherit: settings.inherit,
      } : usesCustomSound
        ? { ...settings, custom_name: settings.custom_name || customName || undefined }
        : settings;
      const saved = await api.patch<Settings>(endpoint, payload);
      setSettings({ ...defaults, ...saved, inherit: isConversation ? saved.inherit !== false : undefined });
      if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("spv-notification-settings-changed"));
      setNotice(t("chat.notifications.saved"));
    } catch (e: any) {
      setError(errorText(e, "Enregistrement impossible. Réessayez."));
    } finally {
      setSaving(false);
    }
  };

  const selectedSound = (field: SoundField): SoundChoice => settings[field] || "default";

  const previewSound = async (field: SoundField = activeSoundField) => {
    setError("");
    setNotice("");
    setTesting(true);
    unlockNotificationAudio();
    try {
      const trial = { ...effectiveSettings, sound: selectedSound(field), enabled: true, sound_enabled: true };
      await playNotificationSound(userId, scope, trial);
      setNotice("Lecture terminée.");
    } catch (e: any) {
      setError(errorText(e, "Lecture du son impossible."));
    } finally { setTesting(false); }
  };

  const chooseSound = async (sound: SoundChoice, field: SoundField) => {
    setActiveSoundField(field);
    if (sound === "custom") {
      if (!customAvailable) {
        importSound(field);
        return;
      }
      const trial = { ...effectiveSettings, sound, enabled: true, sound_enabled: true };
      setPlayingSound(sound);
      setError("");
      try {
        unlockNotificationAudio();
        await playNotificationSound(userId, scope, trial);
        if (isConversation) {
          const saved = await api.patch<Settings>(endpoint, { [field]: sound });
          setSettings(current => ({ ...current, [field]: saved[field] || sound, custom_name: saved.custom_name || current.custom_name }));
          if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("spv-notification-settings-changed"));
        } else {
          await saveGlobalField(field, sound);
        }
        setNotice(t("chat.notifications.sound_selected"));
      } catch (e: any) { setError(errorText(e, "Lecture du son impossible.")); }
      finally { setPlayingSound(null); }
      return;
    }
    setPlayingSound(sound);
    setError("");
    setNotice("");
    try {
      unlockNotificationAudio();
      await playNotificationSound(userId, scope, {
        ...effectiveSettings, sound, enabled: true, sound_enabled: true,
      });
      if (isConversation) {
        const saved = await api.patch<Settings>(endpoint, { [field]: sound });
        setSettings(current => ({ ...current, [field]: saved[field] || sound, inherit: saved.inherit !== false }));
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("spv-notification-settings-changed"));
      } else {
        await saveGlobalField(field, sound);
      }
      setNotice(t("chat.notifications.sound_selected"));
    } catch (e: any) {
      setError(errorText(e, "Lecture du son impossible."));
    } finally { setPlayingSound(null); }
  };

  const importSound = (field: SoundField = activeSoundField) => {
    setActiveSoundField(field);
    if (typeof document === "undefined") {
      setError("L’import de son personnalisé est disponible sur le Web.");
      return;
    }
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "audio/*";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      setImporting(true);
      setError("");
      setNotice(file.size > 4 * 1024 * 1024 ? "Préparation d’un extrait de 4 Mo maximum…" : "Vérification du fichier audio…");
      try {
        const prepared = await prepareNotificationSound(file);
        const name = prepared.trimmed ? `${file.name.replace(/\.[^.]+$/, "").slice(0, 100)}-extrait.wav` : file.name;
        await storeCustomNotificationSound(userId, scope, prepared.blob, name);
        const next = { ...settings, [field]: "custom" as const, custom_name: name.slice(0, 120) };
        if (isConversation) {
          setSettings(next);
        } else {
          await saveGlobalField(field, "custom");
          const latest = { ...globalSettingsRef.current, custom_name: name.slice(0, 120) };
          globalSettingsRef.current = latest;
          setSettings(latest);
          await storage.setItem(`spiloveure:notification-settings:${userId}`, JSON.stringify(latest));
          await api.patch(endpoint, { custom_name: name.slice(0, 120) }).catch(() => undefined);
        }
        setCustomAvailable(true);
        setCustomName(name);
        setNotice(isConversation
          ? prepared.trimmed
            ? `Extrait du début de ${Math.round(prepared.duration)} s préparé automatiquement (4 Mo maximum). Enregistrez pour l’appliquer.`
            : "Son importé sur cet appareil. Enregistrez les paramètres pour les appliquer."
          : prepared.trimmed
            ? `Extrait du début de ${Math.round(prepared.duration)} s préparé et appliqué automatiquement.`
            : "Son importé et appliqué sur cet appareil.");
      } catch (e: any) {
        setNotice("");
        setError(errorText(e, "Ce fichier audio ne peut pas être utilisé."));
      } finally { setImporting(false); }
    };
    input.click();
  };

  const enableBrowserNotifications = async () => {
    setPushBusy(true);
    setError("");
    setNotice("");
    try {
      if (isNativeAndroid) {
        const allowed = await requestNativeNotificationPermission();
        setPermission(allowed);
        const channels = await getNativeNotificationChannelSettings();
        setNativeChannels(channels);
        if (allowed === "granted") {
          setNotice("Notifications natives Android activées. Vous pouvez maintenant choisir la sonnerie réelle du téléphone ou tester l’alerte.");
        } else {
          setNotice("Autorisation non accordée. Ouvrez les paramètres système Android ci-dessous pour autoriser les notifications SPILOVEURE.");
        }
        return;
      }
      const availability = chatNotificationAvailability();
      if (!availability.canRequest) { setNotice(availability.message); return; }
      const allowed = await requestNativeNotificationPermission();
      setPermission(allowed);
      if (allowed !== "granted") {
        setNotice(allowed === "denied"
          ? chatNotificationAvailability().message
          : "La demande a été fermée sans autorisation. Cliquez à nouveau sur « Activer », puis choisissez « Autoriser » dans le navigateur. Les bannières dans le Chat restent actives.");
        return;
      }
      await ensureNotificationServiceWorker();
      if (pushConfigured && isWebPushConfigured()) {
        const token = await setupWebPush(() => {}, {
          registerToken: payload => api.post("/identity/chat/push-token", payload, { auth: false, credentials: "include" }),
        });
        setPermission(currentPermission());
        if (currentPermission() === "granted" && token) {
          setNotice("Notifications natives activées et appareil enregistré.");
          return;
        }
      }
      setNotice("Notifications natives du système activées sur ce navigateur. Touchez « Tester la notification native » pour vérifier l’affichage en haut de l’écran.");
    } catch (e: any) {
      setError(errorText(e, "Activation des notifications impossible."));
    } finally {
      setPushBusy(false);
    }
  };

  const pickSystemRingtone = async (channel: NativeChannelKind) => {
    setNativeRingtoneBusy(channel);
    setError("");
    setNotice("");
    try {
      const choice = await pickNativeNotificationRingtone(channel);
      const channels = await getNativeNotificationChannelSettings();
      setNativeChannels(channels);
      setNotice(choice.silent
        ? `Canal ${channel === "private" ? "Messages privés" : "Groupes & canaux"} réglé sur silencieux.`
        : `Sonnerie du téléphone enregistrée : ${choice.title}.`);
    } catch (e: any) {
      setError(errorText(e, "Impossible d’ouvrir le sélecteur de sonnerie du téléphone."));
    } finally {
      setNativeRingtoneBusy(null);
    }
  };

  const openSystemNotificationSettings = async (channel?: NativeChannelKind) => {
    setError("");
    setNotice("");
    try {
      const opened = await openNativeNotificationSettings(channel);
      if (!opened) setError("Les paramètres système de notification ne sont disponibles que dans l’application Android.");
    } catch (e: any) {
      setError(errorText(e, "Impossible d’ouvrir les paramètres système du téléphone."));
    }
  };

  const testNativeNotification = async () => {
    setNativeTestBusy(true);
    setError("");
    setNotice("");
    try {
      let current = await getNativeNotificationPermission();
      if (current !== "granted") {
        current = await requestNativeNotificationPermission();
        setPermission(current);
      }
      if (current !== "granted") {
        setError("Autorisez d’abord les notifications natives pour afficher l’alerte système.");
        return;
      }
      const channel: NativeChannelKind = activeSoundField === "sound_group" ? "group" : "private";
      const result = await showNativeChatNotification({
        conversationId: conversationId || "",
        title: "SPILOVEURE Chat",
        body: "Notification native active — vos messages apparaîtront ici en haut de l’écran.",
        soundEnabled: settings.sound_enabled,
        channel,
        test: true,
      });
      if (result.delivered) {
        if (!isNativeAndroid && settings.sound_enabled) {
          unlockNotificationAudio();
          void playNotificationSound(userId, scope, {
            ...effectiveSettings,
            sound: selectedSound(activeSoundField),
            enabled: true,
            sound_enabled: true,
          }).catch(() => undefined);
        }
        setNotice("Notification native envoyée en haut de l’écran.");
      } else {
        setError("Le système n’a pas pu afficher la notification native. Vérifiez que « Ne pas déranger » ou le blocage système est désactivé.");
      }
    } catch (e: any) {
      setError(errorText(e, "Impossible d’afficher la notification native."));
    } finally {
      setNativeTestBusy(false);
    }
  };

  const toggleRow = (label: string, description: string, value: boolean, onPress: () => void, testID: string, disabled = controlsDisabled) => (
    <TouchableOpacity onPress={onPress} disabled={disabled} style={[styles.settingRow, disabled && styles.disabled]} accessibilityRole="checkbox" accessibilityState={{ checked: value, disabled }} testID={testID}>
      <View style={styles.copy}><Text style={styles.rowTitle}>{label}</Text><Text style={styles.help}>{description}</Text></View>
      <Ionicons name={value ? "checkbox" : "square-outline"} size={21} color={value ? blue : muted} />
    </TouchableOpacity>
  );

  const renderSoundPicker = (field: SoundField, label: string) => (
    <View key={field}>
      <Text style={[styles.label, controlsDisabled && styles.faded]}>{label}</Text>
      <View style={[styles.soundList, controlsDisabled && styles.disabled]} testID={field === "sound" ? "messenger-notification-sound-options" : `messenger-notification-sound-options-${field}`}>
        {BUILT_IN_NOTIFICATION_SOUNDS.map(sound => <TouchableOpacity
          key={sound}
          onPress={() => void chooseSound(sound, field)}
          disabled={controlsDisabled || !!playingSound || importing}
          style={styles.soundRow}
          accessibilityRole="radio"
          accessibilityState={{ checked: selectedSound(field) === sound, disabled: controlsDisabled || !!playingSound }}
          testID={field === "sound" ? `messenger-notification-sound-${sound}` : `messenger-notification-${field}-${sound}`}
        >
          <View style={styles.soundName}>
            {playingSound === sound ? <ActivityIndicator size="small" color={blue} /> : <Ionicons name="play-circle-outline" size={22} color={blue} />}
            <Text style={styles.soundRowText}>{t(SOUND_LABEL_KEYS[sound])}</Text>
          </View>
          <Ionicons name={selectedSound(field) === sound ? "radio-button-on" : "radio-button-off"} size={21} color={selectedSound(field) === sound ? "#20b879" : "#96a0ae"} />
        </TouchableOpacity>)}
        <TouchableOpacity
          onPress={() => void chooseSound("custom", field)}
          disabled={controlsDisabled || !!playingSound || importing}
          style={styles.soundRow}
          accessibilityRole="radio"
          accessibilityState={{ checked: selectedSound(field) === "custom", disabled: controlsDisabled }}
          testID={field === "sound" ? "messenger-notification-sound-custom" : `messenger-notification-${field}-custom`}
        >
          <View style={styles.soundName}>
            {playingSound === "custom" ? <ActivityIndicator size="small" color={blue} /> : <Ionicons name="play-circle-outline" size={22} color={blue} />}
            <Text style={styles.soundRowText}>{t(SOUND_LABEL_KEYS.custom)}</Text>
          </View>
          <Ionicons name={selectedSound(field) === "custom" ? "radio-button-on" : "radio-button-off"} size={21} color={selectedSound(field) === "custom" ? "#20b879" : "#96a0ae"} />
        </TouchableOpacity>
      </View>
    </View>
  );

  const globalSwitch = (label: string, description: string, key: keyof Settings) => (
    <View style={styles.globalSwitchRow} key={String(key)}>
      <View style={styles.copy}>
        <Text style={styles.globalRowTitle}>{label}</Text>
        {description ? <Text style={styles.globalRowHelp}>{description}</Text> : null}
      </View>
      <Switch
        value={Boolean(settings[key])}
        onValueChange={value => void saveGlobalField(key, value as Settings[typeof key])}
        trackColor={{ false: "#c5c9ce", true: "#299be1" }}
        thumbColor="#ffffff"
        accessibilityLabel={label}
        testID={`messenger-global-notification-${String(key)}`}
      />
    </View>
  );
  const globalSection = (title: string, _icon: keyof typeof Ionicons.glyphMap, children: React.ReactNode, hint?: string) => (
    <View style={styles.globalSection}>
      <Text style={styles.globalSectionHeading}>{title}</Text>
      {hint ? <Text style={styles.sectionHint}>{hint}</Text> : null}
      {children}
    </View>
  );
  const categoryRows = [
    { key: "private_enabled" as const, exceptionKey: "private_exceptions" as const, title: "Échanges privés", status: "Activées", icon: "person-circle-outline" as const, chats: conversations.filter(c => c.kind === "private" && !c.is_saved) },
    { key: "groups_enabled" as const, exceptionKey: "groups_exceptions" as const, title: "Groupes", status: "Activées", icon: "people-outline" as const, chats: conversations.filter(c => c.kind === "group") },
    { key: "channels_enabled" as const, exceptionKey: "channels_exceptions" as const, title: "Canaux", status: "Activées", icon: "megaphone-outline" as const, chats: conversations.filter(c => c.kind === "channel") },
    { key: "stories_enabled" as const, exceptionKey: "stories_exceptions" as const, title: "Actus", status: "Désactivées", icon: "play-circle-outline" as const, chats: [] as Conversation[] },
    { key: "reactions_enabled" as const, title: "Réactions", status: "Messages, Actus", icon: "heart-outline" as const, chats: [] as Conversation[] },
  ];
  const storyContacts = Array.from(new Map(
    conversations.flatMap(chat => chat.member_profiles || [])
      .filter(person => person.id !== userId)
      .map(person => [person.id, person]),
  ).values());
  const normalizedSearch = exceptionSearch.trim().toLocaleLowerCase("fr-FR").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const privateIdentifierQuery = exceptionSearch.includes("@")
    || (exceptionSearch.replace(/\D/g, "").length >= 3 && !/[a-z]/i.test(exceptionSearch));
  const remoteContactIds = new Set(contactMatches.map(person => person.id));
  const renderExceptionRow = (id: string, title: string, exceptionKey: "private_exceptions" | "groups_exceptions" | "channels_exceptions" | "stories_exceptions") => {
    const override = settings[exceptionKey][id];
    const categoryDefault = exceptionKey === "private_exceptions" ? settings.private_enabled
      : exceptionKey === "groups_exceptions" ? settings.groups_enabled
        : exceptionKey === "channels_exceptions" ? settings.channels_enabled : settings.stories_enabled;
    const nextOverride = override === undefined ? !categoryDefault : override === !categoryDefault ? categoryDefault : undefined;
    const stateLabel = override === undefined ? "Par défaut" : override ? "Notifications activées" : "En sourdine";
    return <TouchableOpacity key={id} style={styles.exceptionRow} onPress={() => {
      const next = { ...settings[exceptionKey] };
      if (nextOverride === undefined) delete next[id]; else next[id] = nextOverride;
      void saveGlobalField(exceptionKey, next);
    }} accessibilityRole="button" accessibilityLabel={`${title}, ${stateLabel}`} testID={`messenger-notification-exception-${exceptionKey}-${id}`}>
      <View style={styles.exceptionAvatar}><Text style={styles.exceptionInitial}>{title.trim().slice(0, 1).toLocaleUpperCase("fr-FR") || "S"}</Text></View>
      <Text numberOfLines={1} style={styles.exceptionName}>{title}</Text>
      <Text style={[styles.exceptionState, override === undefined && styles.exceptionDefault]}>{stateLabel}</Text>
      <Ionicons name={override === undefined ? "options-outline" : override ? "notifications-outline" : "notifications-off-outline"} size={17} color={override === undefined ? muted : blue} />
    </TouchableOpacity>;
  };
  const referenceChoice = (
    label: string,
    value: string,
    expandedKey: string,
    choices: { value: string; label: string; onChoose: () => void }[],
    testID: string,
  ) => <>
    <TouchableOpacity
      style={styles.choiceSettingRow}
      onPress={() => setExpandedChoice(current => current === expandedKey ? null : expandedKey)}
      accessibilityRole="button"
      accessibilityState={{ expanded: expandedChoice === expandedKey }}
      testID={testID}
    >
      <Text style={styles.choiceSettingLabel}>{label}</Text>
      <Text style={styles.choiceSettingValue}>{choices.find(choice => choice.value === value)?.label ?? value}</Text>
      <Ionicons name={expandedChoice === expandedKey ? "chevron-up" : "chevron-forward"} size={17} color={muted} />
    </TouchableOpacity>
    {expandedChoice === expandedKey && <View style={styles.inlineChoices}>
      {choices.map(choice => <TouchableOpacity key={choice.value} onPress={choice.onChoose} style={styles.inlineChoice}>
        <Text style={styles.inlineChoiceText}>{choice.label}</Text>
        <Ionicons name={value === choice.value ? "radio-button-on" : "radio-button-off"} size={19} color={blue} />
      </TouchableOpacity>)}
    </View>}
  </>;
  const renderGlobalSettings = () => <>
    {globalSection("Afficher les notifications de", "notifications-outline", <>
      {globalSwitch("Tous les comptes", "", "enabled")}
    </>)}
    <Text style={styles.referenceFootnote}>Désactivez ceci pour ne recevoir que les notifications du compte que vous utilisez actuellement.</Text>

    {globalSection("Notifications pour les échanges", "chatbubbles-outline", <>
      {categoryRows.map(item => {
        const active = Boolean(settings[item.key]);
        const exceptionKey = item.key === "private_enabled" ? "private_exceptions"
          : item.key === "groups_enabled" ? "groups_exceptions"
            : item.key === "channels_enabled" ? "channels_exceptions"
              : item.key === "stories_enabled" ? "stories_exceptions" : null;
        const exceptionCount = exceptionKey ? Object.keys(settings[exceptionKey]).length : 0;
        const status = item.key === "reactions_enabled"
          ? item.status
          : `${active ? "Activées" : "Désactivées"}${exceptionKey ? `, ${exceptionCount} exceptions` : ""}`;
        const canExpand = exceptionKey !== null;
        const expanded = expandedExceptions === item.key;
        const entries: Array<{ id: string; title: string; personIds: string[]; searchable: string }> = item.key === "stories_enabled"
          ? storyContacts.map(person => ({ id: person.id, title: person.username, personIds: [person.id], searchable: person.username }))
          : canExpand ? item.chats.map(chat => ({
            id: chat.id,
            title: chat.title,
            personIds: (chat.member_profiles || []).filter(person => person.id !== userId).map(person => person.id),
            searchable: [chat.title, ...(chat.member_profiles || []).map(person => person.username)].join(" "),
          })) : [];
        const filteredEntries = normalizedSearch
          ? entries.filter(entry => {
            const searchable = entry.searchable
              .toLocaleLowerCase("fr-FR").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            return searchable.includes(normalizedSearch) || entry.personIds.some(id => remoteContactIds.has(id));
          })
          : entries;
        const shownEntries = filteredEntries.slice(0, 5);
        const exceptionRows = shownEntries.map(entry => renderExceptionRow(entry.id, entry.title, exceptionKey!));
        return <View key={item.key}>
          <View style={styles.categoryRow}>
            <TouchableOpacity style={styles.categoryTapArea}
              onPress={() => {
                if (!canExpand) return;
                setExpandedExceptions(expandedExceptions === item.key ? null : item.key);
                setExceptionSearch("");
                setContactMatches([]);
                setContactSearchUnavailable(false);
              }}
              disabled={!canExpand} accessibilityRole={canExpand ? "button" : undefined}
              accessibilityState={canExpand ? { expanded } : undefined}
              testID={`messenger-global-exceptions-toggle-${item.key}`}>
              <Ionicons name={item.icon} size={22} color="#16191d" />
              <View style={styles.copy}>
                <Text style={styles.globalRowTitle}>{item.title}</Text>
                <Text style={styles.globalRowHelp}>{status}</Text>
              </View>
              {canExpand ? <Ionicons name={expanded ? "chevron-up" : "chevron-forward"} size={17} color={muted} /> : null}
            </TouchableOpacity>
            <Switch value={active} onValueChange={value => void saveGlobalField(item.key, value)} disabled={!settings.enabled}
              trackColor={{ false: "#c5c9ce", true: "#299be1" }} thumbColor="#ffffff"
              accessibilityLabel={item.title} testID={`messenger-global-category-${item.key}`} />
          </View>
          {canExpand && expanded && <View style={styles.inlineExceptionPanel}>
            <Text style={styles.inlineExceptionTitle}>Notifications pour cette catégorie</Text>
            <View style={styles.audienceActions}>
              <TouchableOpacity onPress={() => {
                void saveGlobalPatch({ [item.key]: true, [exceptionKey!]: {} } as Partial<Settings>);
              }} style={styles.audienceButton} accessibilityLabel="Activer les notifications pour tout le monde" testID={`messenger-notification-exceptions-everyone-${item.key}`}><Text style={styles.audienceButtonText}>Tout le monde</Text></TouchableOpacity>
              <TouchableOpacity onPress={() => {
                void saveGlobalPatch({ [item.key]: false, [exceptionKey!]: {} } as Partial<Settings>);
              }} style={styles.audienceButton} accessibilityLabel="Désactiver les notifications pour tout le monde" testID={`messenger-notification-exceptions-nobody-${item.key}`}><Text style={styles.audienceButtonText}>Personne</Text></TouchableOpacity>
            </View>
            <Text style={styles.inlineExceptionHint}>Touchez un contact pour créer ou retirer une exception individuelle.</Text>
            <View style={styles.exceptionSearchWrap}>
              <Ionicons name="search-outline" size={17} color={muted} />
              <TextInput
                value={exceptionSearch}
                onChangeText={setExceptionSearch}
                placeholder="Nom d’utilisateur, e-mail ou numéro de téléphone"
                placeholderTextColor={muted}
                style={styles.exceptionSearchInput}
                accessibilityLabel={`Rechercher dans ${item.title}`}
                testID={`messenger-notification-exception-search-${item.key}`}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
              />
              {contactSearchLoading ? <ActivityIndicator size="small" color={blue} /> : null}
              {!!exceptionSearch && <TouchableOpacity onPress={() => setExceptionSearch("")} accessibilityRole="button" accessibilityLabel="Effacer la recherche" testID={`messenger-notification-exception-search-clear-${item.key}`}>
                <Ionicons name="close-circle" size={17} color={muted} />
              </TouchableOpacity>}
            </View>
            {contactSearchUnavailable && privateIdentifierQuery && <Text style={styles.searchBackendNote} accessibilityRole="alert" testID="messenger-notification-contact-search-unavailable">
              La recherche par e-mail ou téléphone nécessite une mise à jour du serveur. Les noms restent recherchés sur cet appareil.
            </Text>}
            {exceptionRows.length ? exceptionRows : <Text style={styles.emptyExceptions}>
              {normalizedSearch ? "Aucun résultat pour cette recherche." : "Aucune discussion disponible dans cette catégorie."}
            </Text>}
            {filteredEntries.length > 5 && <Text style={styles.refineSearchHint} testID={`messenger-notification-exception-refine-${item.key}`}>
              {exceptionSearch.trim() ? "Plusieurs résultats — précisez votre recherche." : "Plus de discussions — recherchez un nom pour affiner."}
            </Text>}
          </View>}
        </View>;
      })}
    </>)}
    {globalSection("Appels", "call-outline", <>
      {referenceChoice("Vibreur", String(settings.call_vibration), "call_vibration", [
        { value: "default", label: "Par défaut", onChoose: () => { void saveGlobalField("call_vibration", "default"); setExpandedChoice(null); } },
        { value: "on", label: "Activé", onChoose: () => { void saveGlobalField("call_vibration", "on"); setExpandedChoice(null); } },
        { value: "off", label: "Désactivé", onChoose: () => { void saveGlobalField("call_vibration", "off"); setExpandedChoice(null); } },
      ], "messenger-notification-call-vibration")}
      {referenceChoice("Sonnerie", settings.call_sound, "call_sound",
        BUILT_IN_NOTIFICATION_SOUNDS.filter(value => value !== "custom").map(value => ({
          value, label: t(SOUND_LABEL_KEYS[value]), onChoose: () => { void saveGlobalField("call_sound", value); setExpandedChoice(null); },
        })), "messenger-notification-call-sound")}
      <Text style={styles.sectionHint}>Les appels audio ne sont pas encore disponibles dans le Chat. Ce réglage est conservé pour leur activation.</Text>
    </>)}
    {globalSection("Compteur de notifications", "albums-outline", <>
      {globalSwitch("Afficher le compteur", "", "show_badge")}
      {globalSwitch("Inclure les échanges mutés", "", "include_muted")}
      {globalSwitch("Compter les messages non lus", "", "count_unread")}
    </>)}
    {globalSection("Notifications dans l’application", "phone-portrait-outline", <>
      {globalSwitch("Sons dans l’application", "", "in_app_sound")}
      {globalSwitch("Vibrations dans l’application", "", "in_app_vibration")}
      {globalSwitch("Aperçu dans l’application", "", "in_app_preview")}
      {globalSwitch("Sons dans l’échange", "", "in_chat_sound")}
      {globalSwitch("Notifications sur écran", "Afficher les notifications pendant que vous êtes dans l’application.", "on_screen_notifications")}
    </>)}
    {globalSection("Événements", "sparkles-outline", <>
      {globalSwitch("Un contact a rejoint SPILOVEURE", "", "contact_joined")}
      {globalSwitch("Messages épinglés", "", "pinned_messages")}
    </>)}
    {globalSection("Autres", "sync-outline", <>
      {globalSwitch("Maintenir l’application active", "Redémarrer l’application lorsqu’elle est arrêtée. Activez pour des notifications fiables.", "keep_app_active")}
      {globalSwitch("Connexion en arrière-plan", "Maintenir une connexion en arrière-plan à faible impact pour les notifications.", "background_connection")}
      {referenceChoice("Répéter les notifications", settings.repeat_interval_minutes === 0 ? "0" : String(settings.repeat_interval_minutes), "repeat_interval_minutes", [0, 5, 10, 15, 30, 60, 120].map(value => ({
        value: String(value),
        label: value === 0 ? "Désactivé" : value === 60 ? "1 heure" : value === 120 ? "2 heures" : `${value} min`,
        onChoose: () => { void saveGlobalField("repeat_interval_minutes", value as Settings["repeat_interval_minutes"]); setExpandedChoice(null); },
      })), "messenger-notification-repeat")}
      <TouchableOpacity style={styles.disclosureRow} onPress={() => setSystemDetailsOpen(value => !value)} accessibilityRole="button" accessibilityState={{ expanded: systemDetailsOpen }}>
        <Text style={styles.rowTitle}>Notifications système</Text>
        <Ionicons name={systemDetailsOpen ? "chevron-up" : "chevron-down"} size={18} color={muted} />
      </TouchableOpacity>
      {systemDetailsOpen && <View style={styles.pushBox} testID="messenger-native-notification-box">
        <Text style={styles.rowTitle}>{isNativeAndroid ? "Notifications natives du téléphone (Android)" : "Notifications du navigateur"}</Text>
        <Text style={styles.help}>Autorisation : {permission === "granted" ? "accordée" : permission === "denied" ? (isNativeAndroid ? "refusée dans Android" : "refusée dans le navigateur") : permission === "default" ? "non demandée" : "non prise en charge"}.</Text>
        <Text style={styles.help} testID="messenger-notification-availability">{notificationAvailability.message}</Text>
        {isNativeAndroid && nativeChannels && <View style={styles.nativeChannelsBox}>
          <Text style={styles.help}>Sonnerie téléphone (privés) : {nativeChannels.privateSoundTitle || "Sonnerie par défaut"}</Text>
          <Text style={styles.help}>Sonnerie téléphone (groupes) : {nativeChannels.groupSoundTitle || "Sonnerie par défaut"}</Text>
          <TouchableOpacity onPress={() => void pickSystemRingtone("private")} disabled={!!nativeRingtoneBusy} style={styles.secondaryButton} testID="messenger-notification-pick-ringtone-private"><Ionicons name="musical-notes-outline" size={17} color={blue} /><Text style={styles.secondaryText}>Choisir la sonnerie du téléphone (privés)</Text></TouchableOpacity>
          <TouchableOpacity onPress={() => void pickSystemRingtone("group")} disabled={!!nativeRingtoneBusy} style={styles.secondaryButton} testID="messenger-notification-pick-ringtone-group"><Ionicons name="musical-notes-outline" size={17} color={blue} /><Text style={styles.secondaryText}>Choisir la sonnerie du téléphone (groupes)</Text></TouchableOpacity>
          <TouchableOpacity onPress={() => void openSystemNotificationSettings()} style={styles.secondaryButton} testID="messenger-notification-open-android-settings"><Ionicons name="settings-outline" size={17} color={blue} /><Text style={styles.secondaryText}>Paramètres système Android</Text></TouchableOpacity>
        </View>}
        {!isNativeAndroid && <Text style={styles.help}>Les alertes système dépendent de l’autorisation du navigateur. Les réglages uniquement contrôlés par l’appareil ne sont pas présentés comme des options du Chat.</Text>}
        <TouchableOpacity onPress={enableBrowserNotifications} disabled={pushBusy || !notificationAvailability.canRequest} style={[styles.secondaryButton, !notificationAvailability.canRequest && styles.disabled]} testID="messenger-notification-enable-browser">
          {pushBusy ? <ActivityIndicator size="small" color={blue} /> : <Ionicons name="notifications-outline" size={17} color={blue} />}
          <Text style={[styles.secondaryText, { flexShrink: 1 }]}>{pushBusy ? "Activation…" : notificationAvailability.action}</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => void testNativeNotification()} disabled={nativeTestBusy || permission === "unsupported"} style={[styles.secondaryButton, permission === "unsupported" && styles.disabled]} testID="messenger-notification-test-native">
          {nativeTestBusy ? <ActivityIndicator size="small" color={blue} /> : <Ionicons name="notifications-circle-outline" size={17} color={blue} />}
          <Text style={[styles.secondaryText, { flexShrink: 1 }]}>{nativeTestBusy ? "Envoi…" : "Tester la notification native"}</Text>
        </TouchableOpacity>
      </View>}
    </>)}
    {globalSection("Sons des messages", "musical-notes-outline", <>
      <TouchableOpacity style={styles.disclosureRow} onPress={() => setSoundDetailsOpen(value => !value)} accessibilityRole="button" accessibilityState={{ expanded: soundDetailsOpen }}>
        <Text style={styles.rowTitle}>Réglages des sons</Text>
        <Ionicons name={soundDetailsOpen ? "chevron-up" : "chevron-down"} size={18} color={muted} />
      </TouchableOpacity>
      {soundDetailsOpen && <>
        {globalSwitch("Activer les sons des notifications", "", "sound_enabled")}
        {globalSwitch("Afficher l’aperçu des messages", "", "preview")}
        {renderSoundPicker("sound_private", t("chat.notifications.sound_private"))}
        {renderSoundPicker("sound_group", t("chat.notifications.sound_group"))}
        <Text style={styles.disclaimer}>{t("chat.notifications.sound_web_note")}</Text>
        {(settings.sound_private === "custom" || settings.sound_group === "custom") && <View style={styles.customBox}>
        <Text style={styles.help}>{customAvailable ? t("chat.notifications.custom_available", { name: customName || settings.custom_name || t("chat.notifications.sound_custom") }) : t("chat.notifications.custom_missing")}</Text>
        <Text style={styles.help}>{t("chat.notifications.custom_limit")}</Text>
        <TouchableOpacity onPress={() => importSound(activeSoundField)} disabled={importing} style={styles.secondaryButton} testID="messenger-notification-import-sound">
          {importing ? <ActivityIndicator size="small" color={blue} /> : <Ionicons name="attach-outline" size={17} color={blue} />}
          <Text style={styles.secondaryText}>{importing ? t("chat.notifications.custom_prepare") : customAvailable ? t("chat.notifications.custom_replace") : t("chat.notifications.custom_import")}</Text>
        </TouchableOpacity>
        {customAvailable && <TouchableOpacity onPress={async () => {
          try {
            await removeCustomNotificationSound(userId, scope);
            setCustomAvailable(false);
            setCustomName("");
            await saveGlobalPatch({ sound_private: "default", sound_group: "default", custom_name: "" });
            setNotice("Son retiré de cet appareil.");
          }
          catch (e: any) { setError(errorText(e, "Suppression impossible.")); }
        }} style={styles.removeButton} testID="messenger-notification-remove-sound"><Text style={styles.removeText}>{t("chat.notifications.custom_remove")}</Text></TouchableOpacity>}
        </View>}
        <TouchableOpacity onPress={() => void previewSound(activeSoundField)} disabled={testing || importing} style={[styles.secondaryButton, styles.testButton]} testID="messenger-notification-test-sound">
          {testing ? <ActivityIndicator size="small" color={blue} /> : <Ionicons name="play-outline" size={17} color={blue} />}
          <Text style={styles.secondaryText}>{testing ? t("chat.notifications.testing") : t("chat.notifications.test")}</Text>
        </TouchableOpacity>
      </>}
    </>)}
    {globalSection("Réinitialiser", "refresh-outline", <>
      <TouchableOpacity onPress={resetGlobal} style={styles.resetRow} testID="messenger-notification-reset">
        <Text style={styles.rowTitle}>Réinitialiser toutes les notifications</Text>
        <Text style={styles.help}>Annuler tous les réglages personnalisés pour les contacts, groupes et canaux.</Text>
      </TouchableOpacity>
    </>)}
    {error ? <Text accessibilityRole="alert" style={styles.error} testID="messenger-notification-error">{error}</Text> : null}
    {notice ? <Text style={styles.success} testID="messenger-notification-notice">{notice}</Text> : null}
  </>;

  if (!isConversation) {
    return <View style={styles.globalPage} testID="messenger-global-notification-settings">
      {loading
        ? <View style={styles.loading}><ActivityIndicator color={blue} /><Text style={styles.help}>{t("chat.notifications.loading")}</Text></View>
        : renderGlobalSettings()}
    </View>;
  }

  return <View style={styles.wrapper} testID="messenger-conversation-notification-settings">
    <TouchableOpacity onPress={() => setOpen(value => !value)} style={styles.collapsible} accessibilityRole="button" accessibilityState={{ expanded: open }} testID={isConversation ? "messenger-conversation-notification-settings-toggle" : "messenger-global-notification-settings-toggle"}>
      <View style={styles.headingIcon}><Ionicons name="notifications-outline" size={17} color={blue} /></View>
      <View style={styles.headingCopy}><Text style={styles.heading}>{t("chat.notifications.heading_conversation")}</Text><Text style={styles.headingSub}>{t("chat.notifications.subtitle_conversation")}</Text></View>
      <Ionicons name={open ? "chevron-up" : "chevron-down"} size={18} color={muted} />
    </TouchableOpacity>
    {open && <View style={styles.body}>
      {loading ? <View style={styles.loading}><ActivityIndicator color={blue} /><Text style={styles.help}>{t("chat.notifications.loading")}</Text></View> : <>
        {toggleRow(t("chat.notifications.inherit"), t("chat.notifications.inherit_desc"), settings.inherit !== false, () => change({ inherit: settings.inherit === false }), "messenger-notification-inherit", false)}
        {controlsDisabled && <Text style={styles.inheritNote}>{t("chat.notifications.inherited_note")}</Text>}
        {toggleRow(t("chat.notifications.enabled"), t("chat.notifications.enabled_desc"), settings.enabled, () => change({ enabled: !settings.enabled }), "messenger-notification-enabled")}
        {toggleRow(t("chat.notifications.play_sound"), t("chat.notifications.play_sound_desc"), settings.sound_enabled, () => change({ sound_enabled: !settings.sound_enabled }), "messenger-notification-sound-enabled")}
        {toggleRow(t("chat.notifications.preview"), t("chat.notifications.preview_desc"), settings.preview, () => change({ preview: !settings.preview }), "messenger-notification-preview")}

        {renderSoundPicker("sound", t("chat.notifications.sound"))}
        <Text style={styles.disclaimer}>{t("chat.notifications.sound_web_note")}</Text>
        {(isConversation ? settings.sound === "custom" : settings.sound_private === "custom" || settings.sound_group === "custom") && <View style={styles.customBox}>
          <Text style={styles.help}>{customAvailable ? t("chat.notifications.custom_available", { name: customName || settings.custom_name || t("chat.notifications.sound_custom") }) : t("chat.notifications.custom_missing")}</Text>
          <Text style={styles.help}>{t("chat.notifications.custom_limit")}</Text>
          <TouchableOpacity onPress={() => importSound(activeSoundField)} disabled={controlsDisabled || importing} style={styles.secondaryButton} testID="messenger-notification-import-sound">{importing ? <ActivityIndicator size="small" color={blue} /> : <Ionicons name="attach-outline" size={17} color={blue} />}<Text style={styles.secondaryText}>{importing ? t("chat.notifications.custom_prepare") : customAvailable ? t("chat.notifications.custom_replace") : t("chat.notifications.custom_import")}</Text></TouchableOpacity>
          {customAvailable && <TouchableOpacity onPress={async () => {
            try {
              await removeCustomNotificationSound(userId, scope);
              setCustomAvailable(false); setCustomName("");
              change(isConversation
                ? { sound: "default", custom_name: "" }
                : { sound_private: "default", sound_group: "default", custom_name: "" });
              setNotice("Son retiré de cet appareil. Enregistrez les paramètres pour appliquer le changement.");
            } catch (e: any) { setError(errorText(e, "Suppression impossible.")); }
          }} disabled={controlsDisabled} style={styles.removeButton} testID="messenger-notification-remove-sound"><Text style={styles.removeText}>{t("chat.notifications.custom_remove")}</Text></TouchableOpacity>}
        </View>}
        <TouchableOpacity onPress={() => previewSound(activeSoundField)} disabled={controlsDisabled || testing || importing} style={[styles.secondaryButton, styles.testButton, controlsDisabled && styles.disabled]} testID="messenger-notification-test-sound">{testing ? <ActivityIndicator size="small" color={blue} /> : <Ionicons name="play-outline" size={17} color={blue} />}<Text style={styles.secondaryText}>{testing ? t("chat.notifications.testing") : t("chat.notifications.test")}</Text></TouchableOpacity>

        <View style={styles.pushBox} testID="messenger-native-notification-box">
          <Text style={styles.rowTitle}>{isNativeAndroid ? "Notifications natives du téléphone (Android)" : "Notifications natives du système (Web)"}</Text>
          <Text style={styles.help}>Autorisation : {permission === "granted" ? "accordée" : permission === "denied" ? (isNativeAndroid ? "refusée dans Android" : "refusée dans le navigateur") : permission === "default" ? "non demandée" : "non prise en charge"}.</Text>
          <Text style={styles.help} testID="messenger-notification-availability">{notificationAvailability.message}</Text>
          {isNativeAndroid && nativeChannels && <View style={styles.nativeChannelsBox}>
            <Text style={styles.help}>Sonnerie téléphone (privés) : {nativeChannels.privateSoundTitle || "Sonnerie par défaut"}</Text>
            <Text style={styles.help}>Sonnerie téléphone (groupes) : {nativeChannels.groupSoundTitle || "Sonnerie par défaut"}</Text>
            <TouchableOpacity onPress={() => void pickSystemRingtone("private")} disabled={!!nativeRingtoneBusy} style={styles.secondaryButton} testID="messenger-notification-pick-ringtone-private">
              {nativeRingtoneBusy === "private" ? <ActivityIndicator size="small" color={blue} /> : <Ionicons name="musical-notes-outline" size={17} color={blue} />}
              <Text style={styles.secondaryText}>Choisir la sonnerie du téléphone (privés)</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => void pickSystemRingtone("group")} disabled={!!nativeRingtoneBusy} style={styles.secondaryButton} testID="messenger-notification-pick-ringtone-group">
              {nativeRingtoneBusy === "group" ? <ActivityIndicator size="small" color={blue} /> : <Ionicons name="musical-notes-outline" size={17} color={blue} />}
              <Text style={styles.secondaryText}>Choisir la sonnerie du téléphone (groupes)</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => void openSystemNotificationSettings(activeSoundField === "sound_group" ? "group" : "private")} style={styles.secondaryButton} testID="messenger-notification-open-android-settings">
              <Ionicons name="settings-outline" size={17} color={blue} />
              <Text style={styles.secondaryText}>Paramètres système Android</Text>
            </TouchableOpacity>
          </View>}
          {!isNativeAndroid && <Text style={styles.help}>Les notifications natives apparaissent en haut de l’écran quand le Chat est ouvert en arrière-plan ou dans un autre onglet.</Text>}
          <TouchableOpacity onPress={enableBrowserNotifications} disabled={pushBusy || !notificationAvailability.canRequest} style={[styles.secondaryButton, !notificationAvailability.canRequest && styles.disabled]} testID="messenger-notification-enable-browser">
            {pushBusy ? <ActivityIndicator size="small" color={blue} /> : <Ionicons name="notifications-outline" size={17} color={blue} />}
            <Text style={[styles.secondaryText, { flexShrink: 1 }]}>{pushBusy ? "Activation…" : notificationAvailability.action}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => void testNativeNotification()} disabled={nativeTestBusy || permission === "unsupported"} style={[styles.secondaryButton, permission === "unsupported" && styles.disabled]} testID="messenger-notification-test-native">
            {nativeTestBusy ? <ActivityIndicator size="small" color={blue} /> : <Ionicons name="notifications-circle-outline" size={17} color={blue} />}
            <Text style={[styles.secondaryText, { flexShrink: 1 }]}>{nativeTestBusy ? "Envoi…" : "Tester la notification native"}</Text>
          </TouchableOpacity>
        </View>
        <TouchableOpacity onPress={() => {
          if (typeof window !== "undefined") window.open(`${window.location.origin}/messenger`, "_blank", "noopener,noreferrer");
        }} style={styles.secondaryButton} testID="messenger-notification-open-tab"><Ionicons name="open-outline" size={17} color={blue} /><Text style={styles.secondaryText}>{t("chat.notifications.open_tab")}</Text></TouchableOpacity>
        {error ? <Text accessibilityRole="alert" style={styles.error} testID="messenger-notification-error">{error}</Text> : null}
        {notice ? <Text style={styles.success} testID="messenger-notification-notice">{notice}</Text> : null}
        {!loaded && <TouchableOpacity onPress={load} style={styles.secondaryButton}><Text style={styles.secondaryText}>{t("chat.notifications.retry")}</Text></TouchableOpacity>}
        <TouchableOpacity onPress={save} disabled={saving || !loaded || importing} style={[styles.saveButton, (saving || !loaded || importing) && styles.disabled]} testID="messenger-notification-save">
          {saving ? <ActivityIndicator size="small" color="#fff" /> : null}<Text style={styles.saveText}>{saving ? t("chat.notifications.saving") : t("chat.notifications.save")}</Text>
        </TouchableOpacity>
      </>}
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  globalPage: { width: "100%", paddingBottom: 12 },
  wrapper: { borderWidth: 1, borderColor: chatVisual.border, borderRadius: 17, backgroundColor: chatVisual.surface, marginVertical: 10, overflow: "hidden" },
  collapsible: { minHeight: 66, flexDirection: "row", alignItems: "center", paddingHorizontal: 15, gap: 11 },
  headingIcon: { width: 36, height: 36, borderRadius: 13, backgroundColor: chatVisual.surfaceBlue, alignItems: "center", justifyContent: "center" },
  headingCopy: { flex: 1 }, heading: { color: ink, fontWeight: "800", fontSize: 13 }, headingSub: { color: muted, fontSize: 11, marginTop: 2 },
  body: { paddingHorizontal: 15, paddingBottom: 15, borderTopWidth: 1, borderColor: "#e8edf3" },
  loading: { minHeight: 80, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  settingRow: { minHeight: 58, flexDirection: "row", alignItems: "center", gap: 10, borderBottomWidth: 1, borderColor: "#e9eef4", paddingVertical: 8 },
  copy: { flex: 1 }, rowTitle: { color: ink, fontSize: 12, fontWeight: "800" }, help: { color: muted, fontSize: 11, lineHeight: 16, marginTop: 3 },
  disabled: { opacity: .45 }, inheritNote: { color: blue, fontSize: 11, lineHeight: 16, backgroundColor: "#f2f6fd", borderRadius: 9, padding: 9, marginTop: 9 },
  label: { color: ink, fontSize: 12, fontWeight: "800", marginTop: 13, marginBottom: 7 }, faded: { opacity: .5 },
  soundList: { borderTopWidth: 1, borderColor: "#edf0f4" },
  soundRow: { minHeight: 50, flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderBottomWidth: 1, borderColor: "#e9eef4", paddingHorizontal: 4 },
  soundName: { flexDirection: "row", alignItems: "center", gap: 10 },
  soundRowText: { color: ink, fontSize: 13, fontWeight: "600" },
  customBox: { backgroundColor: "#f5f8fc", borderWidth: 1, borderColor: "#e4eaf1", borderRadius: 12, padding: 11, marginTop: 9 },
  secondaryButton: { minHeight: 38, alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 12, borderRadius: 11, backgroundColor: "#edf4ff", marginTop: 8 },
  secondaryText: { color: blue, fontSize: 11, fontWeight: "800" }, removeButton: { alignSelf: "flex-start", paddingVertical: 7 }, removeText: { color: "#bf3e45", fontSize: 11, fontWeight: "700" },
  disclaimer: { color: muted, fontSize: 10, lineHeight: 15, marginTop: 10 }, testButton: { marginTop: 11 }, pushBox: { backgroundColor: "#f7f9fc", borderRadius: 10, padding: 10, marginTop: 13 }, nativeChannelsBox: { marginTop: 6, marginBottom: 4 },
  error: { color: "#bf3e45", fontSize: 11, lineHeight: 16, marginTop: 9 }, success: { color: "#16805f", fontSize: 11, lineHeight: 16, marginTop: 9 },
  saveButton: { minHeight: 44, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 7, backgroundColor: blue, borderRadius: 12, marginTop: 15 },
  saveText: { color: "#fff", fontWeight: "800", fontSize: 12 },
  globalSection: { marginTop: 13, backgroundColor: "#ffffff", borderColor: "#e4e7eb", borderWidth: 1, borderRadius: 19, paddingHorizontal: 20, paddingTop: 15, paddingBottom: 3, overflow: "hidden" },
  globalSectionHeading: { color: "#388bbd", fontSize: 14, fontWeight: "800", letterSpacing: -0.1, marginBottom: 7 },
  sectionHint: { color: muted, fontSize: 12, lineHeight: 18, marginTop: 4, marginBottom: 8 },
  globalSwitchRow: { minHeight: 58, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 9, borderBottomWidth: 1, borderColor: "#e8e9eb" },
  categoryRow: { minHeight: 74, flexDirection: "row", alignItems: "center", gap: 7, borderBottomWidth: 1, borderColor: "#e8e9eb", paddingVertical: 8 },
  categoryTapArea: { flex: 1, minWidth: 0, minHeight: 58, flexDirection: "row", alignItems: "center", gap: 13 },
  globalRowTitle: { color: "#17191c", fontSize: 15, fontWeight: "500" },
  globalRowHelp: { color: "#858a8e", fontSize: 13, lineHeight: 17, marginTop: 3 },
  referenceFootnote: { color: "#81868b", fontSize: 13, lineHeight: 19, paddingHorizontal: 12, paddingTop: 12, paddingBottom: 3 },
  choiceSettingRow: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: 10, borderBottomWidth: 1, borderColor: "#e8e9eb" },
  choiceSettingLabel: { flex: 1, color: ink, fontSize: 15, fontWeight: "500" },
  choiceSettingValue: { color: "#3989b8", fontSize: 15, fontWeight: "500" },
  inlineChoices: { paddingLeft: 4, borderBottomWidth: 1, borderColor: "#e8e9eb" },
  inlineChoice: { minHeight: 46, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 8 },
  inlineChoiceText: { color: ink, fontSize: 14 },
  inlineExceptionPanel: { marginVertical: 9, marginLeft: 0, padding: 12, borderRadius: chatVisual.radiusMd, backgroundColor: chatVisual.surfaceSoft, borderWidth: 1, borderColor: chatVisual.border },
  inlineExceptionTitle: { color: ink, fontSize: 12, fontWeight: "800" },
  inlineExceptionHint: { color: muted, fontSize: 11, lineHeight: 16, marginBottom: 7 },
  audienceActions: { flexDirection: "row", justifyContent: "center", gap: 10, marginVertical: 10 },
  audienceButton: { minHeight: 36, minWidth: 112, borderRadius: 18, paddingHorizontal: 15, alignItems: "center", justifyContent: "center", backgroundColor: chatVisual.surfaceBlue, borderWidth: 1, borderColor: chatVisual.border },
  audienceButtonText: { color: chatVisual.brand, fontSize: 11, fontWeight: "800" },
  exceptionSearchWrap: { minHeight: 40, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, marginBottom: 5, borderRadius: chatVisual.radiusSm, borderWidth: 1, borderColor: chatVisual.borderStrong, backgroundColor: chatVisual.paper },
  exceptionSearchInput: { flex: 1, minWidth: 0, paddingVertical: 8, color: chatVisual.ink, fontSize: 12 },
  searchBackendNote: { color: chatVisual.muted, fontSize: 10, lineHeight: 15, paddingVertical: 5 },
  refineSearchHint: { color: chatVisual.brandDeep, fontSize: 10, lineHeight: 15, paddingTop: 8, textAlign: "center" },
  disclosureRow: { minHeight: 54, flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderBottomWidth: 1, borderColor: "#e8e9eb" },
  resetRow: { paddingVertical: 10, minHeight: 56, justifyContent: "center" },
  exceptionRow: { minHeight: 47, flexDirection: "row", alignItems: "center", gap: 8, borderTopWidth: 1, borderColor: chatVisual.border, paddingVertical: 5 },
  exceptionAvatar: { width: 29, height: 29, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: chatVisual.surfaceBlue },
  exceptionInitial: { color: blue, fontSize: 12, fontWeight: "900" },
  exceptionName: { flex: 1, color: ink, fontSize: 11, fontWeight: "700" },
  exceptionState: { color: blue, fontSize: 9, fontWeight: "800" },
  exceptionDefault: { color: muted },
  emptyExceptions: { color: muted, fontSize: 11, paddingVertical: 11, fontStyle: "italic" },
  resetButton: { minHeight: 43, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, marginTop: 18, borderWidth: 1, borderColor: "#e9cdd0", borderRadius: 11, backgroundColor: "#fff8f7" },
  resetText: { color: chatVisual.danger, fontSize: 11, fontWeight: "800" },
});
