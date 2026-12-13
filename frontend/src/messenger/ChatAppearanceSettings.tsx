import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { api } from "@/src/api";
import { chatVisual } from "./chatVisualTokens";
import ChatWallpaper from "./ChatWallpaper";
import {
  CHAT_COLOR_OPTIONS,
  CHAT_THEME_OPTIONS,
  CHAT_WALLPAPER_OPTIONS,
  DEFAULT_CHAT_APPEARANCE,
  DISPLAY_NAME_COLOR_OPTIONS,
  confirmedAppearanceKeys,
  getDisplayNameColor,
  getMessageBubbleColor,
  mergeChatAppearance,
  normalizeChatAppearance,
  readChatAppearanceCache,
  writeChatAppearanceCache,
  type ChatAppearancePatch,
  type ChatAppearanceKey,
  type ChatAppearanceSettings as ChatSettings,
  type ChatColor,
  type ChatWallpaperId,
  type DisplayNameColor,
} from "./chatAppearance";

type ModalView = "menu" | "wallpapers" | "themes" | "name-color" | null;
type Props = {
  userId: string;
  displayName: string;
  onBack: () => void;
  onAppearanceChange?: (value: "light" | "dark") => void;
  onDisplayNameColorChange?: (value: DisplayNameColor) => void;
};

const blue = chatVisual.brand;
const ink = chatVisual.ink;
const muted = chatVisual.muted;
const FONT_SCALE_MAX = 22 / 16;
const sliderLevelForScale = (scale: number) => Math.max(1, Math.min(22, Math.round(1 + (scale - 1) / (FONT_SCALE_MAX - 1) * 21)));
const fontScaleForSliderLevel = (level: number) => 1 + (Math.max(1, Math.min(22, level)) - 1) / 21 * (FONT_SCALE_MAX - 1);
const sliderLevelForRadius = (radius: number) => Math.max(1, Math.min(22, Math.round(1 + (radius - 10) / 12 * 21)));
const radiusForSliderLevel = (level: number) => 10 + (Math.max(1, Math.min(22, level)) - 1) / 21 * 12;

function SettingsSlider({
  value,
  min,
  max,
  step,
  disabled,
  testID,
  accessibilityLabel,
  onValueChange,
  onSlidingComplete,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  disabled?: boolean;
  testID: string;
  accessibilityLabel: string;
  onValueChange: (value: number) => void;
  onSlidingComplete: (value: number) => void;
}) {
  const [width, setWidth] = useState(1);
  const currentValue = useRef(value);
  const callbackRef = useRef(onValueChange);
  const completeRef = useRef(onSlidingComplete);
  currentValue.current = value;
  callbackRef.current = onValueChange;
  completeRef.current = onSlidingComplete;
  const updateAt = useCallback((x: number) => {
    const ratio = Math.max(0, Math.min(1, x / Math.max(1, width)));
    const stepped = min + Math.round((ratio * (max - min)) / step) * step;
    const next = Math.max(min, Math.min(max, Number(stepped.toFixed(2))));
    currentValue.current = next;
    callbackRef.current(next);
  }, [max, min, step, width]);
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => !disabled,
    onMoveShouldSetPanResponder: (_, gesture) => !disabled && Math.abs(gesture.dx) > 2,
    onPanResponderGrant: event => updateAt(event.nativeEvent.locationX),
    onPanResponderMove: event => updateAt(event.nativeEvent.locationX),
    onPanResponderRelease: () => completeRef.current(currentValue.current),
    onPanResponderTerminate: () => completeRef.current(currentValue.current),
    onPanResponderTerminationRequest: () => false,
  }), [disabled, updateAt]);
  const percent = Math.max(0, Math.min(1, (value - min) / (max - min))) * 100;

  return (
    <View
      {...responder.panHandlers}
      onLayout={event => setWidth(event.nativeEvent.layout.width)}
      accessibilityRole="adjustable"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min, max, now: value }}
      testID={testID}
      style={[styles.sliderTouchArea, disabled && styles.disabled]}
    >
      <View style={styles.sliderTrack}>
        <View style={styles.sliderTrackBase} />
        <View style={[styles.sliderTrackFill, { width: `${percent}%` }]} />
        <View style={[styles.sliderThumb, { left: `${percent}%` }]} />
      </View>
    </View>
  );
}

function ThemeSwatch({
  color,
  wallpaper,
  id,
  label,
  selected,
  compact = false,
  onPress,
  disabled,
}: {
  color: ChatColor;
  wallpaper: ChatWallpaperId;
    id?: string;
    label?: string;
  selected: boolean;
  compact?: boolean;
  onPress: () => void;
  disabled?: boolean;
}) {
  const colorOption = CHAT_COLOR_OPTIONS.find(option => option.id === color) || CHAT_COLOR_OPTIONS[0];
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      accessibilityLabel={`Thème ${label || colorOption.label}`}
      testID={`chat-theme-${id || color}`}
      style={({ pressed }) => [
        styles.themeTile,
        compact && styles.themeTileCompact,
        selected && styles.themeTileSelected,
        pressed && !disabled && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
        <View style={[styles.themeArtwork, compact && styles.themeTileCompactArtwork]}>
        <ChatWallpaper wallpaper={wallpaper} />
        <View style={[styles.previewMessage, styles.previewMessageTop]} />
        <View style={[styles.previewMessage, styles.previewMessageBottom, { backgroundColor: colorOption.bubble }]} />
        <View style={[styles.themeColorDot, { backgroundColor: colorOption.hex }]} />
      </View>
      <Text numberOfLines={1} style={styles.themeLabel}>{label || colorOption.label}</Text>
      {selected ? <View style={styles.themeSelectedBadge}><Ionicons name="checkmark" size={12} color="#fff" /></View> : null}
    </Pressable>
  );
}

export default function ChatAppearanceSettings({
  userId,
  displayName,
  onBack,
  onAppearanceChange,
  onDisplayNameColorChange,
}: Props) {
  const [settings, setSettings] = useState<ChatSettings>(DEFAULT_CHAT_APPEARANCE);
  const settingsRef = useRef(settings);
  const persistedSettingsRef = useRef(settings);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [error, setError] = useState("");
  const [activeModal, setActiveModal] = useState<ModalView>(null);
  const [resetNotice, setResetNotice] = useState("");

  useEffect(() => {
    let active = true;
    const load = async () => {
      const localCache = await readChatAppearanceCache(userId);
      let serverValue: Partial<ChatSettings> | undefined;
      try {
        serverValue = await api.get<Partial<ChatSettings>>("/messenger/settings");
      } catch (e: any) {
        if (active) setError(e?.detail || e?.message || "Synchronisation serveur indisponible; vos réglages locaux restent accessibles.");
      }
      if (!active) return;
      const next = mergeChatAppearance(serverValue, localCache);
      settingsRef.current = next;
      persistedSettingsRef.current = next;
      setSettings(next);
      onAppearanceChange?.(next.appearance);
      onDisplayNameColorChange?.(next.display_name_color);
      if (localCache?.pendingKeys.length) {
        setResetNotice("Réglages conservés sur cet appareil; synchronisation serveur en attente.");
      }
      if (localCache?.pendingKeys.length && serverValue) {
        try {
          const pendingPatch = Object.fromEntries(
            localCache.pendingKeys.map(key => [key, localCache.settings[key]]),
          ) as ChatAppearancePatch;
          const response = await api.patch<Partial<ChatSettings>>("/messenger/settings", pendingPatch);
          const confirmed = confirmedAppearanceKeys(pendingPatch, response);
          if (confirmed.length) {
            const remaining = localCache.pendingKeys.filter(key => !confirmed.includes(key));
            const synced = mergeChatAppearance(response, {
              settings: next,
              pendingKeys: remaining,
            });
            await writeChatAppearanceCache(userId, synced, remaining);
            settingsRef.current = synced;
            persistedSettingsRef.current = synced;
            setSettings(synced);
            onAppearanceChange?.(synced.appearance);
            onDisplayNameColorChange?.(synced.display_name_color);
            setResetNotice(remaining.length
              ? "Réglages conservés sur cet appareil; synchronisation serveur en attente."
              : "Réglages synchronisés.");
          }
        } catch {
          // Keep the local copy and retry synchronization the next time this screen opens.
        }
      }
    };
    void load().finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [userId, onAppearanceChange, onDisplayNameColorChange]);

  const savePatch = useCallback(async (patch: ChatAppearancePatch) => {
    if (savingRef.current || !Object.keys(patch).length) return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    setResetNotice("");
    const previous = persistedSettingsRef.current;
    const optimistic = normalizeChatAppearance({ ...previous, ...patch });
    const cached = await readChatAppearanceCache(userId);
    const pending = [...new Set<ChatAppearanceKey>([...(cached?.pendingKeys || []), ...(Object.keys(patch) as ChatAppearanceKey[])])];
    const locallySaved = await writeChatAppearanceCache(userId, optimistic, pending);
    settingsRef.current = optimistic;
    persistedSettingsRef.current = optimistic;
    setSettings(optimistic);
    if (patch.appearance !== undefined) onAppearanceChange?.(optimistic.appearance);
    if (patch.display_name_color !== undefined) onDisplayNameColorChange?.(optimistic.display_name_color);
    try {
      const syncPatch = Object.fromEntries(
        pending.map(key => [key, optimistic[key]]),
      ) as ChatAppearancePatch;
      const response = await api.patch<Partial<ChatSettings>>("/messenger/settings", syncPatch);
      const confirmed = confirmedAppearanceKeys(syncPatch, response);
      const remaining = pending.filter(key => !confirmed.includes(key));
      const saved = mergeChatAppearance(response, { settings: optimistic, pendingKeys: remaining });
      const cacheSaved = await writeChatAppearanceCache(userId, saved, remaining);
      settingsRef.current = saved;
      persistedSettingsRef.current = saved;
      setSettings(saved);
      if (patch.appearance !== undefined) onAppearanceChange?.(saved.appearance);
      if (patch.display_name_color !== undefined) onDisplayNameColorChange?.(saved.display_name_color);
      if (!cacheSaved && remaining.length) {
        setError("Le serveur n’a pas encore confirmé ce réglage et l’appareil ne peut pas le garder localement.");
      }
      setResetNotice(remaining.length
        ? "Réglage conservé sur cet appareil; synchronisation serveur en attente."
        : Object.keys(patch).length === Object.keys(DEFAULT_CHAT_APPEARANCE).length
          ? "Paramètres par défaut rétablis."
          : "Paramètre enregistré.");
    } catch (e: any) {
      if (locallySaved) {
        setResetNotice("Réglage conservé sur cet appareil; synchronisation serveur en attente.");
      } else {
        settingsRef.current = previous;
        persistedSettingsRef.current = previous;
        setSettings(previous);
        if (patch.appearance !== undefined) onAppearanceChange?.(previous.appearance);
        if (patch.display_name_color !== undefined) onDisplayNameColorChange?.(previous.display_name_color);
        setError(e?.detail || e?.message || "Le serveur a refusé le réglage et l’appareil n’a pas pu le sauvegarder.");
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [userId, onAppearanceChange, onDisplayNameColorChange]);

  const updateDraft = useCallback((patch: ChatAppearancePatch) => {
    const next = normalizeChatAppearance({ ...settingsRef.current, ...patch });
    settingsRef.current = next;
    setSettings(next);
  }, []);

  const resetDefaults = () => {
    setActiveModal(null);
    void savePatch(DEFAULT_CHAT_APPEARANCE);
  };

  const dark = settings.appearance === "dark";
  const nameColor = getDisplayNameColor(settings.display_name_color);
  const sampleFontSize = Math.round(16 * settings.font_scale);
  const fontSliderLevel = sliderLevelForScale(settings.font_scale);
  const radiusSliderLevel = sliderLevelForRadius(settings.bubble_radius);

  return (
    <SafeAreaView style={[styles.screen, dark && styles.screenDark]} edges={["top"]}>
      <View style={[styles.header, dark && styles.headerDark]}>
        <TouchableOpacity onPress={onBack} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Retour aux paramètres" testID="chat-appearance-back">
          <Ionicons name="arrow-back" size={23} color={blue} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, dark && styles.textBright]} numberOfLines={1}>Paramètres des échanges</Text>
        <TouchableOpacity onPress={() => setActiveModal("menu")} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Autres options" testID="chat-appearance-menu">
          <Ionicons name="ellipsis-vertical" size={21} color={dark ? "#f4f7fb" : ink} />
        </TouchableOpacity>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        testID="chat-appearance-scroll"
      >
        <View style={[styles.card, dark && styles.cardDark]}>
          <View style={styles.sectionHeadingRow}>
            <Text style={styles.sectionTitle}>Taille du texte des messages</Text>
            <Text style={styles.valueBadge}>{fontSliderLevel}</Text>
          </View>
          <SettingsSlider
            value={fontSliderLevel}
            min={1}
            max={22}
            step={1}
            disabled={loading || saving}
            testID="chat-appearance-font-slider"
            accessibilityLabel="Taille du texte des messages"
            onValueChange={value => updateDraft({ font_scale: fontScaleForSliderLevel(value) })}
            onSlidingComplete={value => void savePatch({ font_scale: fontScaleForSliderLevel(value) })}
          />
          <View style={[styles.previewArea, dark && styles.previewAreaDark]}>
            <ChatWallpaper wallpaper={settings.wallpaper} />
            <View style={styles.previewConversation}>
              <View style={[styles.sampleBubble, styles.sampleReceived, { borderRadius: settings.bubble_radius }]}>
                <Text style={[styles.sampleName, { color: nameColor }]} numberOfLines={1}>{displayName || "Votre nom"}</Text>
                <Text style={[styles.sampleText, dark && styles.sampleTextDark, { fontSize: sampleFontSize }]}>
                  Voici un aperçu de vos messages.
                </Text>
              </View>
              <View style={[styles.sampleBubble, styles.sampleSent, { backgroundColor: getMessageBubbleColor(settings.message_color), borderRadius: settings.bubble_radius }]}>
                <Text style={[styles.sampleText, { fontSize: sampleFontSize }]}>Votre message apparaît ici.</Text>
              </View>
            </View>
          </View>
        </View>

        <View style={[styles.card, dark && styles.cardDark, styles.controlsCard]}>
          <TouchableOpacity
            onPress={() => setActiveModal("wallpapers")}
            disabled={loading || saving}
            style={styles.actionRow}
            accessibilityRole="button"
            testID="chat-appearance-wallpaper"
          >
            <View style={styles.actionIcon}><Ionicons name="images-outline" size={22} color={blue} /></View>
            <Text style={[styles.actionText, dark && styles.textBright]}>Changer le fond d’écran</Text>
            <Text style={styles.actionValue}>{CHAT_WALLPAPER_OPTIONS.find(option => option.id === settings.wallpaper)?.label}</Text>
            <Ionicons name="chevron-forward" size={18} color={muted} />
          </TouchableOpacity>
          <View style={styles.rowDivider} />
          <TouchableOpacity
            onPress={() => setActiveModal("name-color")}
            disabled={loading || saving}
            style={styles.actionRow}
            accessibilityRole="button"
            testID="chat-appearance-name-color"
          >
            <View style={styles.actionIcon}><Ionicons name="color-palette-outline" size={22} color={blue} /></View>
            <Text style={[styles.actionText, dark && styles.textBright]} numberOfLines={1}>Couleur de votre nom</Text>
            <Text style={[styles.nameChip, { color: nameColor, borderColor: nameColor }]} numberOfLines={1}>{displayName || "Votre nom"}</Text>
            <Ionicons name="chevron-forward" size={18} color={muted} />
          </TouchableOpacity>
        </View>

        <View style={[styles.card, dark && styles.cardDark]}>
          <Text style={styles.sectionTitle}>Thème de couleur</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.themeStrip}>
            {CHAT_THEME_OPTIONS.slice(0, 5).map(option => (
              <ThemeSwatch
                key={option.id}
                id={option.id}
                label={option.label}
                color={option.color}
                wallpaper={option.wallpaper}
                selected={settings.message_color === option.color && settings.wallpaper === option.wallpaper}
                disabled={loading || saving}
                onPress={() => void savePatch({ message_color: option.color, wallpaper: option.wallpaper })}
              />
            ))}
          </ScrollView>
          <View style={styles.rowDivider} />
          <TouchableOpacity
            onPress={() => void savePatch({ appearance: dark ? "light" : "dark" })}
            disabled={loading || saving}
            style={styles.actionRow}
            accessibilityRole="switch"
            accessibilityState={{ checked: dark }}
            testID="chat-appearance-night-mode"
          >
            <View style={styles.actionIcon}><Ionicons name={dark ? "moon" : "moon-outline"} size={22} color={blue} /></View>
            <Text style={[styles.actionText, dark && styles.textBright]}>Basculer en mode nuit</Text>
            <View style={[styles.switchTrack, dark && styles.switchTrackOn]}>
              <View style={[styles.switchThumb, dark && styles.switchThumbOn]} />
            </View>
          </TouchableOpacity>
          <View style={styles.rowDivider} />
          <TouchableOpacity
            onPress={() => setActiveModal("themes")}
            disabled={loading || saving}
            style={styles.actionRow}
            accessibilityRole="button"
            testID="chat-appearance-browse-themes"
          >
            <View style={styles.actionIcon}><Ionicons name="color-wand-outline" size={22} color={blue} /></View>
            <Text style={[styles.actionText, dark && styles.textBright]}>Parcourir les thèmes</Text>
            <Ionicons name="chevron-forward" size={18} color={muted} />
          </TouchableOpacity>
        </View>

        <View style={[styles.card, dark && styles.cardDark]}>
          <View style={styles.sectionHeadingRow}>
            <Text style={styles.sectionTitle}>Coins des messages</Text>
            <Text style={styles.valueBadge}>{radiusSliderLevel}</Text>
          </View>
          <SettingsSlider
            value={radiusSliderLevel}
            min={1}
            max={22}
            step={1}
            disabled={loading || saving}
            testID="chat-appearance-radius-slider"
            accessibilityLabel="Arrondi des bulles de message"
            onValueChange={value => updateDraft({ bubble_radius: radiusForSliderLevel(value) })}
            onSlidingComplete={value => void savePatch({ bubble_radius: radiusForSliderLevel(value) })}
          />
        </View>

        {loading ? <ActivityIndicator style={styles.loading} color={blue} /> : null}
        {saving ? <Text style={styles.statusText}>Enregistrement…</Text> : null}
        {resetNotice ? <Text style={styles.statusText}>{resetNotice}</Text> : null}
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
      </ScrollView>

      <Modal
        visible={activeModal !== null}
        transparent
        animationType={activeModal === "menu" ? "fade" : "slide"}
        onRequestClose={() => setActiveModal(null)}
        statusBarTranslucent
      >
        <Pressable style={styles.modalScrim} onPress={() => setActiveModal(null)}>
          <Pressable
            style={[styles.sheet, activeModal === "menu" && styles.menuSheet]}
            onPress={event => event.stopPropagation()}
          >
            {activeModal === "menu" ? (
              <TouchableOpacity onPress={resetDefaults} disabled={loading || saving} style={styles.resetAction} testID="chat-appearance-reset">
                <Ionicons name="refresh-outline" size={21} color="#c34249" />
                <Text style={styles.resetText}>Rétablir par défaut</Text>
              </TouchableOpacity>
            ) : (
              <>
                <View style={styles.sheetHeader}>
                  <Text style={styles.sheetTitle}>
                    {activeModal === "wallpapers" ? "Fonds d’écran" : activeModal === "themes" ? "Thèmes disponibles" : "Couleur de votre nom"}
                  </Text>
                  <TouchableOpacity onPress={() => setActiveModal(null)} accessibilityRole="button" accessibilityLabel="Fermer">
                    <Ionicons name="close" size={23} color={ink} />
                  </TouchableOpacity>
                </View>
                {activeModal === "wallpapers" ? (
                  <View style={styles.wallpaperGrid}>
                    {CHAT_WALLPAPER_OPTIONS.map(option => (
                      <Pressable
                        key={option.id}
                        onPress={() => { setActiveModal(null); void savePatch({ wallpaper: option.id }); }}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: settings.wallpaper === option.id }}
                        testID={`chat-wallpaper-${option.id}`}
                        style={[styles.wallpaperTile, settings.wallpaper === option.id && styles.wallpaperTileSelected]}
                      >
                        <View style={styles.wallpaperArtwork}><ChatWallpaper wallpaper={option.id} /></View>
                        <Text style={styles.wallpaperLabel}>{option.label}</Text>
                        {settings.wallpaper === option.id ? <Ionicons name="checkmark-circle" size={18} color={blue} /> : null}
                      </Pressable>
                    ))}
                  </View>
                ) : activeModal === "themes" ? (
                  <ScrollView contentContainerStyle={styles.themeGrid}>
                    {CHAT_THEME_OPTIONS.map(option => (
                      <ThemeSwatch
                        key={option.id}
                        id={option.id}
                        label={option.label}
                        color={option.color}
                        wallpaper={option.wallpaper}
                        selected={settings.message_color === option.color && settings.wallpaper === option.wallpaper}
                        compact
                        disabled={saving}
                        onPress={() => { setActiveModal(null); void savePatch({ message_color: option.color, wallpaper: option.wallpaper }); }}
                      />
                    ))}
                  </ScrollView>
                ) : (
                  <View style={styles.nameColorGrid}>
                    {DISPLAY_NAME_COLOR_OPTIONS.map(option => (
                      <TouchableOpacity
                        key={option.id}
                        onPress={() => { setActiveModal(null); void savePatch({ display_name_color: option.id }); }}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: settings.display_name_color === option.id }}
                        testID={`chat-name-color-${option.id}`}
                        style={[styles.nameColorOption, settings.display_name_color === option.id && styles.nameColorOptionSelected]}
                      >
                        <View style={[styles.colorDot, { backgroundColor: option.hex }]} />
                        <Text style={styles.nameColorLabel}>{option.label}</Text>
                        {settings.display_name_color === option.id ? <Ionicons name="checkmark-circle" size={18} color={blue} /> : null}
                      </TouchableOpacity>
                    ))}
                  </View>
                )}
              </>
            )}
          </Pressable>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, minHeight: 0, backgroundColor: chatVisual.canvas },
  screenDark: { backgroundColor: "#111827" },
  header: { minHeight: 62, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, backgroundColor: chatVisual.canvas, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: chatVisual.border },
  headerDark: { backgroundColor: "#111827", borderColor: "#344153" },
  headerButton: { width: 38, height: 42, alignItems: "center", justifyContent: "center" },
  headerTitle: { flex: 1, minWidth: 0, color: ink, fontSize: 19, fontWeight: "800" },
  scroll: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 32, gap: 14 },
  card: { overflow: "hidden", borderRadius: 20, borderWidth: 1, borderColor: chatVisual.border, backgroundColor: chatVisual.surface, paddingHorizontal: 17, paddingTop: 16, paddingBottom: 14 },
  cardDark: { backgroundColor: "#1b2635", borderColor: "#344153", borderWidth: 1 },
  controlsCard: { paddingVertical: 2 },
  sectionHeadingRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  sectionTitle: { color: blue, fontSize: 14, fontWeight: "800" },
  valueBadge: { minWidth: 34, color: "#4b91b8", fontSize: 17, fontWeight: "700", textAlign: "right" },
  sliderTouchArea: { height: 42, justifyContent: "center", paddingHorizontal: 2 },
  sliderTrack: { height: 24, justifyContent: "center" },
  sliderTrackBase: { height: 3, width: "100%", borderRadius: 2, backgroundColor: "#e3e7eb" },
  sliderTrackFill: { position: "absolute", left: 0, height: 3, borderRadius: 2, backgroundColor: "#56a9df" },
  sliderThumb: { position: "absolute", width: 16, height: 16, marginLeft: -8, borderRadius: 8, backgroundColor: "#58a9df", borderWidth: 1, borderColor: "#fff", elevation: 2 },
  previewArea: { minHeight: 170, marginHorizontal: -17, marginTop: 2, padding: 13, justifyContent: "center", overflow: "hidden", backgroundColor: "#eaf1f8" },
  previewAreaDark: { backgroundColor: "#182536" },
  previewConversation: { width: "100%", gap: 8 },
  sampleBubble: { maxWidth: "86%", paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderColor: "rgba(30,50,70,.08)" },
  sampleReceived: { alignSelf: "flex-start", backgroundColor: "#fff" },
  sampleSent: { alignSelf: "flex-end" },
  sampleName: { fontSize: 12, fontWeight: "800", marginBottom: 3 },
  sampleText: { color: "#1b2635", lineHeight: 20 },
  sampleTextDark: { color: "#f4f7fb" },
  actionRow: { minHeight: 58, flexDirection: "row", alignItems: "center", gap: 10 },
  actionIcon: { width: 34, height: 36, alignItems: "center", justifyContent: "center" },
  actionText: { flex: 1, minWidth: 0, color: ink, fontSize: 15, fontWeight: "700" },
  actionValue: { color: muted, fontSize: 12, maxWidth: 94 },
  nameChip: { maxWidth: 105, borderWidth: 1, borderRadius: 18, paddingHorizontal: 9, paddingVertical: 4, fontSize: 12, fontWeight: "800" },
  rowDivider: { height: StyleSheet.hairlineWidth, backgroundColor: "#e5e9ed", marginLeft: 44 },
  themeStrip: { gap: 8, paddingTop: 14, paddingBottom: 13, paddingHorizontal: 2 },
  themeTile: { width: 84, borderRadius: 12, borderWidth: 1.5, borderColor: "#e1e7ee", backgroundColor: "#fff", padding: 3, overflow: "hidden" },
  themeTileCompact: { width: "48%", marginBottom: 4 },
  themeTileSelected: { borderWidth: 2.5, borderColor: "#4b9dce" },
  themeArtwork: { height: 94, borderRadius: 8, overflow: "hidden", backgroundColor: "#e8eff4", justifyContent: "center", padding: 8, gap: 6 },
  themeTileCompactArtwork: { height: 116 },
  previewMessage: { width: "80%", height: 22, borderRadius: 10, backgroundColor: "rgba(255,255,255,.92)" },
  previewMessageTop: { alignSelf: "flex-start" },
  previewMessageBottom: { width: "68%", alignSelf: "flex-end" },
  themeColorDot: { position: "absolute", right: 8, bottom: 8, width: 15, height: 15, borderRadius: 8, borderWidth: 2, borderColor: "#fff" },
  themeLabel: { color: ink, fontSize: 11, fontWeight: "700", textAlign: "center", paddingVertical: 5 },
  themeSelectedBadge: { position: "absolute", right: 7, top: 7, width: 19, height: 19, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: "#4b9dce" },
  switchTrack: { width: 46, height: 27, borderRadius: 14, padding: 3, justifyContent: "center", backgroundColor: "#d7dde5" },
  switchTrackOn: { backgroundColor: blue },
  switchThumb: { width: 21, height: 21, borderRadius: 11, backgroundColor: "#fff" },
  switchThumbOn: { alignSelf: "flex-end" },
  loading: { marginVertical: 8 },
  statusText: { color: "#178257", fontSize: 12, textAlign: "center" },
  errorText: { color: "#c34249", fontSize: 13, textAlign: "center", padding: 11, borderRadius: 12, backgroundColor: "#fff1f0" },
  modalScrim: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(15,31,52,.42)" },
  sheet: { maxHeight: "82%", width: "100%", borderTopLeftRadius: 23, borderTopRightRadius: 23, paddingHorizontal: 18, paddingTop: 17, paddingBottom: 28, backgroundColor: "#fff" },
  menuSheet: { paddingTop: 9, paddingBottom: 14 },
  sheetHeader: { minHeight: 42, flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 10 },
  sheetTitle: { color: ink, fontSize: 18, fontWeight: "800" },
  resetAction: { minHeight: 54, flexDirection: "row", alignItems: "center", gap: 13, paddingHorizontal: 8 },
  resetText: { color: "#c34249", fontSize: 15, fontWeight: "700" },
  wallpaperGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 12, paddingBottom: 5 },
  wallpaperTile: { width: "48%", minHeight: 130, flexDirection: "row", alignItems: "center", gap: 6, padding: 7, borderWidth: 1.5, borderColor: "#e1e7ee", borderRadius: 15 },
  wallpaperTileSelected: { borderColor: blue, backgroundColor: "#f3f8ff" },
  wallpaperArtwork: { flex: 1, height: 84, borderRadius: 10, overflow: "hidden", backgroundColor: "#e6edf2" },
  wallpaperLabel: { color: ink, fontSize: 12, fontWeight: "700", flex: 1 },
  themeGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 12, paddingBottom: 8 },
  nameColorGrid: { gap: 5, paddingBottom: 7 },
  nameColorOption: { minHeight: 50, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 9, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: "#e5e9ed" },
  nameColorOptionSelected: { backgroundColor: "#f3f8ff" },
  colorDot: { width: 22, height: 22, borderRadius: 11 },
  nameColorLabel: { color: ink, fontSize: 14, flex: 1 },
  textBright: { color: "#f4f7fb" },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.55 },
});
