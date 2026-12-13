import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Platform, StyleSheet, Switch, Text, TouchableOpacity, View } from "react-native";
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

  const change = (patch: Partial<Settings>) => {
    setSettings(current => ({ ...current, ...patch }));
    setError("");
    setNotice("");
  };

  const saveGlobalField = async <K extends keyof Settings>(key: K, value: Settings[K]) => {
    const revision = ++globalRevision.current;
    const next = { ...globalSettingsRef.current, [key]: value };
    globalSettingsRef.current = next;
    setSettings(next);
    setError(""); setNotice("");
    const cacheKey = `spiloveure:notification-settings:${userId}`;
    await storage.setItem(cacheKey, JSON.stringify(next));
    try {
      const remote = await api.patch<Partial<Settings>>("/messenger/notification-settings", { [key]: value });
      if (revision === globalRevision.current) {
        // Only fields explicitly returned by the server may replace local values.
        const latest = { ...globalSettingsRef.current, ...remote, [key]: value };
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
      <View style={styles.copy}><Text style={styles.rowTitle}>{label}</Text><Text style={styles.help}>{description}</Text></View>
      <Switch
        value={Boolean(settings[key])}
        onValueChange={value => void saveGlobalField(key, value as Settings[typeof key])}
        trackColor={{ false: "#d6deea", true: "#9fc2ff" }}
        thumbColor={Boolean(settings[key]) ? blue : "#f8fafc"}
        accessibilityLabel={label}
        testID={`messenger-global-notification-${String(key)}`}
      />
    </View>
  );
  const globalSection = (title: string, icon: keyof typeof Ionicons.glyphMap, children: React.ReactNode, hint?: string) => (
    <View style={styles.globalSection}>
      <View style={styles.globalSectionTitle}>
        <View style={styles.sectionIcon}><Ionicons name={icon} size={16} color={blue} /></View>
        <Text style={styles.globalSectionHeading}>{title}</Text>
      </View>
      {hint ? <Text style={styles.sectionHint}>{hint}</Text> : null}
      {children}
    </View>
  );
  const categoryRows = [
    { key: "private_enabled" as const, title: "Messages privés", description: "Alertes pour vos conversations individuelles.", icon: "chatbubble-ellipses-outline" as const },
    { key: "groups_enabled" as const, title: "Groupes", description: "Nouveaux messages dans vos groupes.", icon: "people-outline" as const },
    { key: "channels_enabled" as const, title: "Canaux", description: "Nouvelles publications des canaux suivis.", icon: "megaphone-outline" as const },
    { key: "stories_enabled" as const, title: "Stories", description: "Nouvelles stories de vos contacts.", icon: "aperture-outline" as const },
    { key: "reactions_enabled" as const, title: "Réactions", description: "Réactions reçues sur vos messages.", icon: "heart-outline" as const },
  ];
  const exceptionGroups = [
    { key: "private_exceptions" as const, title: "Messages privés", chats: conversations.filter(c => c.kind === "private" && !c.is_saved) },
    { key: "groups_exceptions" as const, title: "Groupes", chats: conversations.filter(c => c.kind === "group") },
    { key: "channels_exceptions" as const, title: "Canaux", chats: conversations.filter(c => c.kind === "channel") },
  ];
  const storyContacts = Array.from(new Map(
    conversations.flatMap(chat => chat.member_profiles || [])
      .filter(person => person.id !== userId)
      .map(person => [person.id, person]),
  ).values());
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
  const renderGlobalSettings = () => <>
    <View style={styles.globalIntro}>
      <Text style={styles.eyebrow}>SPILOVEURE CHAT · PRÉFÉRENCES</Text>
      <Text style={styles.globalTitle}>Notifications et sons</Text>
      <Text style={styles.globalDescription}>Choisissez ce qui mérite votre attention, partout dans SPILOVEURE Chat.</Text>
    </View>
    {globalSection("Afficher les notifications de", "notifications-outline", <>
      {globalSwitch("Tous les comptes", "Activer ou suspendre les alertes de tous vos comptes Chat.", "enabled")}
      <View style={[styles.categoryGrid, !settings.enabled && styles.dimmed]}>
        {categoryRows.map(item => <View style={styles.categoryRow} key={item.key}>
          <View style={styles.categoryGlyph}><Ionicons name={item.icon} size={17} color={blue} /></View>
          <View style={styles.copy}><Text style={styles.rowTitle}>{item.title}</Text><Text style={styles.help}>{item.description}</Text></View>
          <Switch value={settings[item.key]} onValueChange={value => void saveGlobalField(item.key, value)} disabled={!settings.enabled}
            trackColor={{ false: "#d6deea", true: "#9fc2ff" }} thumbColor={settings[item.key] ? blue : "#f8fafc"}
            accessibilityLabel={item.title} testID={`messenger-global-category-${item.key}`} />
        </View>)}
      </View>
    </>)}
    {globalSection("Affichage et compteur", "albums-outline", <>
      {globalSwitch("Badge de l’application", "Afficher le badge de notification de SPILOVEURE Chat.", "show_badge")}
      {globalSwitch("Inclure les discussions en sourdine", "Inclure les discussions silencieuses dans le compteur.", "include_muted")}
      {globalSwitch("Compter les messages non lus", "Afficher le nombre de messages non lus dans le badge.", "count_unread")}
    </>)}
    {globalSection("Pendant l’utilisation du Chat", "phone-portrait-outline", <>
      {globalSwitch("Son dans l’application", "Jouer un son lorsque le Chat est ouvert.", "in_app_sound")}
      {globalSwitch("Vibration", "Vibrer pour les notifications reçues dans le Chat.", "in_app_vibration")}
      {globalSwitch("Aperçu des messages", "Afficher un extrait du message dans les alertes.", "in_app_preview")}
      {globalSwitch("Son dans une conversation", "Jouer un son à l’arrivée d’un message dans la discussion ouverte.", "in_chat_sound")}
      {globalSwitch("Notifications à l’écran", "Afficher les alertes dans l’interface du Chat.", "on_screen_notifications")}
    </>)}
    {globalSection("Appels", "call-outline", <>
      <Text style={styles.choiceLabel}>Vibration des appels</Text>
      <View style={styles.choicePills}>{(["default", "on", "off"] as const).map(value => <TouchableOpacity key={value}
        onPress={() => void saveGlobalField("call_vibration", value)} accessibilityRole="radio"
        accessibilityState={{ selected: settings.call_vibration === value }} testID={`messenger-notification-call-vibration-${value}`}
        style={[styles.choicePill, settings.call_vibration === value && styles.choicePillActive]}>
        <Text style={[styles.choiceText, settings.call_vibration === value && styles.choiceTextActive]}>{value === "default" ? "Par défaut" : value === "on" ? "Activée" : "Désactivée"}</Text>
      </TouchableOpacity>)}</View>
      <Text style={styles.choiceLabel}>Sonnerie des appels</Text>
      <View style={styles.choicePills}>{BUILT_IN_NOTIFICATION_SOUNDS.map(value => <TouchableOpacity key={value}
        onPress={() => void saveGlobalField("call_sound", value)} accessibilityRole="radio"
        accessibilityState={{ selected: settings.call_sound === value }} testID={`messenger-notification-call-sound-${value}`}
        style={[styles.choicePill, settings.call_sound === value && styles.choicePillActive]}>
        <Text style={[styles.choiceText, settings.call_sound === value && styles.choiceTextActive]}>{t(SOUND_LABEL_KEYS[value])}</Text>
      </TouchableOpacity>)}</View>
      <Text style={styles.sectionHint}>Les appels audio ne sont pas encore activés dans le Chat. Ces préférences sont conservées pour leur activation.</Text>
    </>)}
    {globalSection("Événements", "sparkles-outline", <>
      {globalSwitch("Un contact a rejoint Spillover", "Être averti lorsqu’un contact rejoint Spillover.", "contact_joined")}
      {globalSwitch("Messages épinglés", "Recevoir une alerte lorsqu’un message est épinglé.", "pinned_messages")}
    </>)}
    {globalSection("Connexion en arrière-plan", "sync-outline", <>
      {globalSwitch("Garder l’application active", "Garder la connexion active lorsque le navigateur le permet.", "keep_app_active")}
      {globalSwitch("Connexion en arrière-plan", "Conserver la connexion quand l’onglet passe en arrière-plan.", "background_connection")}
      <Text style={styles.choiceLabel}>Répéter les notifications</Text>
      <View style={styles.choicePills}>{([0, 5, 10, 15, 30, 60, 120] as const).map(value => <TouchableOpacity key={value}
        onPress={() => void saveGlobalField("repeat_interval_minutes", value)} accessibilityRole="radio"
        accessibilityState={{ selected: settings.repeat_interval_minutes === value }} testID={`messenger-notification-repeat-${value}`}
        style={[styles.choicePill, settings.repeat_interval_minutes === value && styles.choicePillActive]}>
        <Text style={[styles.choiceText, settings.repeat_interval_minutes === value && styles.choiceTextActive]}>
          {value === 0 ? "Jamais" : value === 60 ? "1 heure" : value === 120 ? "2 heures" : `${value} min`}
        </Text>
      </TouchableOpacity>)}</View>
      <Text style={styles.sectionHint}>Les rappels automatiques fonctionnent tant que le Chat reste actif. Le navigateur peut suspendre une page en arrière-plan.</Text>
    </>)}
    {exceptionGroups.map(group => {
      const count = Object.keys(settings[group.key]).length;
      return globalSection(`Exceptions · ${group.title}`, "options-outline", <>
        <Text style={styles.sectionHint}>Réglages particuliers pour une discussion. Touchez une ligne pour passer de « par défaut » à activée, en sourdine, puis revenir au réglage général.</Text>
        <Text style={styles.exceptionCount}>{count} exception{count === 1 ? "" : "s"}</Text>
        {group.chats.length ? group.chats.map(chat => renderExceptionRow(chat.id, chat.title, group.key))
          : <Text style={styles.emptyExceptions}>Aucune discussion disponible pour cette catégorie.</Text>}
      </>, `${count} réglage${count === 1 ? "" : "s"} particulier${count === 1 ? "" : "s"}`);
    })}
    {globalSection("Exceptions · Stories", "people-outline", <>
      <Text style={styles.sectionHint}>Les contacts visibles dans vos conversations peuvent être réglés individuellement.</Text>
      <Text style={styles.exceptionCount}>{Object.keys(settings.stories_exceptions).length} exception{Object.keys(settings.stories_exceptions).length === 1 ? "" : "s"}</Text>
      {storyContacts.length ? storyContacts.map(person => renderExceptionRow(person.id, person.username, "stories_exceptions"))
        : <Text style={styles.emptyExceptions}>Aucun contact disponible pour le moment.</Text>}
    </>)}
    {globalSection("Sons des messages", "musical-notes-outline", <>
      {toggleRow(t("chat.notifications.play_sound"), t("chat.notifications.play_sound_desc"), settings.sound_enabled, () => void saveGlobalField("sound_enabled", !settings.sound_enabled), "messenger-notification-sound-enabled", false)}
      {toggleRow(t("chat.notifications.preview"), t("chat.notifications.preview_desc"), settings.preview, () => void saveGlobalField("preview", !settings.preview), "messenger-notification-preview", false)}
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
            const next = { ...globalSettingsRef.current, sound_private: "default" as const, sound_group: "default" as const, custom_name: "" };
            globalSettingsRef.current = next;
            setSettings(next);
            await storage.setItem(`spiloveure:notification-settings:${userId}`, JSON.stringify(next));
            await api.patch(endpoint, { sound_private: "default", sound_group: "default", custom_name: "" });
            setNotice("Son retiré de cet appareil.");
            if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("spv-notification-settings-changed"));
          }
          catch (e: any) { setError(errorText(e, "Suppression impossible.")); }
        }} style={styles.removeButton} testID="messenger-notification-remove-sound"><Text style={styles.removeText}>{t("chat.notifications.custom_remove")}</Text></TouchableOpacity>}
      </View>}
      <TouchableOpacity onPress={() => void previewSound(activeSoundField)} disabled={testing || importing} style={[styles.secondaryButton, styles.testButton]} testID="messenger-notification-test-sound">
        {testing ? <ActivityIndicator size="small" color={blue} /> : <Ionicons name="play-outline" size={17} color={blue} />}
        <Text style={styles.secondaryText}>{testing ? t("chat.notifications.testing") : t("chat.notifications.test")}</Text>
      </TouchableOpacity>
    </>)}
    <View style={styles.pushBox} testID="messenger-native-notification-box">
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
      {!isNativeAndroid && <Text style={styles.help}>Les alertes système du navigateur dépendent de l’autorisation accordée par votre navigateur. Les options système non contrôlables depuis le Chat ne sont pas présentées comme des réglages de l’application.</Text>}
      <TouchableOpacity onPress={enableBrowserNotifications} disabled={pushBusy || !notificationAvailability.canRequest} style={[styles.secondaryButton, !notificationAvailability.canRequest && styles.disabled]} testID="messenger-notification-enable-browser">
        {pushBusy ? <ActivityIndicator size="small" color={blue} /> : <Ionicons name="notifications-outline" size={17} color={blue} />}
        <Text style={[styles.secondaryText, { flexShrink: 1 }]}>{pushBusy ? "Activation…" : notificationAvailability.action}</Text>
      </TouchableOpacity>
      <TouchableOpacity onPress={() => void testNativeNotification()} disabled={nativeTestBusy || permission === "unsupported"} style={[styles.secondaryButton, permission === "unsupported" && styles.disabled]} testID="messenger-notification-test-native">
        {nativeTestBusy ? <ActivityIndicator size="small" color={blue} /> : <Ionicons name="notifications-circle-outline" size={17} color={blue} />}
        <Text style={[styles.secondaryText, { flexShrink: 1 }]}>{nativeTestBusy ? "Envoi…" : "Tester la notification native"}</Text>
      </TouchableOpacity>
    </View>
    <TouchableOpacity onPress={() => { if (typeof window !== "undefined") window.open(`${window.location.origin}/messenger`, "_blank", "noopener,noreferrer"); }}
      style={styles.secondaryButton} testID="messenger-notification-open-tab"><Ionicons name="open-outline" size={17} color={blue} /><Text style={styles.secondaryText}>{t("chat.notifications.open_tab")}</Text></TouchableOpacity>
    <TouchableOpacity onPress={resetGlobal} style={styles.resetButton} testID="messenger-notification-reset">
      <Ionicons name="refresh-outline" size={16} color={chatVisual.danger} /><Text style={styles.resetText}>Réinitialiser tous les réglages</Text>
    </TouchableOpacity>
    {error ? <Text accessibilityRole="alert" style={styles.error} testID="messenger-notification-error">{error}</Text> : null}
    {notice ? <Text style={styles.success} testID="messenger-notification-notice">{notice}</Text> : null}
  </>;

  return <View style={styles.wrapper} testID={isConversation ? "messenger-conversation-notification-settings" : "messenger-global-notification-settings"}>
    <TouchableOpacity onPress={() => setOpen(value => !value)} style={styles.collapsible} accessibilityRole="button" accessibilityState={{ expanded: open }} testID={isConversation ? "messenger-conversation-notification-settings-toggle" : "messenger-global-notification-settings-toggle"}>
      <View style={styles.headingIcon}><Ionicons name="notifications-outline" size={17} color={blue} /></View>
      <View style={styles.headingCopy}><Text style={styles.heading}>{isConversation ? t("chat.notifications.heading_conversation") : "Notifications et sons"}</Text><Text style={styles.headingSub}>{isConversation ? t("chat.notifications.subtitle_conversation") : "Réglages généraux de Spillover Chat"}</Text></View>
      <Ionicons name={open ? "chevron-up" : "chevron-down"} size={18} color={muted} />
    </TouchableOpacity>
    {open && <View style={styles.body}>
      {loading ? <View style={styles.loading}><ActivityIndicator color={blue} /><Text style={styles.help}>{t("chat.notifications.loading")}</Text></View> : isConversation ? <>
        {isConversation && toggleRow(t("chat.notifications.inherit"), t("chat.notifications.inherit_desc"), settings.inherit !== false, () => change({ inherit: settings.inherit === false }), "messenger-notification-inherit", false)}
        {controlsDisabled && <Text style={styles.inheritNote}>{t("chat.notifications.inherited_note")}</Text>}
        {toggleRow(t("chat.notifications.enabled"), t("chat.notifications.enabled_desc"), settings.enabled, () => change({ enabled: !settings.enabled }), "messenger-notification-enabled")}
        {toggleRow(t("chat.notifications.play_sound"), t("chat.notifications.play_sound_desc"), settings.sound_enabled, () => change({ sound_enabled: !settings.sound_enabled }), "messenger-notification-sound-enabled")}
        {toggleRow(t("chat.notifications.preview"), t("chat.notifications.preview_desc"), settings.preview, () => change({ preview: !settings.preview }), "messenger-notification-preview")}

        {isConversation
          ? renderSoundPicker("sound", t("chat.notifications.sound"))
          : <>
            {renderSoundPicker("sound_private", t("chat.notifications.sound_private"))}
            {renderSoundPicker("sound_group", t("chat.notifications.sound_group"))}
          </>}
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
      </> : renderGlobalSettings()}
    </View>}
  </View>;
}

const styles = StyleSheet.create({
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
  globalIntro: { paddingTop: 17, paddingBottom: 19, borderBottomWidth: 1, borderColor: chatVisual.border },
  eyebrow: { color: blue, fontSize: 9, letterSpacing: 1.15, fontWeight: "900" },
  globalTitle: { color: ink, fontSize: 23, fontWeight: "900", letterSpacing: -0.7, marginTop: 5 },
  globalDescription: { color: muted, fontSize: 12, lineHeight: 18, marginTop: 5, maxWidth: 330 },
  globalSection: { marginTop: 15, backgroundColor: chatVisual.surfaceSoft, borderColor: chatVisual.border, borderWidth: 1, borderRadius: 14, paddingHorizontal: 12, paddingTop: 11, paddingBottom: 9 },
  globalSectionTitle: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 5 },
  sectionIcon: { width: 28, height: 28, borderRadius: 9, backgroundColor: chatVisual.surfaceBlue, alignItems: "center", justifyContent: "center" },
  globalSectionHeading: { color: ink, fontSize: 13, fontWeight: "900", letterSpacing: -0.15 },
  sectionHint: { color: muted, fontSize: 10, lineHeight: 15, marginTop: 3, marginBottom: 5 },
  globalSwitchRow: { minHeight: 58, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 7, borderBottomWidth: 1, borderColor: chatVisual.border },
  categoryGrid: { marginTop: 3, borderTopWidth: 1, borderColor: chatVisual.border },
  categoryRow: { minHeight: 59, flexDirection: "row", alignItems: "center", gap: 9, borderBottomWidth: 1, borderColor: chatVisual.border, paddingVertical: 7 },
  categoryGlyph: { width: 30, height: 30, borderRadius: 10, backgroundColor: chatVisual.surfaceBlue, alignItems: "center", justifyContent: "center" },
  dimmed: { opacity: 0.46 },
  choiceLabel: { color: muted, fontSize: 10, fontWeight: "800", marginTop: 10, marginBottom: 5 },
  choicePills: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingBottom: 4 },
  choicePill: { minHeight: 31, justifyContent: "center", paddingHorizontal: 10, borderRadius: 10, borderWidth: 1, borderColor: chatVisual.borderStrong, backgroundColor: chatVisual.paper },
  choicePillActive: { backgroundColor: chatVisual.surfaceBlue, borderColor: blue },
  choiceText: { color: muted, fontSize: 10, fontWeight: "700" },
  choiceTextActive: { color: blue, fontWeight: "900" },
  exceptionCount: { color: blue, fontSize: 10, fontWeight: "900", marginVertical: 5 },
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
