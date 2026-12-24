import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Modal, Platform, ScrollView, Share, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { Ionicons } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import { useRouter } from "expo-router";
import { api } from "@/src/api";
import { useI18n, LANG_LABELS } from "@/src/i18n";
import { useChat } from "@/src/chat/ChatContext";
import ProfilePhotoManager from "@/src/components/ProfilePhotoManager";
import ProfilePhotoViewer from "./ProfilePhotoViewer";
import NotificationSettingsPanel from "./NotificationSettingsPanel";
import ProfileSettingsHome from "./ProfileSettingsHome";
import DataStorageSettingsPanel from "./DataStorageSettingsPanel";
import ConnectedDevicesSettingsPanel from "./ConnectedDevicesSettingsPanel";
import ChatFoldersSettingsPanel from "./ChatFoldersSettingsPanel";
import ChatListsManager from "./ChatListsManager";
import { loadChatFolders, type ChatFolder } from "./chatFolders";
import {
  DEFAULT_CHAT_APPEARANCE,
  confirmedAppearanceKeys,
  mergeChatAppearance,
  normalizeChatAppearance,
  readChatAppearanceCache,
  writeChatAppearanceCache,
  type ChatAppearanceKey,
  type ChatAppearancePatch,
  type ChatColor,
  type ChatWallpaperId,
  type DisplayNameColor,
} from "./chatAppearance";
import { chatProfileUrl } from "./userLinks";
import {
  DEFAULT_DATA_STORAGE_PREFERENCES,
  getNetworkStatus,
  loadDataStoragePreferences,
  loadDataUsageStats,
  normalizeDataStoragePreferences,
  resetDataUsageStats,
  saveDataStoragePreferences,
  setActiveDataStorageUserId,
  type DataStoragePreferences,
  type DataUsageStats,
  type MediaCacheStats,
  type NetworkKind,
  type NetworkStatus,
  type ServerStorageUsage,
} from "./dataStorage";
import { clearPersistentMediaCache, enforceMediaCacheLimits, getPersistentMediaCacheStats } from "./mediaCache";
import { messengerApi } from "./api";
import { getMediaStorageAvailability, isNativeGalleryAvailable, type MediaStorageAvailability } from "./nativeMediaStorage";
import type { Conversation, Message } from "./types";
import { chatVisual } from "./chatVisualTokens";
import LanguageSettingsPanel from "./LanguageSettingsPanel";

type ProfileSection =
  | "Appareils connectés" | "Compte" | "Confidentialité" | "Listes" | "Discussions"
  | "Apparence" | "Diffusions" | "Accessibilité" | "Langue de l’application"
  | "Notifications" | "Stockage et données" | "Dossiers d’échanges";

type Session = {
  id: string; device: string; device_name?: string | null; created_at: string; last_seen: string;
  expires_at: string; current: boolean;
};
type ChatAccount = {
  session_id: string;
  active: boolean;
  user: { id: string; username: string; chat_username?: string; full_name?: string; profile_name?: string; profile_first_name?: string; email?: string; profile_photo?: string };
};
type Settings = {
  show_presence: boolean; allow_contacts: boolean; appearance: "light" | "dark";
  message_color: ChatColor; font_scale: number; wallpaper: ChatWallpaperId;
  display_name_color: DisplayNameColor; bubble_radius: number;
  high_contrast: boolean; reduce_motion: boolean; auto_load_media: boolean;
  default_disappearing_seconds: number;
};
type Props = {
  user: { id: string; username: string; account_username?: string; chat_username?: string; email?: string; phone?: string; country?: string; profile_photo?: string; full_name?: string; profile_name?: string; profile_first_name?: string; bio?: string };
  initialSection?: ProfileSection;
  onOpenContacts?: () => void;
  onOpenChats?: () => void;
  onAppearanceChange?: (value: "light" | "dark") => void;
  onReduceMotionChange?: (value: boolean) => void;
  onHighContrastChange?: (value: boolean) => void;
  onOpenProfileEdit?: () => void;
  onOpenConversationSettings?: () => void;
  onOpenPrivacySecuritySettings?: () => void;
  onNestedSectionChange?: (isOpen: boolean) => void;
  displayNameColor?: DisplayNameColor;
};

const blue = chatVisual.brand, ink = chatVisual.ink, muted = chatVisual.muted;
const maskEmail = (email?: string) => {
  const value = email?.trim() || "";
  const separator = value.lastIndexOf("@");
  if (separator <= 0 || separator === value.length - 1) return value ? "Adresse e-mail masquée" : "Non renseigné";
  const local = value.slice(0, separator);
  const domain = value.slice(separator + 1);
  return `${local.slice(0, 3)}${"•".repeat(Math.max(3, local.length - 3))}@${domain}`;
};
const isProfileSection = (name: string): name is ProfileSection => [
  "Appareils connectés", "Compte", "Confidentialité", "Listes", "Discussions",
  "Apparence", "Diffusions", "Accessibilité", "Langue de l’application",
  "Notifications", "Stockage et données", "Dossiers d’échanges",
].includes(name);

export default function ProfileSettingsPanel({ user, initialSection, onOpenContacts, onOpenChats, onAppearanceChange, onReduceMotionChange, onHighContrastChange, onOpenProfileEdit, onOpenConversationSettings, onOpenPrivacySecuritySettings, onNestedSectionChange, displayNameColor = "default" }: Props) {
  const router = useRouter();
  const { refresh: refreshChat, activateAccount, removeAccount: removeAccountFromDevice } = useChat();
  const { lang, t } = useI18n();
  const [section, setSectionState] = useState<ProfileSection | null>(initialSection || null);
  const [storageNestedPageOpen, setStorageNestedPageOpen] = useState(false);
  const setSection = (next: ProfileSection | null) => {
    setSectionState(next);
    setStorageNestedPageOpen(false);
    onNestedSectionChange?.(next !== null);
  };
  const [photoOpen, setPhotoOpen] = useState(false);
  const [photoViewerOpen, setPhotoViewerOpen] = useState(false);
  const [settings, setSettings] = useState<Settings>({
    show_presence: true, allow_contacts: true, ...DEFAULT_CHAT_APPEARANCE,
    high_contrast: false,
    reduce_motion: false, auto_load_media: true, default_disappearing_seconds: 0,
  });
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [accounts, setAccounts] = useState<ChatAccount[]>([]);
  const [accountsLoading, setAccountsLoading] = useState(false);
  const [accountActionId, setAccountActionId] = useState<string | null>(null);
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  const [accountIdentifier, setAccountIdentifier] = useState("");
  const [accountPassword, setAccountPassword] = useState("");
  const [removeAccount, setRemoveAccount] = useState<ChatAccount | null>(null);
  const [sessionActionId, setSessionActionId] = useState<string | null>(null);
  const [closingOtherSessions, setClosingOtherSessions] = useState(false);
  const [error, setError] = useState("");
  const [linkCopied, setLinkCopied] = useState(false);
  const [serverStorage, setServerStorage] = useState<ServerStorageUsage | null>(null);
  const [storagePreferences, setStoragePreferences] = useState<DataStoragePreferences>(DEFAULT_DATA_STORAGE_PREFERENCES);
  const storagePreferencesRef = useRef(storagePreferences);
  const [cacheStats, setCacheStats] = useState<MediaCacheStats | null>(null);
  const [usageStats, setUsageStats] = useState<DataUsageStats | null>(null);
  const [networkStatus, setNetworkStatus] = useState<NetworkStatus>({ kind: "unknown", available: false, online: true });
  const [storageLocations, setStorageLocations] = useState<MediaStorageAvailability>({ phone: true, sd: false, nativeCache: false });
  const [storageLoading, setStorageLoading] = useState(false);
  const [storageError, setStorageError] = useState("");
  const [chatFolders, setChatFolders] = useState<ChatFolder[]>([]);
  const [folderConversations, setFolderConversations] = useState<Conversation[]>([]);
  const [folderLoading, setFolderLoading] = useState(false);
  const [folderError, setFolderError] = useState("");
  const [chatUsername, setChatUsername] = useState(user.chat_username || user.username);
  const [usernameSaving, setUsernameSaving] = useState(false);
  const [usernameNotice, setUsernameNotice] = useState("");
  const personalLink = chatProfileUrl(user.username);
  useEffect(() => setChatUsername(user.chat_username || user.username), [user.id, user.username, user.chat_username]);
  useEffect(() => {
    setActiveDataStorageUserId(user.id);
    storagePreferencesRef.current = DEFAULT_DATA_STORAGE_PREFERENCES;
    setStoragePreferences(DEFAULT_DATA_STORAGE_PREFERENCES);
  }, [user.id]);
  const saveChatUsername = async () => {
    const username = chatUsername.trim().replace(/^(?:SPV@|@)/i, "");
    if (!/^[\p{L}\p{N}_.-]{2,60}$/u.test(username)) {
      setError("Utilisez 2 à 60 lettres, chiffres, points, tirets ou tirets bas.");
      return;
    }
    setUsernameSaving(true);
    setUsernameNotice("");
    try {
      await api.patch("/messenger/profile", { username });
      await refreshChat();
      setError("");
      setUsernameNotice("Nom d’utilisateur du Chat mis à jour.");
    } catch (e: any) {
      setError(e?.detail || "Impossible de modifier le nom d’utilisateur.");
    } finally {
      setUsernameSaving(false);
    }
  };
  const sectionTitleKey: Partial<Record<ProfileSection, string>> = {
    "Appareils connectés": "connected_devices", "Compte": "account",
    "Confidentialité": "privacy", "Listes": "lists", "Discussions": "chats",
    "Apparence": "appearance", "Diffusions": "broadcasts",
    "Accessibilité": "accessibility", "Langue de l’application": "language",
    "Notifications": "notification_sounds", "Stockage et données": "storage",
  };

  const loadSessions = async (): Promise<boolean> => {
    setSessionsLoading(true);
    try {
      setSessions(await api.get<Session[]>("/identity/chat/sessions", { auth: false, credentials: "include" }));
      setError("");
      return true;
    } catch (e: any) {
      setError(e?.detail || "Sessions indisponibles.");
      return false;
    } finally {
      setSessionsLoading(false);
    }
  };
  const loadAccounts = async (): Promise<boolean> => {
    setAccountsLoading(true);
    try {
      const result = await api.get<{ accounts: ChatAccount[]; limit: number }>("/identity/chat/accounts", { auth: false, credentials: "include" });
      setAccounts(Array.isArray(result.accounts) ? result.accounts : []);
      setError("");
      return true;
    } catch (e: any) {
      setError(e?.detail || "Les comptes Chat de cet appareil sont indisponibles.");
      return false;
    } finally {
      setAccountsLoading(false);
    }
  };
  useEffect(() => { if (section === null || section === "Compte") void loadAccounts(); }, [section, user.id]);
  useEffect(() => { if (section === "Appareils connectés") void loadSessions(); }, [section]);
  useEffect(() => {
    if (section !== null && !["Confidentialité", "Apparence", "Accessibilité", "Stockage et données"].includes(section)) return;
    setSettingsLoading(true);
    let active = true;
    const load = async () => {
      const [server, cache] = await Promise.all([
        api.get<Settings>("/messenger/settings").catch((error: any) => {
          if (active) setError(error?.detail || "Paramètres indisponibles.");
          return undefined;
        }),
        readChatAppearanceCache(user.id),
      ]);
      if (active) {
        const appearance = mergeChatAppearance(server, cache);
        setSettings(previous => ({ ...previous, ...server, ...appearance }));
        onAppearanceChange?.(appearance.appearance);
      }
      if (active) setSettingsLoading(false);
    };
    void load();
    return () => { active = false; };
  }, [section, user.id, onAppearanceChange]);
  const refreshDataStorage = async () => {
    if (!user.id) return;
    setActiveDataStorageUserId(user.id);
    setStorageLoading(true);
    setStorageError("");
    const results = await Promise.allSettled([
      loadDataStoragePreferences(user.id),
      (async () => {
        if (typeof indexedDB === "undefined") throw new Error("Le cache IndexedDB n’est pas disponible.");
        await enforceMediaCacheLimits(user.id);
        return getPersistentMediaCacheStats();
      })(),
      loadDataUsageStats(user.id),
      getNetworkStatus(),
      getMediaStorageAvailability(),
      api.get<ServerStorageUsage>("/messenger/storage"),
    ]);
    const [preferencesResult, cacheResult, usageResult, networkResult, locationsResult, serverResult] = results;
    if (preferencesResult.status === "fulfilled") {
      storagePreferencesRef.current = preferencesResult.value;
      setStoragePreferences(preferencesResult.value);
    }
    setCacheStats(cacheResult.status === "fulfilled" ? cacheResult.value : null);
    setUsageStats(usageResult.status === "fulfilled" ? usageResult.value : null);
    setNetworkStatus(networkResult.status === "fulfilled"
      ? networkResult.value
      : { kind: "unknown", available: false, online: true });
    setStorageLocations(locationsResult.status === "fulfilled" ? locationsResult.value : { phone: true, sd: false, nativeCache: false });
    setServerStorage(serverResult.status === "fulfilled" ? serverResult.value : null);
    const localError = [preferencesResult, cacheResult, usageResult]
      .find(result => result.status === "rejected") as PromiseRejectedResult | undefined;
    if (localError) setStorageError("Certaines mesures locales ne sont pas disponibles sur cet appareil.");
    setStorageLoading(false);
  };
  useEffect(() => {
    if (section !== "Stockage et données") return;
    void refreshDataStorage();
  }, [section, user.id]);

  useEffect(() => {
    if (section !== "Dossiers d’échanges") return;
    let active = true;
    setFolderLoading(true);
    setFolderError("");
    void Promise.all([
      loadChatFolders(user.id),
      messengerApi.conversations(false),
      messengerApi.conversations(true),
    ]).then(([folders, currentConversations, archivedConversations]) => {
      if (!active) return;
      setChatFolders(folders);
      const conversationsById = new Map<string, Conversation>();
      for (const conversation of [...currentConversations, ...archivedConversations]) {
        conversationsById.set(conversation.id, conversation);
      }
      setFolderConversations(Array.from(conversationsById.values()));
    }).catch((error: any) => {
      if (active) setFolderError(error?.detail || "Impossible de charger les dossiers et les échanges.");
    }).finally(() => {
      if (active) setFolderLoading(false);
    });
    return () => { active = false; };
  }, [section, user.id]);

  const updateChatFolders = (next: ChatFolder[]) => {
    setChatFolders(next);
    setFolderError("");
  };

  const saveStoragePreferences = async (changes: Partial<DataStoragePreferences>) => {
    const current = storagePreferencesRef.current;
    const next = normalizeDataStoragePreferences({
      ...current,
      ...changes,
      autoDownload: changes.autoDownload ? { ...current.autoDownload, ...changes.autoDownload } : current.autoDownload,
      saveToGallery: changes.saveToGallery ? { ...current.saveToGallery, ...changes.saveToGallery } : current.saveToGallery,
      retentionDays: changes.retentionDays ? { ...current.retentionDays, ...changes.retentionDays } : current.retentionDays,
    });
    storagePreferencesRef.current = next;
    setStoragePreferences(next);
    try {
      await saveDataStoragePreferences(user.id, next);
      await enforceMediaCacheLimits(user.id);
      setCacheStats(typeof indexedDB === "undefined" ? null : await getPersistentMediaCacheStats());
      setStorageError("");
    } catch {
      storagePreferencesRef.current = current;
      setStoragePreferences(current);
      setStorageError("Le réglage n’a pas pu être enregistré localement.");
      throw new Error("Le réglage n’a pas pu être enregistré.");
    }
  };

  const updatePrivacy = async (key: "show_presence" | "allow_contacts" | "high_contrast" | "reduce_motion" | "auto_load_media") => {
    const next = { ...settings, [key]: !settings[key] };
    const previous = settings;
    setSettings(next);
    try {
      setSettings(await api.patch<Settings>("/messenger/settings", next));
      setError("");
    } catch (e: any) {
      setSettings(previous);
      setError(e?.detail || "Modification impossible.");
    }
  };
  const updateSetting = async <K extends keyof Settings>(key: K, value: Settings[K]) => {
    const previous = settings;
    const next = { ...settings, [key]: value };
    setSettings(next);
    const appearanceKeys: ChatAppearanceKey[] = [
      "appearance", "message_color", "font_scale", "wallpaper", "display_name_color", "bubble_radius",
    ];
    const appearanceKey = String(key) as ChatAppearanceKey;
    if (appearanceKeys.includes(appearanceKey)) {
      const cache = await readChatAppearanceCache(user.id);
      const appearanceNext = normalizeChatAppearance({ ...settings, [key]: value });
      const pending = [...new Set<ChatAppearanceKey>([...(cache?.pendingKeys || []), appearanceKey])];
      const locallySaved = await writeChatAppearanceCache(user.id, appearanceNext, pending);
      try {
        const syncPatch = Object.fromEntries(pending.map(item => [item, appearanceNext[item]])) as ChatAppearancePatch;
        const saved = await api.patch<Settings>("/messenger/settings", syncPatch);
        const confirmed = confirmedAppearanceKeys(syncPatch, saved);
        const remaining = pending.filter(item => !confirmed.includes(item));
        const mergedAppearance = mergeChatAppearance(saved, { settings: appearanceNext, pendingKeys: remaining });
        await writeChatAppearanceCache(user.id, mergedAppearance, remaining);
        setSettings({ ...saved, ...mergedAppearance });
        if (key === "appearance") onAppearanceChange?.(value as "light" | "dark");
        setError(remaining.length ? "Réglage conservé sur cet appareil; synchronisation serveur en attente." : "");
      } catch (e: any) {
        if (locallySaved) {
          setSettings({ ...next, ...appearanceNext });
          setError("Réglage conservé sur cet appareil; synchronisation serveur en attente.");
        } else {
          setSettings(previous);
          setError(e?.detail || "Modification impossible.");
        }
      }
      return;
    }
    try {
      const saved = await api.patch<Settings>("/messenger/settings", { [key]: value });
      setSettings(saved);
      if (key === "appearance") onAppearanceChange?.(value as "light" | "dark");
      if (key === "reduce_motion") onReduceMotionChange?.(value as boolean);
      if (key === "high_contrast") onHighContrastChange?.(value as boolean);
      setError("");
    } catch (e: any) {
      setSettings(previous);
      setError(e?.detail || "Modification impossible.");
    }
  };
  const revokeSession = async (id: string) => {
    if (sessionActionId || closingOtherSessions) return;
    const target = sessions.find(session => session.id === id);
    setSessionActionId(id);
    setError("");
    try {
      if (target?.current) {
        // Ensure legacy sessions are attached to this device before removing
        // the active account; ChatContext then activates another local account
        // or handles the final sign-out.
        const deviceAccounts = await api.get<{ accounts: ChatAccount[] }>(
          "/identity/chat/accounts",
          { auth: false, credentials: "include" },
        );
        if (!deviceAccounts.accounts?.some(account => account.session_id === id && account.user.id === user.id)) {
          throw new Error("Ce compte n’est plus actif sur cet appareil.");
        }
        const nextUser = await removeAccountFromDevice(id, user.id);
        if (nextUser && !(await loadSessions())) {
          throw new Error("Le compte a été déconnecté, mais la liste des appareils n’a pas pu être actualisée.");
        }
        return;
      }
      await api.delete(`/identity/chat/sessions/${encodeURIComponent(id)}`, { auth: false, credentials: "include" });
      if (!(await loadSessions())) throw new Error("La session a été fermée, mais la liste n’a pas pu être actualisée.");
    } finally {
      setSessionActionId(null);
    }
  };
  const switchChatAccount = async (account: ChatAccount) => {
    if (account.active || accountActionId) return;
    setAccountActionId(account.session_id);
    setError("");
    try {
      const selected = await activateAccount(account.session_id);
      if (!selected || selected.id !== account.user.id) throw new Error("Le compte sélectionné n’a pas pu être chargé.");
      await loadAccounts();
    } catch (e: any) {
      setError(e?.detail || e?.message || "Impossible de changer de compte.");
    } finally {
      setAccountActionId(null);
    }
  };
  const addChatAccount = async () => {
    if (!accountIdentifier.trim() || !accountPassword || accountActionId || accounts.length >= 4) return;
    setAccountActionId("add");
    setError("");
    try {
      await api.post("/identity/chat/accounts", {
        identifier: accountIdentifier.trim(),
        password: accountPassword,
      }, { auth: false, credentials: "include" });
      setAccountPassword("");
      setAccountIdentifier("");
      setAddAccountOpen(false);
      await loadAccounts();
    } catch (e: any) {
      setError(e?.detail || "Impossible d’ajouter ce compte. Vérifiez ses identifiants et son accès au Chat.");
    } finally {
      setAccountPassword("");
      setAccountActionId(null);
    }
  };
  const removeChatAccount = async () => {
    if (!removeAccount || accountActionId) return;
    const target = removeAccount;
    setAccountActionId(target.session_id);
    setError("");
    try {
      await removeAccountFromDevice(target.session_id, target.user.id);
      setRemoveAccount(null);
      await loadAccounts();
    } catch (e: any) {
      setError(e?.detail || "Impossible de retirer ce compte de l’appareil.");
    } finally {
      setAccountActionId(null);
    }
  };
  const closeOtherSessions = async () => {
    if (sessionActionId || closingOtherSessions) return;
    const otherSessions = sessions.filter(session => !session.current);
    if (!otherSessions.length) return;
    setClosingOtherSessions(true);
    setError("");
    let failed = 0;
    try {
      for (const session of otherSessions) {
        try {
          await api.delete(`/identity/chat/sessions/${encodeURIComponent(session.id)}`, { auth: false, credentials: "include" });
        } catch {
          failed += 1;
        }
      }
      if (!(await loadSessions())) throw new Error("Les sessions ont été traitées, mais la liste n’a pas pu être actualisée.");
      if (failed) throw new Error(`${failed} session${failed > 1 ? "s" : ""} n’ont pas pu être fermée${failed > 1 ? "s" : ""}. Actualisez la liste et réessayez.`);
    } finally {
      setClosingOtherSessions(false);
    }
  };
  const copyPersonalLink = async () => {
    try {
      await Clipboard.setStringAsync(personalLink);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2200);
    } catch {
      setError("Impossible de copier le lien sur cet appareil.");
    }
  };
  const sharePersonalLink = async () => {
    try {
      const message = `SPV@${user.username}\n${personalLink}`;
      if (Platform.OS === "web" && typeof navigator !== "undefined" && navigator.share) {
        await navigator.share({ title: "SPILOVEURE Chat", text: message, url: personalLink });
      } else if (Platform.OS === "web") {
        await Clipboard.setStringAsync(message);
        setLinkCopied(true);
        setTimeout(() => setLinkCopied(false), 2200);
      } else {
        await Share.share({ title: "SPILOVEURE Chat", message });
      }
    } catch (e: any) {
      if (e?.name !== "AbortError") setError(e?.message || "Impossible de partager le lien.");
    }
  };
  const info = (title: string, description: string) => (
    <View style={styles.info} key={title}>
      <Ionicons name="information-circle-outline" size={19} color={blue} />
      <View style={styles.infoCopy}>
        <Text style={styles.rowTitle}>{title}</Text>
        <Text style={styles.secondary}>{description}</Text>
      </View>
    </View>
  );
  const action = (title: string, onPress?: () => void, icon = "chevron-forward") => (
    <TouchableOpacity onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={title} testID={`profile-settings-action-${title.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`} style={styles.action}>
      <Text style={[styles.actionText, !onPress && styles.actionDisabled]}>{title}</Text>
      <Ionicons name={icon as any} size={18} color={blue} />
    </TouchableOpacity>
  );
  const switchRow = (title: string, detail: string, key: "show_presence" | "allow_contacts" | "high_contrast" | "reduce_motion" | "auto_load_media") => (
    <TouchableOpacity onPress={() => updatePrivacy(key)} style={styles.settingRow} accessibilityRole="switch" accessibilityState={{ checked: settings[key] }} testID={`profile-privacy-${key}`}>
      <View style={styles.infoCopy}><Text style={styles.rowTitle}>{title}</Text><Text style={styles.secondary}>{detail}</Text></View>
      <View style={[styles.switch, settings[key] && styles.switchOn]}><View style={[styles.knob, settings[key] && styles.knobOn]} /></View>
    </TouchableOpacity>
  );
  const choiceRow = <K extends keyof Settings>(title: string, values: Array<{ value: Settings[K]; label: string }>, key: K) => (
    <View style={styles.choiceBlock} key={title}>
      <Text style={styles.rowTitle}>{title}</Text>
      <View style={styles.choiceRow}>{values.map(item => {
        const selected = settings[key] === item.value;
        return <TouchableOpacity key={String(item.value)} onPress={() => void updateSetting(key, item.value)} accessibilityRole="radio" accessibilityState={{ selected }} style={[styles.choice, selected && styles.choiceActive]}>
          <Text style={[styles.choiceText, selected && styles.choiceTextActive]}>{item.label}</Text>
        </TouchableOpacity>;
      })}</View>
    </View>
  );
  const clearAllDrafts = async () => {
    const [activeConversations, archivedConversations] = await Promise.all([
      messengerApi.conversations(false),
      messengerApi.conversations(true),
    ]);
    const drafts = [...new Map([...activeConversations, ...archivedConversations]
      .filter(conversation => Boolean(conversation.draft?.trim()))
      .map(conversation => [conversation.id, conversation])).values()];
    const results = await Promise.allSettled(drafts.map(conversation =>
      messengerApi.patchConversation(conversation.id, { draft: "" }),
    ));
    const failed = results.filter(result => result.status === "rejected").length;
    if (failed) throw new Error(`Impossible de supprimer ${failed} brouillon${failed === 1 ? "" : "s"}.`);
  };
  const exportHistory = async () => {
    if (typeof document === "undefined") {
      setError("L’export de l’historique est disponible depuis le navigateur Web.");
      return;
    }
    setBusy(true); setError("");
    try {
      const conversations = await api.get<Conversation[]>("/messenger/conversations");
      const exported = [];
      for (const conversation of conversations.filter(item => item.kind === "private")) {
        const messages: Message[] = [];
        let before = "";
        for (let page = 0; page < 20; page += 1) {
          const query = new URLSearchParams({ limit: "100" });
          if (before) query.set("before", before);
          const result = await api.get<{ items: Message[]; has_more: boolean }>(
            `/messenger/conversations/${encodeURIComponent(conversation.id)}/messages?${query.toString()}`,
          );
          if (!result.items.length) break;
          messages.unshift(...result.items);
          if (!result.has_more || messages.length >= 2000) break;
          before = result.items[0].id;
        }
        exported.push({ title: conversation.title, kind: conversation.is_saved ? "saved" : "private", messages });
      }
      const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(), conversations: exported }, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `spiloveure-chat-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      setError(e?.detail || "L’export de l’historique a échoué.");
    } finally { setBusy(false); }
  };

  const renderSection = () => {
    if (!section) return null;
    switch (section) {
      case "Compte":
        return <>
          {info("Identifiants", "L’e-mail, le nom d’utilisateur ou le numéro de téléphone permettent de se connecter avec le même mot de passe.")}
          <View style={styles.chatAccountsSection}>
            <View style={styles.accountListHeading}>
              <View style={styles.infoCopy}>
                <Text style={styles.rowTitle}>Comptes Chat sur cet appareil</Text>
                <Text style={styles.secondary}>Jusqu’à quatre comptes, chacun avec sa propre session.</Text>
              </View>
              {accountsLoading ? <ActivityIndicator color={blue} /> : null}
            </View>
            {accounts.map(account => {
              const accountName = [account.user.profile_name, account.user.profile_first_name].filter(Boolean).join(" ")
                || account.user.full_name || account.user.chat_username || account.user.username;
              return <View key={account.session_id} style={styles.chatAccountCard} testID={`chat-account-${account.user.id}`}>
                <View style={styles.accountAvatar}>
                  <Text style={styles.accountAvatarInitial}>{accountName.slice(0, 1).toLocaleUpperCase() || "?"}</Text>
                </View>
                <View style={styles.accountCopy}>
                  <Text style={styles.rowTitle} numberOfLines={1} testID={`chat-account-name-${account.user.id}`}>{accountName}</Text>
                  <Text style={styles.secondary} numberOfLines={1}>@{account.user.chat_username || account.user.username}</Text>
                  <Text style={[styles.accountStatus, account.active && styles.accountStatusActive]} testID={`chat-account-state-${account.user.id}`}>
                    {account.active ? "Compte actif" : "Session conservée"}
                  </Text>
                </View>
                <View style={styles.accountActions}>
                  {!account.active ? <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={`Passer au compte ${accountName}`}
                    testID={`chat-account-switch-${account.user.id}`}
                    disabled={!!accountActionId}
                    onPress={() => void switchChatAccount(account)}
                    style={styles.accountSwitch}
                  >
                    {accountActionId === account.session_id ? <ActivityIndicator size="small" color={blue} /> : <Text style={styles.actionText}>Utiliser</Text>}
                  </TouchableOpacity> : null}
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={`Retirer le compte ${accountName} de cet appareil`}
                    testID={`chat-account-remove-${account.user.id}`}
                    disabled={!!accountActionId}
                    onPress={() => setRemoveAccount(account)}
                    style={styles.accountRemove}
                  ><Ionicons name="close-circle-outline" size={20} color="#b63843" /></TouchableOpacity>
                </View>
              </View>;
            })}
            {!accountsLoading && !accounts.length ? <Text style={styles.secondary}>Aucun compte Chat enregistré sur cet appareil.</Text> : null}
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Ajouter un compte Chat"
              testID="chat-account-add"
              disabled={accountsLoading || accounts.length >= 4 || !!accountActionId}
              onPress={() => { setAccountIdentifier(""); setAccountPassword(""); setAddAccountOpen(true); }}
              style={[styles.addAccountButton, (accounts.length >= 4 || !!accountActionId) && styles.addAccountDisabled]}
            >
              <Ionicons name="add-circle-outline" size={20} color={accounts.length >= 4 ? muted : blue} />
              <Text style={[styles.actionText, accounts.length >= 4 && styles.actionDisabled]}>
                {accounts.length >= 4 ? "Limite de quatre comptes atteinte" : "Ajouter un compte"}
              </Text>
            </TouchableOpacity>
          </View>
          <View style={styles.settingRow}><View><Text style={styles.secondary}>Nom d’utilisateur du compte principal</Text><Text style={styles.rowTitle}>{user.account_username || user.username}</Text></View></View>
          <View style={styles.usernameEditor}>
            <Text style={styles.secondary}>Nom d’utilisateur SPILOVEURE Chat</Text>
            <View style={styles.usernameInputRow}>
              <Text style={styles.handle}>SPV@</Text>
              <TextInput value={chatUsername} onChangeText={setChatUsername} autoCapitalize="none" autoCorrect={false} maxLength={60} placeholder="nom_utilisateur" style={styles.usernameInput} accessibilityLabel="Nom d’utilisateur du Chat" />
              <TouchableOpacity onPress={() => void saveChatUsername()} disabled={usernameSaving} style={styles.usernameSave}>
                <Text style={styles.actionText}>{usernameSaving ? "…" : "Enregistrer"}</Text>
              </TouchableOpacity>
            </View>
            {usernameNotice ? <Text style={styles.usernameNotice}>{usernameNotice}</Text> : null}
          </View>
          <View style={styles.settingRow}><View><Text style={styles.secondary}>E-mail</Text><Text style={styles.rowTitle} testID="profile-settings-masked-email">{maskEmail(user.email)}</Text></View></View>
          <View style={styles.settingRow}><View><Text style={styles.secondary}>Téléphone</Text><Text style={styles.rowTitle}>{user.phone || "Non renseigné"}</Text></View></View>
          {action("Réinitialiser le mot de passe", () => router.push("/forgot-password" as any), "lock-closed-outline")}
          <View style={styles.personalLink}>
            <Text style={styles.rowTitle}>Mon lien personnel SPILOVEURE</Text>
            <Text style={styles.handle}>SPV@{user.username}</Text>
            <Text selectable style={styles.link}>{personalLink}</Text>
            <View style={styles.linkActions}>
              <TouchableOpacity onPress={() => void copyPersonalLink()} style={styles.linkButton}><Ionicons name={linkCopied ? "checkmark-circle" : "copy-outline"} size={16} color={blue} /><Text style={styles.actionText}>{linkCopied ? "Copié" : "Copier"}</Text></TouchableOpacity>
              <TouchableOpacity onPress={() => void sharePersonalLink()} style={styles.linkButton}><Ionicons name="share-social-outline" size={16} color={blue} /><Text style={styles.actionText}>Partager</Text></TouchableOpacity>
            </View>
          </View>
          {info("Changer de numéro", "La vérification nécessaire pour remplacer le numéro de connexion n’est pas encore disponible.")}
        </>;
      case "Confidentialité":
        return <>
          {settingsLoading ? <ActivityIndicator color={blue} /> : <>
            {switchRow("Afficher ma présence", "Autoriser les membres à voir quand vous êtes en ligne.", "show_presence")}
            {switchRow("Demandes de contact", "Autoriser les membres à vous ajouter.", "allow_contacts")}
            {choiceRow("Délai par défaut des nouveaux messages", [
              { value: 0, label: "Désactivé" }, { value: 86400, label: "24 h" },
              { value: 604800, label: "7 jours" }, { value: 7776000, label: "90 jours" },
            ], "default_disappearing_seconds")}
          </>}
          {action("Voir les contacts bloqués", onOpenContacts, "ban-outline")}
          {info("Messages éphémères", "Le délai par défaut s’applique aux futurs messages des nouvelles discussions. Il ne supprime pas l’historique déjà envoyé.")}
        </>;
      case "Listes":
        return <>
          <ChatListsManager mode="lists" />
          {action("Gérer mes contacts", onOpenContacts, "people-outline")}
          {info("Groupes", "La gestion des groupes reste séparée des listes et n’est pas encore disponible dans le Chat.")}
        </>;
      case "Discussions":
        return <>
          {action("Ouvrir mes discussions", onOpenChats, "chatbubbles-outline")}
          {action("Exporter l’historique", () => void exportHistory(), "download-outline")}
          {info("Export local", "L’export crée une copie lisible des messages privés et de leurs métadonnées. Les fichiers protégés ne sont pas inclus.")}
        </>;
      case "Apparence":
        return <>
          {choiceRow("Thème du Chat", [{ value: "light", label: "Clair" }, { value: "dark", label: "Sombre" }], "appearance")}
          {choiceRow("Couleur des messages envoyés", [{ value: "blue", label: "Bleu" }, { value: "green", label: "Vert" }, { value: "gold", label: "Doré" }], "message_color")}
          {info("Application", "Ces réglages s’appliquent à l’interface du Chat et aux bulles de conversation sur cet appareil.")}
        </>;
      case "Diffusions":
        return <>
          <ChatListsManager mode="broadcasts" />
          {info("Envoi individuel", "Chaque contact reçoit son propre message privé. La diffusion demande une confirmation avant l’envoi et ne crée pas de groupe.")}
        </>;
      case "Accessibilité":
        return <>
          {choiceRow("Taille des messages", [
            { value: 1, label: "Normale" }, { value: 1.1, label: "Un peu plus grande" },
            { value: 1.2, label: "Grande" }, { value: 22 / 16, label: "Maximum" },
          ], "font_scale")}
          {switchRow("Contraste renforcé", "Renforcer la lisibilité des bulles et du texte.", "high_contrast")}
          {switchRow("Réduire les animations", "Limiter les mouvements décoratifs du Chat.", "reduce_motion")}
          {info("Zoom et lecteur d’écran", "Le zoom global et le lecteur d’écran restent aussi contrôlés par les réglages d’accessibilité de votre navigateur ou appareil.")}
        </>;
      case "Notifications":
        return <>
          <NotificationSettingsPanel userId={user.id} />
          {info(t("chat.notifications.browser_scope"), t("chat.notifications.browser_scope_desc"))}
        </>;
      case "Stockage et données":
        return null;
    }
  };

  const detectedNetworks: Partial<Record<NetworkKind, boolean>> = {
    mobile: networkStatus.available && networkStatus.kind === "mobile",
    wifi: networkStatus.available && networkStatus.kind === "wifi",
    roaming: networkStatus.available && networkStatus.kind === "roaming",
  };

  return <View style={[styles.root, settings.appearance === "dark" && { backgroundColor: "#111827" }]}>
    {section === null ? <ProfileSettingsHome
      username={user.username}
      accountUsername={user.account_username}
      accounts={accounts}
      accountsLoading={accountsLoading}
      switchingAccountId={accountActionId}
      displayName={[user.profile_name, user.profile_first_name].filter(Boolean).join(" ") || user.full_name || user.account_username || user.username}
      phone={user.phone}
      chatUsername={user.chat_username || user.username}
      language={LANG_LABELS[lang].native}
      photo={user.profile_photo || undefined}
      displayNameColor={displayNameColor}
      dark={settings.appearance === "dark"}
      onSwitchAccount={switchChatAccount}
      onManageAccounts={() => {
        setError("");
        setSection("Compte");
      }}
      onPhotoView={() => setPhotoViewerOpen(true)}
      onPhotoChange={() => setPhotoOpen(true)}
      onOpen={name => {
        setError("");
        if (name === "Compte" && onOpenProfileEdit) {
          onOpenProfileEdit();
          return;
        }
        if (name === "Paramètres des échanges" && onOpenConversationSettings) {
          onOpenConversationSettings();
          return;
        }
        if (name === "Confidentialité" && onOpenPrivacySecuritySettings) {
          onOpenPrivacySecuritySettings();
          return;
        }
        if (isProfileSection(name)) setSection(name);
      }}
    /> : section === "Stockage et données" ? <View style={styles.storageDetail}>
      {!storageNestedPageOpen ? <View style={[styles.header, styles.storageHeader]}>
        <TouchableOpacity onPress={() => { setError(""); setSection(null); }} accessibilityRole="button" accessibilityLabel="Retour aux paramètres du profil" style={styles.back}>
          <Ionicons name="arrow-back" size={20} color={blue} />
        </TouchableOpacity>
        <Text style={styles.title}>{sectionTitleKey[section] ? t(`chat.profile.${sectionTitleKey[section]}`) : section}</Text>
      </View> : null}
      <DataStorageSettingsPanel
        preferences={storagePreferences}
        autoLoadEnabled={settings.auto_load_media !== false}
        cacheStats={cacheStats}
        usageStats={usageStats}
        serverStorage={serverStorage}
        networkAvailability={detectedNetworks}
        availability={{
          network: { mobile: true, wifi: true, roaming: true },
          storageLocations,
          streamingMedia: true,
          saveToGallery: isNativeGalleryAvailable(),
          cacheManagement: typeof indexedDB !== "undefined",
          drafts: true,
          callDataSaver: false,
          proxy: false,
        }}
        proxyInfo={{
          available: false,
          enabled: false,
          description: "Les paramètres proxy ne sont pas disponibles avec la connexion HTTPS sécurisée de SPILOVEURE.",
        }}
        loading={storageLoading}
        error={storageError}
        onNestedPageChange={setStorageNestedPageOpen}
        onRefresh={refreshDataStorage}
        onPreferencesChange={saveStoragePreferences}
        onAutoLoadChange={enabled => updateSetting("auto_load_media", enabled)}
        onClearCache={async () => {
          await clearPersistentMediaCache(user.id);
          setCacheStats(await getPersistentMediaCacheStats());
        }}
        onClearDrafts={clearAllDrafts}
        onResetUsage={async () => {
          const empty = await resetDataUsageStats(user.id);
          setUsageStats(empty);
        }}
      />
    </View> : section === "Appareils connectés" ? <View style={styles.storageDetail}>
      <View style={[styles.header, styles.storageHeader]}>
        <TouchableOpacity onPress={() => { setError(""); setSection(null); }} accessibilityRole="button" accessibilityLabel="Retour aux paramètres du profil" style={styles.back}>
          <Ionicons name="arrow-back" size={20} color={blue} />
        </TouchableOpacity>
        <Text style={styles.title}>Appareils</Text>
      </View>
      <ConnectedDevicesSettingsPanel
        sessions={sessions}
        loading={sessionsLoading}
        error={error}
        busySessionId={sessionActionId}
        closingOthers={closingOtherSessions}
        onRefresh={() => void loadSessions()}
        onRevokeSession={revokeSession}
        onCloseOtherSessions={closeOtherSessions}
      />
    </View> : section === "Dossiers d’échanges" ? <View style={styles.storageDetail}>
      <View style={[styles.header, styles.storageHeader]}>
        <TouchableOpacity onPress={() => { setFolderError(""); setSection(null); }} accessibilityRole="button" accessibilityLabel="Retour aux paramètres du profil" style={styles.back}>
          <Ionicons name="arrow-back" size={20} color={blue} />
        </TouchableOpacity>
        <Text style={styles.title}>Dossiers</Text>
      </View>
      {folderError ? <Text style={styles.error}>{folderError}</Text> : null}
      <ChatFoldersSettingsPanel
        userId={user.id}
        folders={chatFolders}
        conversations={folderConversations}
        loading={folderLoading}
        onFoldersChange={updateChatFolders}
      />
    </View> : section === "Langue de l’application" ? <LanguageSettingsPanel onBack={() => setSection(null)} /> : <KeyboardAvoidingView style={styles.detailKeyboard} behavior="padding" keyboardVerticalOffset={0}>
      <ScrollView style={styles.detail} contentContainerStyle={styles.detailContent} testID="profile-settings-detail" keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
        <View style={styles.header}>
          <TouchableOpacity onPress={() => { setError(""); setSection(null); }} accessibilityRole="button" accessibilityLabel="Retour aux paramètres du profil" style={styles.back}>
            <Ionicons name="arrow-back" size={20} color={blue} />
          </TouchableOpacity>
          <Text style={styles.title}>{sectionTitleKey[section] ? t(`chat.profile.${sectionTitleKey[section]}`) : section}</Text>
        </View>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {renderSection()}
      </ScrollView>
    </KeyboardAvoidingView>}
    <ProfilePhotoManager mode="chat" visible={photoOpen} onClose={() => setPhotoOpen(false)} />
    <ProfilePhotoViewer
      photo={photoViewerOpen && user.profile_photo ? { uri: user.profile_photo, label: user.profile_name || user.username } : null}
      onClose={() => setPhotoViewerOpen(false)}
    />
    <Modal visible={addAccountOpen} transparent animationType="fade" onRequestClose={() => {
      if (accountActionId !== "add") {
        setAddAccountOpen(false); setAccountIdentifier(""); setAccountPassword("");
      }
    }}>
      <KeyboardAvoidingView behavior="padding" style={styles.accountModalBackdrop}>
        <View style={styles.accountModal}>
          <Text style={styles.accountModalTitle}>Ajouter un compte Chat</Text>
          <Text style={styles.secondary}>Connectez un autre compte vérifié. Votre session principale ne changera pas.</Text>
          <TextInput
            value={accountIdentifier}
            onChangeText={setAccountIdentifier}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="username"
            accessibilityLabel="E-mail, nom d’utilisateur ou téléphone du compte"
            testID="chat-account-identifier"
            placeholder="E-mail, nom d’utilisateur ou téléphone"
            style={styles.accountInput}
          />
          <TextInput
            value={accountPassword}
            onChangeText={setAccountPassword}
            secureTextEntry
            autoComplete="current-password"
            accessibilityLabel="Mot de passe du compte Chat"
            testID="chat-account-password"
            placeholder="Mot de passe"
            style={styles.accountInput}
          />
          <Text style={styles.accountPrivacyNote}>Le mot de passe sert uniquement à vérifier la connexion. Il n’est pas conservé sur l’appareil.</Text>
          <View style={styles.accountModalActions}>
            <TouchableOpacity
              accessibilityRole="button"
              testID="chat-account-add-cancel"
              disabled={accountActionId === "add"}
              onPress={() => { setAddAccountOpen(false); setAccountIdentifier(""); setAccountPassword(""); }}
              style={styles.accountModalSecondary}
            ><Text style={styles.accountModalSecondaryText}>Annuler</Text></TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              testID="chat-account-add-submit"
              disabled={!accountIdentifier.trim() || !accountPassword || accountActionId === "add"}
              onPress={() => void addChatAccount()}
              style={[styles.accountModalPrimary, (!accountIdentifier.trim() || !accountPassword || accountActionId === "add") && styles.addAccountDisabled]}
            >{accountActionId === "add" ? <ActivityIndicator color="#fff" /> : <Text style={styles.accountModalPrimaryText}>Se connecter</Text>}</TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
    <Modal visible={!!removeAccount} transparent animationType="fade" onRequestClose={() => setRemoveAccount(null)}>
      <View style={styles.accountModalBackdrop}>
        <View style={styles.accountModal}>
          <Text style={styles.accountModalTitle}>Retirer ce compte ?</Text>
          <Text style={styles.secondary}>Cette action ferme uniquement sa session sur cet appareil. Les autres comptes ne seront pas déconnectés.</Text>
          <View style={styles.accountModalActions}>
            <TouchableOpacity
              accessibilityRole="button"
              testID="chat-account-remove-cancel"
              disabled={!!accountActionId}
              onPress={() => setRemoveAccount(null)}
              style={styles.accountModalSecondary}
            ><Text style={styles.accountModalSecondaryText}>Annuler</Text></TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              testID="chat-account-remove-confirm"
              disabled={!!accountActionId}
              onPress={() => void removeChatAccount()}
              style={[styles.accountModalPrimary, styles.accountRemoveConfirm]}
            >{accountActionId === removeAccount?.session_id ? <ActivityIndicator color="#fff" /> : <Text style={styles.accountModalPrimaryText}>Retirer</Text>}</TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, backgroundColor: chatVisual.canvas },
  detail: { flex: 1, minHeight: 0, backgroundColor: chatVisual.canvas, paddingHorizontal: 18, paddingTop: 22 },
  detailKeyboard: { flex: 1, minHeight: 0 },
  storageDetail: { flex: 1, minHeight: 0, backgroundColor: chatVisual.canvas },
  storageHeader: { paddingHorizontal: 18, paddingTop: 22, marginBottom: 12 },
  detailContent: { paddingBottom: 120 },
  header: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 16 },
  back: { width: 42, height: 42, borderRadius: 14, backgroundColor: chatVisual.surfaceBlue, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: chatVisual.border },
  title: { flex: 1, color: ink, fontSize: 21, fontWeight: "800", letterSpacing: -0.45 },
  info: { flexDirection: "row", alignItems: "flex-start", gap: 10, backgroundColor: chatVisual.surface, borderRadius: 16, padding: 15, marginVertical: 8, borderWidth: 1, borderColor: chatVisual.border },
  infoCopy: { flex: 1, minWidth: 0 },
  rowTitle: { color: ink, fontSize: 14, fontWeight: "700" },
  secondary: { color: muted, fontSize: 12, lineHeight: 18, marginTop: 3 },
  settingRow: { minHeight: 68, flexDirection: "row", alignItems: "center", gap: 12, borderBottomWidth: 1, borderColor: chatVisual.border, paddingVertical: 10 },
  switch: { width: 40, height: 23, borderRadius: 14, backgroundColor: "#d3d9e2", padding: 3, justifyContent: "center" },
  switchOn: { backgroundColor: blue },
  knob: { width: 17, height: 17, backgroundColor: "#fff", borderRadius: 9 },
  knobOn: { alignSelf: "flex-end" },
  choiceBlock: { marginVertical: 10, gap: 8 },
  choiceRow: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  choice: { minHeight: 39, borderRadius: 11, borderWidth: 1, borderColor: "#dbe4f0", backgroundColor: "#fffefa", paddingHorizontal: 14, alignItems: "center", justifyContent: "center" },
  choiceActive: { backgroundColor: "#edf4ff", borderColor: blue },
  choiceText: { color: muted, fontSize: 12, fontWeight: "700" },
  choiceTextActive: { color: blue },
  storageCard: { borderRadius: 15, padding: 16, marginVertical: 8, backgroundColor: "#fffefa", borderColor: "#e2e8f0", borderWidth: 1 },
  storageAmount: { color: blue, fontSize: 24, fontWeight: "900", marginTop: 5 },
  action: { minHeight: 50, flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderRadius: 12, borderWidth: 1, borderColor: "#dfe8f5", paddingHorizontal: 14, backgroundColor: "#fffefa", marginVertical: 7 },
  refresh: { minHeight: 42, flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  actionText: { color: blue, fontWeight: "800", fontSize: 13 },
  actionDisabled: { color: muted },
  dangerText: { color: "#c43e48", fontWeight: "700", fontSize: 12 },
  error: { color: "#bf3e45", backgroundColor: "#fff1f0", padding: 10, borderRadius: 10, marginBottom: 8 },
  personalLink: { backgroundColor: "#fffefa", borderColor: "#e2e8f0", borderWidth: 1, borderRadius: 15, padding: 15, marginVertical: 9 },
  usernameEditor: { backgroundColor: "#fffefa", borderColor: "#e2e8f0", borderWidth: 1, borderRadius: 15, padding: 15, marginVertical: 9 },
  usernameInputRow: { flexDirection: "row", alignItems: "center", gap: 7, marginTop: 7 },
  usernameInput: { flex: 1, minWidth: 0, color: ink, fontSize: 14, paddingVertical: 9, paddingHorizontal: 10, backgroundColor: "#f8fafc", borderWidth: 1, borderColor: "#e2e8f0", borderRadius: 10 },
  usernameSave: { paddingVertical: 9, paddingHorizontal: 10, borderRadius: 9, backgroundColor: "#e6efff" },
  usernameNotice: { color: "#13864b", fontSize: 12, fontWeight: "700", marginTop: 7 },
  handle: { color: ink, fontSize: 15, fontWeight: "900", marginTop: 5 },
  link: { color: blue, fontSize: 11, lineHeight: 17, marginTop: 3, overflowWrap: "anywhere", wordBreak: "break-word" } as any,
  linkActions: { flexDirection: "row", gap: 10, marginTop: 10 },
  linkButton: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "#e8f0ff", borderRadius: 18, minHeight: 34, paddingHorizontal: 12 },
  chatAccountsSection: { marginVertical: 12 },
  accountListHeading: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  chatAccountCard: { flexDirection: "row", alignItems: "center", gap: 10, padding: 12, marginVertical: 5, borderRadius: 14, backgroundColor: "#fffefa", borderWidth: 1, borderColor: "#e2e8f0" },
  accountAvatar: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: chatVisual.surfaceBlue },
  accountAvatarInitial: { color: blue, fontSize: 17, fontWeight: "900" },
  accountCopy: { flex: 1, minWidth: 0 },
  accountStatus: { color: muted, fontSize: 11, fontWeight: "700", marginTop: 4 },
  accountStatusActive: { color: chatVisual.success },
  accountActions: { alignItems: "center", gap: 4 },
  accountSwitch: { minWidth: 65, minHeight: 34, paddingHorizontal: 9, alignItems: "center", justifyContent: "center", borderRadius: 10, backgroundColor: chatVisual.surfaceBlue },
  accountRemove: { width: 36, height: 34, alignItems: "center", justifyContent: "center" },
  addAccountButton: { minHeight: 48, marginTop: 7, paddingHorizontal: 14, flexDirection: "row", gap: 9, alignItems: "center", justifyContent: "center", borderRadius: 12, borderWidth: 1, borderColor: chatVisual.borderStrong, backgroundColor: chatVisual.surfaceSoft },
  addAccountDisabled: { opacity: 0.55 },
  accountModalBackdrop: { flex: 1, alignItems: "center", justifyContent: "center", padding: 20, backgroundColor: "rgba(10, 24, 48, .5)" },
  accountModal: { width: "100%", maxWidth: 420, borderRadius: 20, padding: 20, backgroundColor: chatVisual.surface, gap: 10 },
  accountModalTitle: { color: ink, fontSize: 19, fontWeight: "900" },
  accountInput: { minHeight: 48, paddingHorizontal: 13, borderRadius: 11, borderWidth: 1, borderColor: chatVisual.borderStrong, backgroundColor: chatVisual.surfaceSoft, color: ink },
  accountPrivacyNote: { color: muted, fontSize: 11, lineHeight: 16 },
  accountModalActions: { flexDirection: "row", justifyContent: "flex-end", gap: 9, marginTop: 7 },
  accountModalSecondary: { minHeight: 42, minWidth: 90, paddingHorizontal: 13, alignItems: "center", justifyContent: "center", borderRadius: 11, backgroundColor: chatVisual.surfaceSoft },
  accountModalSecondaryText: { color: ink, fontSize: 13, fontWeight: "800" },
  accountModalPrimary: { minHeight: 42, minWidth: 104, paddingHorizontal: 14, alignItems: "center", justifyContent: "center", borderRadius: 11, backgroundColor: blue },
  accountModalPrimaryText: { color: "#fff", fontSize: 13, fontWeight: "800" },
  accountRemoveConfirm: { backgroundColor: chatVisual.danger },
});
