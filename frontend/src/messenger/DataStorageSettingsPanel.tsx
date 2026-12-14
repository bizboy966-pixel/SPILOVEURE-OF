import React, { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import Svg, { Circle } from "react-native-svg";
import { chatVisual } from "./chatVisualTokens";
import type {
  CacheScope,
  DataStoragePreferences,
  DataUsageStats,
  MediaCacheStats,
  MediaKindStats,
  MediaKind,
  NetworkKind,
  ServerStorageUsage,
} from "./dataStorage";

type DataStorageAvailability = {
  network?: Partial<Record<NetworkKind, boolean>>;
  storageLocations?: { phone: boolean; sd: boolean; nativeCache: boolean };
  streamingMedia?: boolean;
  saveToGallery?: boolean;
  cacheManagement?: boolean;
  drafts?: boolean;
  callDataSaver?: boolean;
  proxy?: boolean;
};
type ProxyInfo = { available: boolean; enabled?: boolean; description?: string };

export type DataStorageSettingsPanelProps = {
  preferences: DataStoragePreferences;
  autoLoadEnabled: boolean;
  cacheStats: MediaCacheStats | null;
  usageStats: DataUsageStats | null;
  serverStorage?: ServerStorageUsage | null;
  networkAvailability: Partial<Record<NetworkKind, boolean>>;
  availability: DataStorageAvailability;
  proxyInfo?: ProxyInfo;
  loading?: boolean;
  error?: string | null;
  onRefresh: () => void | Promise<void>;
  onPreferencesChange: (changes: Partial<DataStoragePreferences>) => void | Promise<void>;
  onAutoLoadChange: (enabled: boolean) => void | Promise<void>;
  onClearCache: () => void | Promise<void>;
  onClearDrafts: () => void | Promise<void>;
  onResetUsage: () => void | Promise<void>;
  onNestedPageChange?: (isOpen: boolean) => void;
  onOpenProxySettings?: () => void;
};

type DetailPage = "overview" | "cache" | "usage" | "proxy";
type UsageFilter = "all" | "mobile" | "wifi" | "roaming";
type CacheFilter = "chats" | "media" | "files";
type DownloadLimitKey = typeof DOWNLOAD_LIMITS[number]["key"];
type DialogState =
  | { kind: "storageLocation" }
  | { kind: "retention"; scope: CacheScope }
  | { kind: "maxCache" }
  | { kind: "callSaver" }
  | { kind: "download"; network: Exclude<NetworkKind, "unknown"> }
  | { kind: "clearCache" }
  | { kind: "clearDrafts" }
  | { kind: "resetUsage" }
  | null;

const MEDIA_KINDS: MediaKind[] = ["documents", "voice", "photos", "videos", "music", "other"];
const NETWORKS: Exclude<NetworkKind, "unknown">[] = ["mobile", "wifi", "roaming"];
const CACHE_SCOPES: CacheScope[] = ["private", "groups", "channels", "stories"];
const DOWNLOAD_LIMITS = [
  { key: "photosMb", label: "Photos" },
  { key: "videosMb", label: "Vidéos" },
  { key: "voiceMb", label: "Audio et messages vocaux" },
  { key: "filesMb", label: "Fichiers" },
] as const;
const PROXY_UNAVAILABLE_MESSAGE = "Les paramètres proxy ne sont pas disponibles avec la connexion HTTPS sécurisée de SPILOVEURE.";

const MEDIA_LABELS: Record<MediaKind, string> = {
  documents: "Documents",
  voice: "Messages vocaux",
  photos: "Photos",
  videos: "Vidéos",
  music: "Musique",
  other: "Autres",
};
const MEDIA_ICONS: Record<MediaKind, keyof typeof MaterialCommunityIcons.glyphMap> = {
  documents: "file-document-outline",
  voice: "microphone-outline",
  photos: "image-outline",
  videos: "video-outline",
  music: "music-note",
  other: "dots-horizontal-circle-outline",
};
const NETWORK_LABELS: Record<Exclude<NetworkKind, "unknown">, string> = {
  mobile: "Réseau mobile",
  wifi: "Wi-Fi",
  roaming: "Itinérance",
};
const SCOPE_LABELS: Record<CacheScope, string> = {
  private: "Échanges privés",
  groups: "Groupes",
  channels: "Canaux",
  stories: "Stories",
  other: "Autres",
};
const RETENTION_OPTIONS = [
  { label: "Jamais", value: null },
  { label: "2 jours", value: 2 },
  { label: "1 semaine", value: 7 },
  { label: "1 mois", value: 30 },
  { label: "3 mois", value: 90 },
];
const CACHE_LIMITS = [
  { label: "5 Go", value: 5 * 1024 ** 3 },
  { label: "16 Go", value: 16 * 1024 ** 3 },
  { label: "32 Go", value: 32 * 1024 ** 3 },
  { label: "Illimité", value: null },
] as const;
const CALL_SAVER_OPTIONS: { label: string; value: DataStoragePreferences["callDataSaver"] }[] = [
  { label: "Désactivé", value: "off" },
  { label: "Réseau mobile", value: "mobile" },
  { label: "Itinérance", value: "roaming" },
  { label: "Toujours", value: "always" },
];
const FILTER_LABELS: Record<UsageFilter, string> = {
  all: "Tout",
  mobile: "Mobile",
  wifi: "Wi-Fi",
  roaming: "Itinérance",
};
const CACHE_FILTER_LABELS: Record<CacheFilter, string> = {
  chats: "Échanges",
  media: "Médias",
  files: "Fichiers",
};

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} o`;
  const units = ["Ko", "Mo", "Go", "To"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toLocaleString("fr-FR", { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[unit]}`;
}

function formatRetention(days: number | null | undefined): string {
  if (days == null || days === 0) return "Jamais";
  if (days === 1) return "1 jour";
  if (days === 7) return "1 semaine";
  if (days === 30) return "1 mois";
  if (days === 90) return "3 mois";
  return `${days} jours`;
}

function emptyEntry(): MediaKindStats {
  return { bytes: 0, count: 0 };
}

export default function DataStorageSettingsPanel({
  preferences,
  autoLoadEnabled,
  cacheStats,
  usageStats,
  serverStorage,
  networkAvailability,
  availability,
  proxyInfo,
  loading = false,
  error,
  onRefresh,
  onPreferencesChange,
  onAutoLoadChange,
  onClearCache,
  onClearDrafts,
  onResetUsage,
  onNestedPageChange,
  onOpenProxySettings,
}: DataStorageSettingsPanelProps) {
  const [page, setPage] = useState<DetailPage>("overview");
  const [usageFilter, setUsageFilter] = useState<UsageFilter>("all");
  const [cacheFilter, setCacheFilter] = useState<CacheFilter>("media");
  const [dialog, setDialog] = useState<DialogState>(null);
  const [selectedStorageLocation, setSelectedStorageLocation] = useState<DataStoragePreferences["storageLocation"]>(preferences.storageLocation);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");

  const cacheRows = useMemo(() => MEDIA_KINDS.map(kind => ({
    kind,
    ...(cacheStats?.byKind?.[kind] ?? emptyEntry()),
  })), [cacheStats]);

  const filteredUsage = useMemo(() => {
    const hasKindBreakdown = usageFilter === "all"
      || MEDIA_KINDS.some(kind => (usageStats?.byNetworkKind?.[usageFilter as Exclude<NetworkKind, "unknown">]?.[kind]?.uploadBytes ?? 0)
        + (usageStats?.byNetworkKind?.[usageFilter as Exclude<NetworkKind, "unknown">]?.[kind]?.downloadBytes ?? 0) > 0);
    const totals = MEDIA_KINDS.reduce((acc, kind) => {
      const source = usageFilter === "all"
        ? usageStats?.byKind?.[kind]
        : usageStats?.byNetworkKind?.[usageFilter as Exclude<NetworkKind, "unknown">]?.[kind];
      acc[kind] = { upload: source?.uploadBytes ?? 0, download: source?.downloadBytes ?? 0 };
      return acc;
    }, {} as Record<MediaKind, { upload: number; download: number }>);
    const kindTotal = MEDIA_KINDS.reduce((sum, kind) => sum + totals[kind].upload + totals[kind].download, 0);
    const networkTotal = usageFilter === "all" || hasKindBreakdown
      ? kindTotal
      : (usageStats?.byNetwork?.[usageFilter as Exclude<NetworkKind, "unknown">]?.uploadBytes ?? 0)
        + (usageStats?.byNetwork?.[usageFilter as Exclude<NetworkKind, "unknown">]?.downloadBytes ?? 0);
    const hasMeasurement = Boolean(usageStats?.trackingStartedAt && networkTotal > 0);
    return { hasMeasurement, totals, networkTotal, breakdownAvailable: usageFilter === "all" || hasKindBreakdown };
  }, [usageStats, usageFilter]);

  const cacheTotal = cacheRows.reduce((sum, row) => sum + row.bytes, 0);
  const cacheCount = cacheStats?.fileCount ?? cacheRows.reduce((sum, row) => sum + row.count, 0);
  const usageTotal = filteredUsage.networkTotal;

  const runAction = async (action: () => void | Promise<void>) => {
    setBusy(true);
    setActionError("");
    try {
      await action();
      setDialog(null);
    } catch (error: any) {
      setActionError(error?.message || "L’opération n’a pas pu aboutir. Réessayez.");
    } finally {
      setBusy(false);
    }
  };

  const patchPreferences = (changes: Partial<DataStoragePreferences>) => {
    void onPreferencesChange(changes);
  };

  const setAutoDownload = (network: Exclude<NetworkKind, "unknown">, enabled: boolean) => {
    const current = preferences.autoDownload[network];
    patchPreferences({
      autoDownload: {
        ...preferences.autoDownload,
        [network]: { ...current, enabled },
      },
    } as Partial<DataStoragePreferences>);
  };

  const changeAutoDownloadLimit = (network: Exclude<NetworkKind, "unknown">, key: DownloadLimitKey, delta: number) => {
    const current = preferences.autoDownload[network];
    const maxMB = Math.max(0, current[key] + delta);
    patchPreferences({
      autoDownload: {
        ...preferences.autoDownload,
        [network]: { ...current, [key]: maxMB },
      },
    } as Partial<DataStoragePreferences>);
  };

  const updateRetention = (scope: CacheScope, days: number | null) => {
    patchPreferences({
      retentionDays: { ...preferences.retentionDays, [scope]: days },
    } as Partial<DataStoragePreferences>);
  };

  const updateGallery = (scope: "private" | "groups" | "channels", value: boolean) => {
    patchPreferences({
      saveToGallery: { ...preferences.saveToGallery, [scope]: value },
    } as Partial<DataStoragePreferences>);
  };

  const pageTitle = page === "cache" ? "Utilisation du stockage"
    : page === "usage" ? "Utilisation des données"
      : page === "proxy" ? "Proxy" : null;

  const navigateToPage = (next: DetailPage) => {
    setPage(next);
    onNestedPageChange?.(next !== "overview");
  };
  const navigationBack = () => navigateToPage("overview");

  return (
    <View style={styles.root} testID="data-storage-settings-panel">
      {pageTitle ? (
        <View style={styles.subHeader}>
          <Pressable
            onPress={navigationBack}
            style={styles.backButton}
            accessibilityRole="button"
            accessibilityLabel="Retour à Stockage et données"
            testID="data-storage-back"
          >
            <Ionicons name="arrow-back" size={20} color={chatVisual.brandDeep} />
          </Pressable>
          <Text style={styles.subTitle}>{pageTitle}</Text>
          {page === "usage" ? (
            <Pressable
              onPress={() => setDialog({ kind: "resetUsage" })}
              accessibilityRole="button"
              accessibilityLabel="Réinitialiser les statistiques d’utilisation"
              testID="data-storage-reset-usage"
              hitSlop={10}
            >
              <Ionicons name="refresh-outline" size={21} color={chatVisual.brand} />
            </Pressable>
          ) : <View style={styles.headerSpacer} />}
        </View>
      ) : null}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        testID="data-storage-content"
      >
        {error ? (
          <View style={styles.errorCard} accessibilityRole="alert">
            <Ionicons name="warning-outline" size={20} color={chatVisual.danger} />
            <View style={styles.flexOne}>
              <Text style={styles.errorTitle}>Actualisation impossible</Text>
              <Text style={styles.bodyText}>{error}</Text>
            </View>
            <Pressable onPress={onRefresh} accessibilityRole="button" accessibilityLabel="Réessayer" testID="data-storage-retry">
              <Ionicons name="refresh" size={20} color={chatVisual.brand} />
            </Pressable>
          </View>
        ) : null}

        {page === "overview" ? (
          <>
            <SectionCard title="Utilisation réseau et disque" icon="stats-chart-outline">
              <NavigationRow
                icon="server-outline"
                iconColor={chatVisual.brand}
                title="Utilisation du stockage"
                subtitle={cacheStats ? `${formatBytes(cacheTotal)} sur cet appareil · ${cacheCount.toLocaleString("fr-FR")} éléments` : "Mesure locale indisponible"}
                onPress={() => navigateToPage("cache")}
                testID="open-storage-detail"
              />
              <NavigationRow
                icon="cellular-outline"
                iconColor={chatVisual.success}
                title="Utilisation des données"
                subtitle={usageStats ? "Transferts mesurés par type et réseau" : "Statistiques non disponibles"}
                onPress={() => navigateToPage("usage")}
                testID="open-data-usage"
              />
              <Pressable
                style={styles.navigationRow}
                onPress={() => {
                  setSelectedStorageLocation(preferences.storageLocation);
                  setDialog({ kind: "storageLocation" });
                }}
                accessibilityRole="button"
                accessibilityLabel={`Emplacement de stockage. ${preferences.storageLocation === "sd" ? "Carte SD" : availability.storageLocations?.nativeCache ? "Téléphone" : "Stockage local de l’application"}`}
                testID="storage-location"
              >
                <View style={[styles.rowIcon, { backgroundColor: "#fbf4e8" }]}>
                  <Ionicons name="phone-portrait-outline" size={18} color={chatVisual.gold} />
                </View>
                <View style={styles.flexOne}>
                  <Text style={styles.rowTitle}>Emplacement de stockage</Text>
                  <Text style={styles.rowCaption}>Choisir où enregistrer les nouveaux médias en cache</Text>
                </View>
                <Text style={styles.valueText}>
                  {preferences.storageLocation === "sd"
                    ? "Carte SD"
                    : availability.storageLocations?.nativeCache ? "Téléphone" : "Stockage local"}
                </Text>
                <Ionicons name="chevron-forward" size={17} color={chatVisual.muted} />
              </Pressable>
              <InfoRow
                icon="cloud-outline"
                iconColor={chatVisual.brand}
                title="Fichiers du compte"
                value={serverStorage ? formatBytes(serverStorage.used_bytes) : "Non mesuré"}
                detail={serverStorage
                  ? `${serverStorage.file_count.toLocaleString("fr-FR")} fichier${serverStorage.file_count === 1 ? "" : "s"} · quota quotidien ${formatBytes(serverStorage.daily_upload_limit_bytes)}`
                  : "L’utilisation du stockage distant n’est pas disponible."}
              />
            </SectionCard>

            <SectionCard title="Téléchargement automatique des médias" icon="download-outline">
              {NETWORKS.map(network => {
                const rule = preferences.autoDownload[network];
                const supported = availability.network?.[network] !== false;
                const connected = networkAvailability[network] === true;
                return (
                  <View key={network} style={styles.settingRow}>
                    <View style={styles.flexOne}>
                      <Text style={styles.rowTitle}>{NETWORK_LABELS[network]}</Text>
                      <Text style={styles.rowCaption}>
                        {supported
                          ? `${rule?.enabled ? DOWNLOAD_LIMITS.map(limit => `${limit.label} ${rule[limit.key]} Mo`).join(" · ") : "Désactivé"}${connected ? " · Réseau actuel" : ""}`
                          : "La détection du réseau n’est pas prise en charge."}
                      </Text>
                    </View>
                    <Switch
                      value={supported && !!rule?.enabled}
                      onValueChange={value => setAutoDownload(network, value)}
                      disabled={!supported}
                      trackColor={{ false: chatVisual.borderStrong, true: "#9bbdf2" }}
                      thumbColor={supported && rule?.enabled ? chatVisual.brand : "#f8fafc"}
                      accessibilityLabel={`${NETWORK_LABELS[network]} : téléchargement automatique`}
                      testID={`auto-download-${network}`}
                    />
                    {supported && rule?.enabled ? (
                      <Pressable
                        onPress={() => setDialog({ kind: "download", network })}
                        accessibilityRole="button"
                        accessibilityLabel={`Modifier la limite pour ${NETWORK_LABELS[network]}`}
                        testID={`edit-download-${network}`}
                        style={styles.subtleIconButton}
                      >
                        <Ionicons name="options-outline" size={19} color={chatVisual.brand} />
                      </Pressable>
                    ) : null}
                  </View>
                );
              })}
              <SettingSwitch
                title="Activer le chargement automatique"
                subtitle={autoLoadEnabled ? "Les règles par réseau et les limites sont appliquées." : "Les médias s’ouvrent à votre demande."}
                value={autoLoadEnabled}
                onValueChange={onAutoLoadChange}
                testID="auto-load-media-master"
              />
              {!NETWORKS.some(network => networkAvailability[network] === true) ? (
                <UnavailableNote>Le type de connexion n’est pas détectable actuellement. Le téléchargement automatique est suspendu; vous pouvez ouvrir les médias manuellement.</UnavailableNote>
              ) : null}
            </SectionCard>

            <SectionCard title="Enregistrer dans la galerie" icon="images-outline">
              {(["private", "groups", "channels"] as const).map(scope => (
                <SettingSwitch
                  key={scope}
                  title={SCOPE_LABELS[scope]}
                  subtitle={preferences.saveToGallery[scope] ? "Activé" : "Désactivé"}
                  value={preferences.saveToGallery[scope]}
                  disabled={availability.saveToGallery === false}
                  onValueChange={value => updateGallery(scope, value)}
                  testID={`save-gallery-${scope}`}
                />
              ))}
              {availability.saveToGallery === false ? <UnavailableNote>Cette option n’est pas prise en charge sur cet appareil.</UnavailableNote> : null}
            </SectionCard>

            <SectionCard title="Lecture en streaming" icon="play-circle-outline">
              <SettingSwitch
                title="Lire les médias en streaming"
                subtitle={preferences.streamingMedia ? "Lecture dès que possible" : "Téléchargement avant lecture"}
                value={preferences.streamingMedia}
                disabled={availability.streamingMedia === false}
                onValueChange={value => patchPreferences({ streamingMedia: value })}
                testID="streaming-media-toggle"
              />
              {availability.streamingMedia === false ? (
                <UnavailableNote>La lecture en streaming n’est pas disponible sur cette plateforme.</UnavailableNote>
              ) : (
                <Text style={styles.helperText}>Les vidéos et fichiers audio compatibles peuvent être lus directement depuis leur lien protégé. Les flux directs ne sont pas inclus dans les mesures de transfert.</Text>
              )}
            </SectionCard>

            <SectionCard title="Appels" icon="call-outline">
              <Pressable
                style={styles.valueRow}
                onPress={() => availability.callDataSaver !== false && setDialog({ kind: "callSaver" })}
                disabled={availability.callDataSaver === false}
                accessibilityRole="button"
                accessibilityLabel="Choisir quand économiser les données pendant les appels"
                testID="call-data-saver"
              >
                <View style={styles.flexOne}>
                  <Text style={styles.rowTitle}>Économiser les données</Text>
                  <Text style={styles.rowCaption}>Réduire l’utilisation réseau pendant les appels</Text>
                </View>
                <Text style={styles.valueText}>
                  {CALL_SAVER_OPTIONS.find(option => option.value === preferences.callDataSaver)?.label ?? "Désactivé"}
                </Text>
                <Ionicons name="chevron-forward" size={17} color={chatVisual.muted} />
              </Pressable>
              {availability.callDataSaver === false ? <UnavailableNote>Les appels ne sont pas encore disponibles dans le Chat; ce réglage ne peut pas être appliqué.</UnavailableNote> : null}
            </SectionCard>

            <SectionCard title="Proxy" icon="git-network-outline">
              <NavigationRow
                icon="shield-checkmark-outline"
                iconColor={chatVisual.brand}
                title="Paramètres de proxy"
                subtitle={proxyInfo?.available === false || availability.proxy === false
                  ? "Non compatible avec la connexion SPILOVEURE"
                  : proxyInfo?.enabled ? "Proxy activé" : "État de la connexion non détectable"}
                onPress={() => navigateToPage("proxy")}
                testID="open-proxy-settings"
              />
            </SectionCard>

            <Pressable
              style={styles.dangerAction}
              onPress={() => setDialog({ kind: "clearDrafts" })}
              accessibilityRole="button"
              accessibilityLabel="Supprimer tous les brouillons"
              testID="clear-all-drafts"
            >
              <Ionicons name="trash-outline" size={19} color={chatVisual.danger} />
              <Text style={styles.dangerActionText}>Supprimer tous les brouillons</Text>
              <Ionicons name="chevron-forward" size={17} color={chatVisual.muted} />
            </Pressable>
          </>
        ) : null}

        {page === "cache" ? (
          <>
            <SectionCard title="Cache local" icon="hardware-chip-outline">
              <View style={styles.cacheSummary}>
                <DonutChart
                  rows={cacheRows.map(row => ({ key: row.kind, color: mediaColor(row.kind), value: row.bytes }))}
                  total={cacheTotal}
                  centerLabel={cacheStats ? formatBytes(cacheTotal) : "—"}
                  centerCaption="cache local"
                  size={160}
                  strokeWidth={20}
                  available={Boolean(cacheStats)}
                />
              </View>
              <View style={styles.usageSummary}>
                <Text style={styles.rowTitle}>Utilisation du stockage</Text>
                <Text style={styles.rowCaption}>
                  {cacheStats ? `${cacheCount.toLocaleString("fr-FR")} éléments conservés sur cet appareil.` : "Statistiques de cache indisponibles."}
                </Text>
              </View>
              {cacheRows.map(row => (
                <View style={styles.breakdownRow} key={row.kind}>
                  <View style={[styles.mediaIconBox, { backgroundColor: mediaTint(row.kind) }]}>
                    <MaterialCommunityIcons name={MEDIA_ICONS[row.kind]} size={17} color={mediaColor(row.kind)} />
                  </View>
                  <Text style={styles.breakdownLabel}>{MEDIA_LABELS[row.kind]}</Text>
                  <Text style={styles.breakdownCount}>{row.count.toLocaleString("fr-FR")}</Text>
                  <Text style={styles.breakdownValue}>{cacheStats ? formatBytes(row.bytes) : "—"}</Text>
                </View>
              ))}
              {availability.cacheManagement === false ? (
                <UnavailableNote>La gestion du cache local n’est pas disponible sur cette plateforme.</UnavailableNote>
              ) : (
                <Pressable
                  style={[styles.primaryAction, (!cacheStats || cacheTotal === 0 || busy) && styles.actionDisabled]}
                  disabled={!cacheStats || cacheTotal === 0 || busy}
                  onPress={() => setDialog({ kind: "clearCache" })}
                  accessibilityRole="button"
                  accessibilityLabel="Effacer le cache local"
                  testID="clear-media-cache"
                >
                  {busy ? <ActivityIndicator color={chatVisual.paper} /> : <Ionicons name="trash-outline" size={18} color={chatVisual.paper} />}
                  <Text style={styles.primaryActionText}>Effacer le cache</Text>
                  <Text style={styles.primaryActionValue}>{cacheStats ? formatBytes(cacheTotal) : "—"}</Text>
                </Pressable>
              )}
              <Text style={styles.helperText}>Effacer le cache retire uniquement les copies locales. Les médias de vos conversations ne sont pas supprimés.</Text>
            </SectionCard>

            <SectionCard title="Suppression automatique du cache" icon="time-outline">
              {CACHE_SCOPES.map(scope => (
                <Pressable
                  key={scope}
                  style={styles.valueRow}
                  onPress={() => setDialog({ kind: "retention", scope })}
                  accessibilityRole="button"
                  accessibilityLabel={`Durée de conservation pour ${SCOPE_LABELS[scope]}`}
                  testID={`retention-${scope}`}
                >
                  <View style={[styles.scopeGlyph, { backgroundColor: scopeTint(scope) }]}>
                    <Ionicons name={scopeIcon(scope)} size={17} color={scopeColor(scope)} />
                  </View>
                  <Text style={styles.rowTitleFlex}>{SCOPE_LABELS[scope]}</Text>
                  <Text style={styles.valueText}>{formatRetention(preferences.retentionDays[scope])}</Text>
                  <Ionicons name="chevron-forward" size={17} color={chatVisual.muted} />
                </Pressable>
              ))}
              <Text style={styles.helperText}>Les copies locales non consultées pendant cette durée seront retirées de cet appareil. Elles pourront être téléchargées à nouveau.</Text>
            </SectionCard>

            <SectionCard title="Taille maximale du cache" icon="resize-outline">
              <Pressable
                style={styles.valueRow}
                onPress={() => setDialog({ kind: "maxCache" })}
                accessibilityRole="button"
                accessibilityLabel="Modifier la taille maximale du cache"
                testID="max-cache-size"
              >
                <View style={styles.flexOne}>
                  <Text style={styles.rowTitle}>Limite de stockage local</Text>
                  <Text style={styles.rowCaption}>Les médias les plus anciens sont retirés lorsque la limite est atteinte.</Text>
                </View>
                <Text style={styles.valueText}>{preferences.maxCacheBytes == null ? "Illimité" : formatBytes(preferences.maxCacheBytes)}</Text>
                <Ionicons name="chevron-forward" size={17} color={chatVisual.muted} />
              </Pressable>
            </SectionCard>

            <SectionCard title="Afficher le cache par" icon="filter-outline">
              <SegmentedControl
                options={Object.entries(CACHE_FILTER_LABELS).map(([value, label]) => ({ value: value as CacheFilter, label }))}
                selected={cacheFilter}
                onSelect={setCacheFilter}
                testID="cache-filter"
              />
              {cacheFilter === "chats" ? (
                cacheStats ? <FilteredScopeRows scopes={CACHE_SCOPES} stats={cacheStats} /> : <UnavailableNote>Les données locales des discussions ne sont pas mesurées actuellement.</UnavailableNote>
              ) : cacheFilter === "files" ? (
                <FilteredCacheRows rows={cacheRows.filter(row => ["documents", "music", "other"].includes(row.kind))} available={!!cacheStats} />
              ) : (
                <FilteredCacheRows rows={cacheRows.filter(row => ["photos", "videos", "voice"].includes(row.kind))} available={!!cacheStats} />
              )}
            </SectionCard>
          </>
        ) : null}

        {page === "usage" ? (
          <>
            <SegmentedControl
              options={Object.entries(FILTER_LABELS).map(([value, label]) => ({ value: value as UsageFilter, label }))}
              selected={usageFilter}
              onSelect={setUsageFilter}
              testID="usage-network-filter"
            />
            <SectionCard title="Transferts mesurés" icon="swap-vertical-outline">
              <View style={styles.usageSummary}>
                <Text style={styles.eyebrow}>{usageFilter === "all" ? "TOTAL MESURÉ" : FILTER_LABELS[usageFilter].toLocaleUpperCase("fr-FR")}</Text>
                <DonutChart
                  rows={MEDIA_KINDS.map(kind => ({
                    key: kind,
                    color: mediaColor(kind),
                    value: filteredUsage.totals[kind].upload + filteredUsage.totals[kind].download,
                  }))}
                  total={usageTotal}
                  centerLabel={filteredUsage.hasMeasurement ? formatBytes(usageTotal) : "—"}
                  centerCaption="mesurés"
                  size={154}
                  strokeWidth={19}
                  available={filteredUsage.hasMeasurement}
                />
                <Text style={styles.rowCaption}>
                  {usageStats?.trackingStartedAt ? `Mesuré depuis le ${new Date(usageStats.trackingStartedAt).toLocaleString("fr-FR")}` : "Période de mesure indisponible"}
                </Text>
              </View>
              {filteredUsage.hasMeasurement && filteredUsage.breakdownAvailable ? MEDIA_KINDS.map(kind => {
                const amounts = filteredUsage.totals[kind];
                const sum = amounts.upload + amounts.download;
                const share = usageTotal > 0 ? Math.round((sum / usageTotal) * 100) : 0;
                return (
                  <View key={kind} style={styles.usageRow}>
                    <View style={[styles.mediaIconBox, { backgroundColor: mediaTint(kind) }]}>
                      <MaterialCommunityIcons name={MEDIA_ICONS[kind]} size={17} color={mediaColor(kind)} />
                    </View>
                    <View style={styles.flexOne}>
                      <View style={styles.usageLabelLine}>
                        <Text style={styles.rowTitle}>{MEDIA_LABELS[kind]}</Text>
                        <Text style={styles.shareLabel}>{share}%</Text>
                      </View>
                      <View style={styles.inlineTransfer}>
                        <Text style={styles.transferLabel}>Reçu {formatBytes(amounts.download)}</Text>
                        <Text style={styles.transferLabel}>Envoyé {formatBytes(amounts.upload)}</Text>
                      </View>
                    </View>
                    <Text style={styles.breakdownValue}>{formatBytes(sum)}</Text>
                  </View>
                );
              }) : filteredUsage.hasMeasurement ? (
                <UnavailableState
                  title="Détail par type indisponible"
                  body="La plateforme fournit un total pour ce réseau, sans ventilation mesurée par type de média."
                />
              ) : (
                <UnavailableState
                  title={usageStats ? "Aucune mesure pour ce réseau" : "Statistiques indisponibles"}
                  body={usageStats ? "Ce réseau n’est pas détectable ou aucune donnée mesurée n’est disponible pour la période." : "Les transferts apparaîtront ici lorsqu’une mesure fiable sera fournie par la plateforme."}
                />
              )}
              <Text style={styles.helperText}>Les transferts effectivement mesurés sont affichés; leur ventilation dépend de la détection du réseau. Les liens directs, médias éphémères et flux en streaming ne sont pas mesurés. Les transferts de réseau inconnu restent inclus dans « Tout ».</Text>
            </SectionCard>

            <SectionCard title="Réseaux disponibles" icon="cellular-outline">
              {NETWORKS.map(network => {
                const supported = availability.network?.[network] !== false;
                const connected = networkAvailability[network] === true;
                const amount = (usageStats?.byNetwork?.[network]?.uploadBytes ?? 0) + (usageStats?.byNetwork?.[network]?.downloadBytes ?? 0);
                return (
                  <View style={styles.availabilityRow} key={network}>
                    <View style={[styles.networkDot, connected ? styles.networkDotAvailable : styles.networkDotUnknown]} />
                    <Text style={styles.rowTitleFlex}>{NETWORK_LABELS[network]}</Text>
                    <Text style={usageStats && amount > 0 ? styles.valueText : styles.rowCaption}>
                      {usageStats && amount > 0
                        ? formatBytes(amount)
                        : supported ? "Aucune mesure" : "Non détectable"}
                    </Text>
                  </View>
                );
              })}
              <Text style={styles.helperText}>
                {NETWORKS.some(network => networkAvailability[network] === true)
                  ? "Le point bleu indique le réseau détecté actuellement; les montants conservent les mesures passées."
                  : "Le type de réseau actuel n’est pas détectable sur cet appareil."}
              </Text>
            </SectionCard>
            <Pressable
              onPress={() => void onRefresh()}
              style={styles.refreshAction}
              accessibilityRole="button"
              accessibilityLabel="Actualiser les statistiques d’utilisation"
              testID="refresh-data-usage"
              disabled={loading}
            >
              {loading ? <ActivityIndicator size="small" color={chatVisual.brand} /> : <Ionicons name="refresh-outline" size={18} color={chatVisual.brand} />}
              <Text style={styles.refreshText}>{loading ? "Actualisation…" : "Actualiser les statistiques"}</Text>
            </Pressable>
            <Pressable
              onPress={() => setDialog({ kind: "resetUsage" })}
              style={styles.secondaryAction}
              accessibilityRole="button"
              accessibilityLabel="Réinitialiser l’utilisation mesurée"
              testID="reset-data-usage"
            >
              <Text style={styles.secondaryActionText}>Réinitialiser les mesures</Text>
            </Pressable>
          </>
        ) : null}

        {page === "proxy" ? (
          <SectionCard title="Connexion par proxy" icon="git-network-outline">
            <View style={styles.proxyStatus}>
              <View style={[styles.proxyMark, proxyInfo?.enabled ? styles.proxyMarkOn : styles.proxyMarkOff]}>
                <Ionicons name={proxyInfo?.enabled ? "shield-checkmark-outline" : "shield-outline"} size={23} color={proxyInfo?.enabled ? chatVisual.success : chatVisual.muted} />
              </View>
              <View style={styles.flexOne}>
                <Text style={styles.rowTitle}>
                  {proxyInfo?.available === false || availability.proxy === false
                    ? "Proxy non compatible"
                    : proxyInfo?.enabled ? "Proxy activé" : "Aucun état confirmé"}
                </Text>
                <Text style={styles.rowCaption}>
                  {proxyInfo?.available === false || availability.proxy === false
                    ? PROXY_UNAVAILABLE_MESSAGE
                    : proxyInfo?.description ?? "L’application ne dispose pas d’informations de connexion proxy."}
                </Text>
              </View>
            </View>
            {proxyInfo?.available === false || availability.proxy === false ? (
              <UnavailableNote>{PROXY_UNAVAILABLE_MESSAGE}</UnavailableNote>
            ) : (
              <>
                <Text style={styles.helperText}>Les détails proxy sont gérés par les paramètres de connexion disponibles pour votre compte. Aucun serveur ni état de connexion n’est supposé.</Text>
                <Pressable
                  style={styles.secondaryAction}
                  onPress={onOpenProxySettings}
                  disabled={!onOpenProxySettings}
                  accessibilityRole="button"
                  accessibilityLabel="Ouvrir les paramètres proxy"
                  testID="configure-proxy"
                >
                  <Ionicons name="options-outline" size={18} color={onOpenProxySettings ? chatVisual.brand : chatVisual.muted} />
                  <Text style={[styles.secondaryActionText, !onOpenProxySettings && styles.disabledText]}>
                    {onOpenProxySettings ? "Ouvrir les paramètres proxy" : "Configuration non disponible"}
                  </Text>
                  {onOpenProxySettings ? <Ionicons name="chevron-forward" size={17} color={chatVisual.muted} /> : null}
                </Pressable>
              </>
            )}
          </SectionCard>
        ) : null}

        {page !== "overview" ? (
          <View style={styles.bottomTools}>
            <Pressable
              onPress={() => void onRefresh()}
              disabled={loading}
              style={styles.refreshAction}
              accessibilityRole="button"
              accessibilityLabel="Actualiser"
              testID="refresh-storage-data"
            >
              {loading ? <ActivityIndicator size="small" color={chatVisual.brand} /> : <Ionicons name="refresh-outline" size={18} color={chatVisual.brand} />}
              <Text style={styles.refreshText}>{loading ? "Actualisation…" : "Actualiser"}</Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollView>

      <ChoiceDialog
        visible={dialog !== null}
        title={dialogTitle(dialog)}
        description={dialogDescription(dialog)}
        onClose={() => !busy && setDialog(null)}
      >
        {actionError ? <UnavailableNote>{actionError}</UnavailableNote> : null}
        {dialog?.kind === "storageLocation" ? (
          <>
            <ChoiceRow
              label={availability.storageLocations?.nativeCache ? "Sur le téléphone" : "Stockage local de l’application"}
              selected={selectedStorageLocation === "phone"}
              onPress={() => setSelectedStorageLocation("phone")}
              testID="storage-location-phone"
            />
            <ChoiceRow
              label="Sur le stockage SD"
              selected={selectedStorageLocation === "sd"}
              disabled={!availability.storageLocations?.sd}
              onPress={() => setSelectedStorageLocation("sd")}
              testID="storage-location-sd"
            />
            {!availability.storageLocations?.nativeCache ? (
              <UnavailableNote>Le choix du téléphone ou de la carte SD nécessite l’application Android mise à jour. Les réglages du navigateur restent dans son stockage local.</UnavailableNote>
            ) : !availability.storageLocations?.sd ? (
              <UnavailableNote>Aucune carte SD accessible n’est détectée. Insérez une carte puis rouvrez ce réglage.</UnavailableNote>
            ) : null}
            <Text style={styles.helperText}>Le nouvel emplacement s’applique aux prochains médias enregistrés. Les éléments déjà en cache restent à leur emplacement actuel.</Text>
            <ConfirmActions
              busy={busy}
              confirmLabel="Enregistrer"
              disabled={selectedStorageLocation === "sd" && !availability.storageLocations?.sd}
              onCancel={() => setDialog(null)}
              onConfirm={() => void runAction(() => onPreferencesChange({ storageLocation: selectedStorageLocation }))}
              testID="save-storage-location"
            />
          </>
        ) : null}
        {dialog?.kind === "retention" ? RETENTION_OPTIONS.map(option => (
          <ChoiceRow
            key={option.value}
            label={option.label}
            selected={option.value == null
              ? preferences.retentionDays[dialog.scope] == null
              : preferences.retentionDays[dialog.scope] === option.value}
            onPress={() => { updateRetention(dialog.scope, option.value); setDialog(null); }}
            testID={`retention-choice-${dialog.scope}-${option.value}`}
          />
        )) : null}
        {dialog?.kind === "maxCache" ? CACHE_LIMITS.map(option => (
          <ChoiceRow
            key={option.label}
            label={option.label}
            selected={preferences.maxCacheBytes === option.value}
            onPress={() => { patchPreferences({ maxCacheBytes: option.value } as Partial<DataStoragePreferences>); setDialog(null); }}
            testID={`cache-limit-${option.label.replace(/\s/g, "-").toLowerCase()}`}
          />
        )) : null}
        {dialog?.kind === "callSaver" ? CALL_SAVER_OPTIONS.map(option => (
          <ChoiceRow
            key={option.value}
            label={option.label}
            selected={preferences.callDataSaver === option.value}
            onPress={() => { patchPreferences({ callDataSaver: option.value }); setDialog(null); }}
            testID={`call-saver-${option.value}`}
          />
        )) : null}
        {dialog?.kind === "download" ? (
          <View style={styles.limitControls}>
            <Text style={styles.rowCaption}>Limite maximale par type de média</Text>
            {DOWNLOAD_LIMITS.map(limit => (
              <View key={limit.key} style={styles.downloadLimitRow}>
                <Text style={styles.downloadLimitLabel}>{limit.label}</Text>
                <Pressable
                  onPress={() => changeAutoDownloadLimit(dialog.network, limit.key, -1)}
                  accessibilityRole="button"
                  accessibilityLabel={`Réduire la limite pour ${limit.label}`}
                  testID={`download-limit-decrease-${limit.key}`}
                  style={styles.stepButton}
                >
                  <Ionicons name="remove" size={20} color={chatVisual.brand} />
                </Pressable>
                <Text style={styles.downloadLimitValue}>{preferences.autoDownload[dialog.network][limit.key]} Mo</Text>
                <Pressable
                  onPress={() => changeAutoDownloadLimit(dialog.network, limit.key, 1)}
                  accessibilityRole="button"
                  accessibilityLabel={`Augmenter la limite pour ${limit.label}`}
                  testID={`download-limit-increase-${limit.key}`}
                  style={styles.stepButton}
                >
                  <Ionicons name="add" size={20} color={chatVisual.brand} />
                </Pressable>
              </View>
            ))}
            <Pressable style={styles.dialogDone} onPress={() => setDialog(null)} accessibilityRole="button" testID="download-limit-done">
              <Text style={styles.dialogDoneText}>Terminé</Text>
            </Pressable>
          </View>
        ) : null}
        {dialog?.kind === "clearCache" ? (
          <ConfirmActions
            busy={busy}
            confirmLabel="Effacer le cache"
            destructive
            onCancel={() => setDialog(null)}
            onConfirm={() => void runAction(onClearCache)}
            testID="confirm-clear-cache"
          />
        ) : null}
        {dialog?.kind === "clearDrafts" ? (
          <ConfirmActions
            busy={busy}
            confirmLabel="Supprimer les brouillons"
            destructive
            onCancel={() => setDialog(null)}
            onConfirm={() => void runAction(onClearDrafts)}
            testID="confirm-clear-drafts"
          />
        ) : null}
        {dialog?.kind === "resetUsage" ? (
          <ConfirmActions
            busy={busy}
            confirmLabel="Réinitialiser"
            destructive
            onCancel={() => setDialog(null)}
            onConfirm={() => void runAction(onResetUsage)}
            testID="confirm-reset-usage"
          />
        ) : null}
      </ChoiceDialog>
    </View>
  );
}

function SectionCard({ title, icon, children }: { title: string; icon: keyof typeof Ionicons.glyphMap; children: React.ReactNode }) {
  return (
    <View style={styles.sectionCard}>
      <View style={styles.sectionHeading}>
        <Ionicons name={icon} size={17} color={chatVisual.brand} />
        <Text style={styles.sectionTitle}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

function NavigationRow({
  icon,
  iconColor,
  title,
  subtitle,
  onPress,
  testID,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  iconColor: string;
  title: string;
  subtitle: string;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable
      style={styles.navigationRow}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${subtitle}`}
      testID={testID}
    >
      <View style={[styles.rowIcon, { backgroundColor: iconColor === chatVisual.gold ? "#fbf4e8" : iconColor === chatVisual.success ? "#e8f5ef" : chatVisual.surfaceBlue }]}>
        <Ionicons name={icon} size={18} color={iconColor} />
      </View>
      <View style={styles.flexOne}>
        <Text style={styles.rowTitle}>{title}</Text>
        <Text style={styles.rowCaption}>{subtitle}</Text>
      </View>
      <Ionicons name="chevron-forward" size={17} color={chatVisual.muted} />
    </Pressable>
  );
}

function InfoRow({ icon, iconColor, title, value, detail }: { icon: keyof typeof Ionicons.glyphMap; iconColor: string; title: string; value: string; detail: string }) {
  return (
    <View style={styles.navigationRow}>
      <View style={[styles.rowIcon, { backgroundColor: "#fbf4e8" }]}>
        <Ionicons name={icon} size={18} color={iconColor} />
      </View>
      <View style={styles.flexOne}>
        <Text style={styles.rowTitle}>{title}</Text>
        <Text style={styles.rowCaption}>{detail}</Text>
      </View>
      <Text style={styles.valueText}>{value}</Text>
    </View>
  );
}

function SettingSwitch({
  title,
  subtitle,
  value,
  disabled,
  onValueChange,
  testID,
}: {
  title: string;
  subtitle: string;
  value: boolean;
  disabled?: boolean;
  onValueChange: (value: boolean) => void;
  testID: string;
}) {
  return (
    <View style={styles.settingRow}>
      <View style={styles.flexOne}>
        <Text style={styles.rowTitle}>{title}</Text>
        <Text style={styles.rowCaption}>{disabled ? "Non pris en charge sur cette plateforme" : subtitle}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        trackColor={{ false: chatVisual.borderStrong, true: "#9bbdf2" }}
        thumbColor={value ? chatVisual.brand : "#f8fafc"}
        accessibilityLabel={`${title} : ${value ? "activé" : "désactivé"}`}
        testID={testID}
      />
    </View>
  );
}

function SegmentedControl<T extends string>({
  options,
  selected,
  onSelect,
  testID,
}: {
  options: { value: T; label: string }[];
  selected: T;
  onSelect: (value: T) => void;
  testID: string;
}) {
  const contents = options.map(option => (
    <Pressable
      key={option.value}
      onPress={() => onSelect(option.value)}
      style={[styles.segment, selected === option.value && styles.segmentSelected]}
      accessibilityRole="button"
      accessibilityState={{ selected: selected === option.value }}
      testID={`${testID}-${option.value}`}
    >
      <Text style={[styles.segmentText, selected === option.value && styles.segmentTextSelected]}>{option.label}</Text>
    </Pressable>
  ));
  return (
    <View style={styles.segmentWrap} testID={testID}>
      {contents}
    </View>
  );
}

function FilteredCacheRows({ rows, available }: { rows: { kind: MediaKind; bytes: number; count: number }[]; available: boolean }) {
  return (
    <View style={styles.filteredRows}>
      {rows.map(row => (
        <View key={row.kind} style={styles.filteredRow}>
          <Text style={styles.rowTitleFlex}>{MEDIA_LABELS[row.kind]}</Text>
          <Text style={styles.rowCaption}>{available ? `${row.count.toLocaleString("fr-FR")} éléments` : "Non mesuré"}</Text>
          <Text style={styles.valueText}>{available ? formatBytes(row.bytes) : "—"}</Text>
        </View>
      ))}
    </View>
  );
}

function FilteredScopeRows({ scopes, stats }: { scopes: CacheScope[]; stats: MediaCacheStats }) {
  return (
    <View style={styles.filteredRows}>
      {scopes.map(scope => {
        const entry = stats.byScope[scope];
        return (
          <View key={scope} style={styles.filteredRow}>
            <Text style={styles.rowTitleFlex}>{SCOPE_LABELS[scope]}</Text>
            <Text style={styles.rowCaption}>{entry.count.toLocaleString("fr-FR")} éléments</Text>
            <Text style={styles.valueText}>{formatBytes(entry.bytes)}</Text>
          </View>
        );
      })}
    </View>
  );
}

function DonutChart({
  rows,
  total,
  centerLabel,
  centerCaption,
  size,
  strokeWidth,
  available,
}: {
  rows: { key: string; color: string; value: number }[];
  total: number;
  centerLabel: string;
  centerCaption?: string;
  size: number;
  strokeWidth: number;
  available: boolean;
}) {
  const center = size / 2;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  const segments = rows.filter(row => row.value > 0 && Number.isFinite(row.value)).map(row => {
    const length = total > 0 ? circumference * row.value / total : 0;
    const segment = { ...row, length, offset };
    offset += length;
    return segment;
  });

  return (
    <View style={[styles.donutWrap, { width: size, height: size }]}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <Circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke={chatVisual.surfaceBlue}
          strokeWidth={strokeWidth}
        />
        {available ? segments.map(segment => (
          <Circle
            key={segment.key}
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            stroke={segment.color}
            strokeWidth={strokeWidth}
            strokeDasharray={`${Math.max(0, segment.length - 2)} ${circumference}`}
            strokeDashoffset={-segment.offset}
            transform={`rotate(-90 ${center} ${center})`}
          />
        )) : null}
      </Svg>
      <View style={styles.donutCenter} pointerEvents="none">
        <Text numberOfLines={1} adjustsFontSizeToFit style={styles.donutMain}>{centerLabel}</Text>
        {centerCaption ? <Text style={styles.donutCaption}>{centerCaption}</Text> : null}
      </View>
    </View>
  );
}

function UnavailableNote({ children }: { children: React.ReactNode }) {
  return (
    <View style={styles.unavailableNote}>
      <Ionicons name="information-circle-outline" size={18} color={chatVisual.muted} />
      <Text style={styles.unavailableNoteText}>{children}</Text>
    </View>
  );
}

function UnavailableState({ title, body }: { title: string; body: string }) {
  return (
    <View style={styles.unavailableState}>
      <View style={styles.unavailableIcon}><Ionicons name="analytics-outline" size={22} color={chatVisual.muted} /></View>
      <Text style={styles.unavailableTitle}>{title}</Text>
      <Text style={styles.unavailableNoteText}>{body}</Text>
    </View>
  );
}

function ChoiceDialog({
  visible,
  title,
  description,
  onClose,
  children,
}: {
  visible: boolean;
  title: string;
  description: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.modalBackdrop} onPress={onClose} accessibilityLabel="Fermer la fenêtre">
        <Pressable style={styles.dialogCard} onPress={event => event.stopPropagation()}>
          <View style={styles.dialogGrip} />
          <Text style={styles.dialogTitle}>{title}</Text>
          <Text style={styles.dialogDescription}>{description}</Text>
          {children}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function ChoiceRow({ label, selected, onPress, testID, disabled = false }: { label: string; selected: boolean; onPress: () => void; testID: string; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={[styles.choiceRow, disabled && styles.actionDisabled]}
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      testID={testID}
    >
      <Text style={[styles.choiceText, selected && styles.choiceSelected]}>{label}</Text>
      {selected ? <Ionicons name="checkmark-circle" size={20} color={chatVisual.brand} /> : <View style={styles.choiceUnselected} />}
    </Pressable>
  );
}

function ConfirmActions({
  busy,
  confirmLabel,
  destructive,
  disabled = false,
  onCancel,
  onConfirm,
  testID,
}: {
  busy: boolean;
  confirmLabel: string;
  destructive?: boolean;
  disabled?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  testID: string;
}) {
  return (
    <View style={styles.confirmActions}>
      <Pressable onPress={onCancel} disabled={busy} style={styles.cancelButton} accessibilityRole="button" testID={`${testID}-cancel`}>
        <Text style={styles.cancelText}>Annuler</Text>
      </Pressable>
      <Pressable
        onPress={onConfirm}
        disabled={busy || disabled}
        style={[styles.confirmButton, destructive && styles.confirmDestructive, (busy || disabled) && styles.actionDisabled]}
        accessibilityRole="button"
        testID={testID}
      >
        {busy ? <ActivityIndicator size="small" color={chatVisual.paper} /> : <Text style={styles.confirmText}>{confirmLabel}</Text>}
      </Pressable>
    </View>
  );
}

function dialogTitle(dialog: DialogState): string {
  if (!dialog) return "";
  if (dialog.kind === "storageLocation") return "Emplacement de stockage";
  if (dialog.kind === "retention") return `Conservation · ${SCOPE_LABELS[dialog.scope]}`;
  if (dialog.kind === "maxCache") return "Taille maximale du cache";
  if (dialog.kind === "callSaver") return "Économiser les données";
  if (dialog.kind === "download") return `Téléchargement · ${NETWORK_LABELS[dialog.network]}`;
  if (dialog.kind === "clearCache") return "Effacer le cache local ?";
  if (dialog.kind === "clearDrafts") return "Supprimer les brouillons ?";
  return "Réinitialiser les mesures ?";
}

function dialogDescription(dialog: DialogState): string {
  if (!dialog) return "";
  if (dialog.kind === "storageLocation") return "Choisissez où conserver les prochains médias du Chat.";
  if (dialog.kind === "retention") return "Choisissez combien de temps conserver les copies locales non consultées.";
  if (dialog.kind === "maxCache") return "Les médias les plus anciens pourront être retirés pour rester sous cette limite.";
  if (dialog.kind === "callSaver") return "Sélectionnez les réseaux sur lesquels réduire la consommation des appels.";
  if (dialog.kind === "download") return "Définissez la taille maximale d’un média téléchargé automatiquement.";
  if (dialog.kind === "clearCache") return "Cela ne supprime pas les messages ni les médias de vos conversations.";
  if (dialog.kind === "clearDrafts") return "Tous les brouillons enregistrés dans vos conversations seront supprimés.";
  return "Les mesures d’utilisation enregistrées seront réinitialisées.";
}

function mediaColor(kind: MediaKind): string {
  const palette: Record<MediaKind, string> = {
    documents: chatVisual.success,
    voice: "#8b67cf",
    photos: chatVisual.brand,
    videos: "#1874c9",
    music: chatVisual.gold,
    other: chatVisual.muted,
  };
  return palette[kind];
}

function mediaTint(kind: MediaKind): string {
  const palette: Record<MediaKind, string> = {
    documents: "#e7f5ef",
    voice: "#f2edfb",
    photos: "#edf4ff",
    videos: "#e8f2fb",
    music: "#fbf4e8",
    other: chatVisual.surfaceSoft,
  };
  return palette[kind];
}

function scopeIcon(scope: CacheScope): keyof typeof Ionicons.glyphMap {
  if (scope === "private") return "person-outline";
  if (scope === "groups") return "people-outline";
  if (scope === "channels") return "megaphone-outline";
  if (scope === "stories") return "play-circle-outline";
  return "ellipsis-horizontal";
}

function scopeColor(scope: CacheScope): string {
  if (scope === "private") return chatVisual.brand;
  if (scope === "groups") return chatVisual.success;
  if (scope === "channels") return chatVisual.gold;
  return chatVisual.danger;
}

function scopeTint(scope: CacheScope): string {
  if (scope === "private") return chatVisual.surfaceBlue;
  if (scope === "groups") return "#e7f5ef";
  if (scope === "channels") return "#fbf4e8";
  return "#f9ebed";
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, backgroundColor: chatVisual.canvas },
  scroll: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 172, gap: 13 },
  subHeader: {
    minHeight: 56, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 11,
    backgroundColor: chatVisual.paper, borderBottomWidth: 1, borderBottomColor: chatVisual.border,
  },
  backButton: { width: 37, height: 38, justifyContent: "center", alignItems: "flex-start" },
  subTitle: { flex: 1, color: chatVisual.ink, fontSize: 19, fontWeight: "800", letterSpacing: -0.3 },
  headerSpacer: { width: 23 },
  sectionCard: {
    backgroundColor: chatVisual.paper, borderRadius: chatVisual.radiusLg, borderWidth: 1, borderColor: chatVisual.border,
    paddingHorizontal: 16, paddingTop: 15, paddingBottom: 12, shadowColor: "#29446a",
    shadowOpacity: 0.035, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 1,
  },
  sectionHeading: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 7 },
  sectionTitle: { flex: 1, color: chatVisual.brandDeep, fontSize: 14, fontWeight: "800", letterSpacing: 0.05 },
  navigationRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 69, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: chatVisual.border },
  rowIcon: { width: 34, height: 34, borderRadius: 11, justifyContent: "center", alignItems: "center" },
  flexOne: { flex: 1, minWidth: 0 },
  rowTitle: { color: chatVisual.ink, fontSize: 15, fontWeight: "600", letterSpacing: -0.12 },
  rowTitleFlex: { flex: 1, color: chatVisual.ink, fontSize: 15, fontWeight: "600" },
  rowCaption: { color: chatVisual.muted, fontSize: 12.5, lineHeight: 18, marginTop: 3 },
  valueText: { color: chatVisual.brand, fontSize: 14, fontWeight: "700", textAlign: "right", maxWidth: 132 },
  settingRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 67, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: chatVisual.border },
  unavailableCaption: { color: chatVisual.muted, fontSize: 12, lineHeight: 17, marginTop: 4, maxWidth: 235 },
  subtleIconButton: { width: 34, height: 36, alignItems: "center", justifyContent: "center" },
  helperText: { color: chatVisual.muted, fontSize: 12.5, lineHeight: 18, marginTop: 10, marginBottom: 2 },
  valueRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 59, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: chatVisual.border },
  dangerAction: { minHeight: 58, borderRadius: chatVisual.radiusMd, paddingHorizontal: 16, backgroundColor: chatVisual.paper, borderWidth: 1, borderColor: "#f1dfe1", flexDirection: "row", alignItems: "center", gap: 11 },
  dangerActionText: { flex: 1, color: chatVisual.danger, fontWeight: "700", fontSize: 14 },
  cacheSummary: { flexDirection: "row", alignItems: "center", justifyContent: "center", paddingVertical: 10 },
  cacheNumberWrap: { flex: 1 },
  eyebrow: { color: chatVisual.muted, fontSize: 10, fontWeight: "800", letterSpacing: 1 },
  heroNumber: { color: chatVisual.ink, fontSize: 32, lineHeight: 39, fontWeight: "800", letterSpacing: -1 },
  cacheRing: { width: 80, height: 80, justifyContent: "center", alignItems: "center", marginRight: 1 },
  cacheRingLabel: { color: chatVisual.muted, fontSize: 9, fontWeight: "700", marginTop: 1 },
  donutWrap: { alignItems: "center", justifyContent: "center", position: "relative" },
  donutCenter: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center", paddingHorizontal: 12 },
  donutMain: { color: chatVisual.ink, fontSize: 19, lineHeight: 23, fontWeight: "800", letterSpacing: -0.5, textAlign: "center" },
  donutCaption: { color: chatVisual.muted, fontSize: 10, marginTop: 1, textAlign: "center" },
  meterTrack: { height: 5, backgroundColor: chatVisual.surfaceBlue, borderRadius: 4, marginBottom: 9, overflow: "hidden" },
  meterFill: { height: "100%", backgroundColor: chatVisual.brand, borderRadius: 4 },
  breakdownRow: { minHeight: 50, flexDirection: "row", alignItems: "center", gap: 10, borderBottomWidth: 1, borderBottomColor: chatVisual.border },
  mediaIconBox: { width: 30, height: 30, borderRadius: 10, justifyContent: "center", alignItems: "center" },
  breakdownLabel: { flex: 1, color: chatVisual.ink, fontSize: 14, fontWeight: "600" },
  breakdownCount: { color: chatVisual.muted, fontSize: 11, minWidth: 32, textAlign: "right" },
  breakdownValue: { color: chatVisual.brand, fontSize: 14, fontWeight: "700", minWidth: 67, textAlign: "right" },
  primaryAction: { minHeight: 50, marginTop: 13, borderRadius: 16, backgroundColor: chatVisual.brand, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 9, paddingHorizontal: 15 },
  primaryActionText: { color: chatVisual.paper, fontSize: 14, fontWeight: "800", flex: 1 },
  primaryActionValue: { color: "#e4efff", fontSize: 13, fontWeight: "700" },
  actionDisabled: { opacity: 0.45 },
  scopeGlyph: { width: 31, height: 31, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  segmentWrap: { flexDirection: "row", padding: 4, borderRadius: 13, backgroundColor: "#e8edf4", gap: 3, marginVertical: 2 },
  segment: { flex: 1, minHeight: 39, paddingHorizontal: 7, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  segmentSelected: { backgroundColor: chatVisual.paper, shadowColor: "#29446a", shadowOpacity: 0.08, shadowRadius: 5, shadowOffset: { width: 0, height: 2 }, elevation: 1 },
  segmentText: { color: chatVisual.muted, fontSize: 12, fontWeight: "700" },
  segmentTextSelected: { color: chatVisual.brandDeep },
  filteredRows: { marginTop: 8 },
  filteredRow: { minHeight: 51, borderTopWidth: 1, borderColor: chatVisual.border, flexDirection: "row", alignItems: "center", gap: 10 },
  usageSummary: { paddingVertical: 14, paddingBottom: 16, alignItems: "center", borderBottomWidth: 1, borderBottomColor: chatVisual.border, marginBottom: 2, gap: 7 },
  usageRow: { minHeight: 68, borderBottomWidth: 1, borderBottomColor: chatVisual.border, flexDirection: "row", alignItems: "center", gap: 10 },
  usageLabelLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  shareLabel: { color: chatVisual.muted, fontSize: 11, fontWeight: "700" },
  inlineTransfer: { flexDirection: "row", gap: 9, flexWrap: "wrap", marginTop: 3 },
  transferLabel: { color: chatVisual.muted, fontSize: 10.5 },
  availabilityRow: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 10, borderBottomWidth: 1, borderBottomColor: chatVisual.border },
  networkDot: { width: 9, height: 9, borderRadius: 5 },
  networkDotAvailable: { backgroundColor: chatVisual.success },
  networkDotUnknown: { backgroundColor: chatVisual.borderStrong },
  refreshAction: { minHeight: 48, paddingHorizontal: 14, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  refreshText: { color: chatVisual.brand, fontSize: 14, fontWeight: "700" },
  secondaryAction: { minHeight: 48, borderRadius: 14, borderWidth: 1, borderColor: chatVisual.border, backgroundColor: chatVisual.paper, paddingHorizontal: 14, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 9, marginTop: 10 },
  secondaryActionText: { color: chatVisual.brand, fontWeight: "700", fontSize: 13, flex: 1 },
  disabledText: { color: chatVisual.muted },
  proxyStatus: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 11 },
  proxyMark: { width: 46, height: 46, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  proxyMarkOn: { backgroundColor: "#e7f5ef" },
  proxyMarkOff: { backgroundColor: chatVisual.surfaceSoft },
  unavailableNote: { flexDirection: "row", gap: 8, alignItems: "flex-start", backgroundColor: chatVisual.surfaceSoft, borderRadius: 12, padding: 11, marginTop: 10 },
  unavailableNoteText: { flex: 1, color: chatVisual.muted, fontSize: 12.5, lineHeight: 18 },
  unavailableState: { alignItems: "center", paddingHorizontal: 12, paddingVertical: 28 },
  unavailableIcon: { width: 46, height: 46, borderRadius: 16, backgroundColor: chatVisual.surfaceSoft, alignItems: "center", justifyContent: "center", marginBottom: 10 },
  unavailableTitle: { color: chatVisual.ink, fontSize: 14, fontWeight: "700", marginBottom: 5 },
  bottomTools: { alignItems: "center", paddingBottom: 5 },
  errorCard: { flexDirection: "row", alignItems: "center", gap: 10, padding: 13, backgroundColor: "#fff7f7", borderColor: "#f0d9db", borderWidth: 1, borderRadius: 14 },
  errorTitle: { color: chatVisual.danger, fontWeight: "700", fontSize: 13 },
  bodyText: { color: chatVisual.muted, fontSize: 12, lineHeight: 17, marginTop: 2 },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(18, 33, 54, 0.30)", justifyContent: "flex-end", paddingHorizontal: 10, paddingBottom: 12 },
  dialogCard: { borderRadius: 24, backgroundColor: chatVisual.paper, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 18, borderWidth: 1, borderColor: chatVisual.border },
  dialogGrip: { width: 37, height: 4, borderRadius: 2, backgroundColor: chatVisual.borderStrong, alignSelf: "center", marginBottom: 16 },
  dialogTitle: { color: chatVisual.ink, fontSize: 18, fontWeight: "800", letterSpacing: -0.2 },
  dialogDescription: { color: chatVisual.muted, fontSize: 13, lineHeight: 19, marginTop: 5, marginBottom: 9 },
  choiceRow: { minHeight: 49, flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderTopWidth: 1, borderTopColor: chatVisual.border },
  choiceText: { color: chatVisual.ink, fontSize: 14, fontWeight: "600" },
  choiceSelected: { color: chatVisual.brand, fontWeight: "800" },
  choiceUnselected: { width: 19, height: 19, borderRadius: 10, borderWidth: 1.5, borderColor: chatVisual.borderStrong },
  confirmActions: { flexDirection: "row", gap: 9, marginTop: 8 },
  cancelButton: { flex: 1, minHeight: 45, alignItems: "center", justifyContent: "center", borderRadius: 13, backgroundColor: chatVisual.surfaceSoft },
  cancelText: { color: chatVisual.ink, fontWeight: "700", fontSize: 14 },
  confirmButton: { flex: 1.25, minHeight: 45, alignItems: "center", justifyContent: "center", borderRadius: 13, backgroundColor: chatVisual.brand, paddingHorizontal: 10 },
  confirmDestructive: { backgroundColor: chatVisual.danger },
  confirmText: { color: chatVisual.paper, fontWeight: "800", fontSize: 13 },
  limitControls: { alignItems: "center", paddingTop: 8 },
  limitValue: { color: chatVisual.brand, fontSize: 28, fontWeight: "800", marginBottom: 2 },
  downloadLimitRow: { minHeight: 47, width: "100%", flexDirection: "row", alignItems: "center", gap: 7, borderTopWidth: 1, borderTopColor: chatVisual.border },
  downloadLimitLabel: { flex: 1, color: chatVisual.ink, fontSize: 13, fontWeight: "600" },
  downloadLimitValue: { minWidth: 52, textAlign: "center", color: chatVisual.brand, fontSize: 13, fontWeight: "800" },
  stepButton: { width: 42, height: 42, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: chatVisual.surfaceBlue },
  stepTrack: { flex: 1, height: 5, backgroundColor: chatVisual.surfaceBlue, borderRadius: 4, overflow: "hidden" },
  stepFill: { width: "60%", height: "100%", borderRadius: 4, backgroundColor: chatVisual.brand },
  dialogDone: { marginTop: 13, minHeight: 44, borderRadius: 13, backgroundColor: chatVisual.brand, justifyContent: "center", alignItems: "center", width: "100%" },
  dialogDoneText: { color: chatVisual.paper, fontSize: 14, fontWeight: "800" },
});
