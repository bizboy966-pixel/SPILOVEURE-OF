import React, { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { api } from "@/src/api";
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

type Props = { userId: string; conversationId?: string };
type SoundChoice = NotificationSoundSettings["sound"];
type SoundField = "sound" | "sound_private" | "sound_group";
type Settings = NotificationSoundSettings & {
  sound_private?: SoundChoice;
  sound_group?: SoundChoice;
  custom_name?: string;
};
const defaults: Settings = { enabled: true, sound_enabled: true, preview: true, sound: "default", inherit: true };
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
  const [open, setOpen] = useState(false);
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
      const loaded = await api.get<Settings>(endpoint);
      setSettings({ ...defaults, ...loaded, inherit: isConversation ? loaded.inherit !== false : undefined });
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
        const saved = await api.patch<Settings>(endpoint, { [field]: sound });
        setSettings(current => ({ ...current, [field]: saved[field] || sound, custom_name: saved.custom_name || current.custom_name }));
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("spv-notification-settings-changed"));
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
      const saved = await api.patch<Settings>(endpoint, { [field]: sound });
      setSettings(current => ({ ...current, [field]: saved[field] || sound, inherit: isConversation ? saved.inherit !== false : undefined }));
      if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("spv-notification-settings-changed"));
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
        setSettings(next);
        setCustomAvailable(true);
        setCustomName(name);
        setNotice(prepared.trimmed
          ? `Extrait du début de ${Math.round(prepared.duration)} s préparé automatiquement (4 Mo maximum). Enregistrez pour l’appliquer.`
          : "Son importé sur cet appareil. Enregistrez les paramètres pour les appliquer.");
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

  return <View style={styles.wrapper} testID={isConversation ? "messenger-conversation-notification-settings" : "messenger-global-notification-settings"}>
    <TouchableOpacity onPress={() => setOpen(value => !value)} style={styles.collapsible} accessibilityRole="button" accessibilityState={{ expanded: open }} testID={isConversation ? "messenger-conversation-notification-settings-toggle" : "messenger-global-notification-settings-toggle"}>
      <View style={styles.headingIcon}><Ionicons name="notifications-outline" size={17} color={blue} /></View>
      <View style={styles.headingCopy}><Text style={styles.heading}>{isConversation ? t("chat.notifications.heading_conversation") : t("chat.notifications.heading")}</Text><Text style={styles.headingSub}>{isConversation ? t("chat.notifications.subtitle_conversation") : t("chat.notifications.subtitle")}</Text></View>
      <Ionicons name={open ? "chevron-up" : "chevron-down"} size={18} color={muted} />
    </TouchableOpacity>
    {open && <View style={styles.body}>
      {loading ? <View style={styles.loading}><ActivityIndicator color={blue} /><Text style={styles.help}>{t("chat.notifications.loading")}</Text></View> : <>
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
      </>}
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
});
