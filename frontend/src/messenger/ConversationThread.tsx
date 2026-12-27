import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Animated, AppState, Easing, Image, Keyboard, Linking, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, useWindowDimensions, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import LazyEmojiKeyboard from "./LazyEmojiKeyboard";
import type { CategoryTypes } from "@softwhere-uz/react-native-emoji-keyboard";
import { api } from "@/src/api";
import { messengerApi, messengerErrorMessage, protectedFileUrl } from "./api";
import { getMemoryCachedMediaUrl, isCachedMediaUrl } from "./mediaCache";
import {
  DEFAULT_DATA_STORAGE_PREFERENCES,
  getNetworkStatus,
  loadDataStoragePreferences,
  setActiveDataStorageUserId,
  shouldAutoDownload,
  subscribeDataStoragePreferences,
  type CacheScope,
  type DataStoragePreferences,
  type NetworkKind,
} from "./dataStorage";
import type { Attachment, ContactState, Conversation, ConversationScrollPosition, Message, Person, ReadReceipts } from "./types";
import {
  cacheableMessage, getCachedMessages, getMemoryCachedMessages, getQueuedMessages, removeQueuedMessage,
  getConversationScrollPosition, saveCachedMessages, saveConversationScrollPosition, saveQueuedMessage, setMemoryCachedMessages, type QueuedMessage,
} from "./offlineCache";
import { syncHistory } from "./historySync";
import { findConversationScrollAnchor, getConversationScrollY } from "./conversationScrollPosition";
import { getMessagePreview } from "./messagePreview";
import { notoAnimatedEmojiUrl, splitEmojiGraphemes } from "./animatedEmoji";
import { formatLastSeen } from "./presenceFormat";
import { parseMessageEntities } from "./messageEntities";
import { useBackLayer } from "./useBackNavigation";
import { storage } from "@/src/utils/storage";
import ScheduledMessages from "./ScheduledMessages";
import { openProtectedAttachment, ProtectedAttachmentViewer, type AttachmentPreview } from "./ProtectedAttachmentViewer";
import MediaComposer from "./MediaComposer";
import ChatCameraModal from "./ChatCameraModal";
import MediaPermissionModal, { hasMediaPermission, type MediaPermissionKind } from "./MediaPermissionModal";
import { normalizeMediaFile, validateChatFiles } from "./mediaFiles";
import ProtectedMessageMedia from "./ProtectedMessageMedia";
import ReplyAttachmentPreview from "./ReplyAttachmentPreview";
import StickerPickerPanel from "./StickerPickerPanel";
import StickerActionSheet from "./StickerActionSheet";
import VideoStickerComposer from "./VideoStickerComposer";
import SwipeToReply from "@/src/components/SwipeToReply";
import VoiceMessage from "@/src/components/VoiceMessage";
import VoiceRecorderControls from "@/src/components/VoiceRecorderControls";
import { openVoiceCapture, stopVoiceStream, voiceHoldMovement, voiceRecordingBlob, voiceRecordingErrorMessage } from "./voiceRecording";
import { chatProfileUrl } from "./userLinks";
import ChatWallpaper from "./ChatWallpaper";
import MessageContextMenu from "./MessageContextMenu";
import { chatVisual } from "./chatVisualTokens";
import { getMessageBubbleBorderColor, getMessageBubbleColor, mergeChatAppearance, readChatAppearanceCache, type ChatAppearanceSettings } from "./chatAppearance";

type Props = {
  conversation: Conversation; userId: string; onBack: () => void; onChanged: () => void;
  onMessageSent?: (message: Message) => void;
  onDetails: () => void; onViewPhoto: (uri: string, label: string) => void; onOpenUsername?: (username: string) => void;
  onLookupPhone?: (phone: string) => void;
  hasActiveStatus?: boolean; onOpenStatus?: (authorId?: string, statusId?: string) => void;
  version: number; typing?: { username?: string }; scheduledEnabled?: boolean;
  readReceipts?: ReadReceipts;
  focusComposer?: boolean;
  focusMessageId?: string;
};
const blue = chatVisual.brand, ink = chatVisual.ink, muted = chatVisual.muted;
function cacheScopeForConversation(kind: Conversation["kind"]): CacheScope {
  if (kind === "private") return "private";
  if (kind === "group") return "groups";
  if (kind === "channel") return "channels";
  return "other";
}
function replyPreviewAttachment(message?: Message): Attachment | undefined {
  const attachments = message?.attachments || [];
  const sticker = attachments.find(file => file.sticker || file.name.toLowerCase().startsWith("sticker-"));
  if (sticker) return sticker;
  return attachments.find(file => file.mime.startsWith("image/") && !file.view_once);
}
type ChatVisualSettings = Partial<ChatAppearanceSettings> & {
  high_contrast?: boolean;
  auto_load_media?: boolean;
};

function AnimatedReactionChip({ emoji, ids, userId, onPress, testID }: {
  emoji: string;
  ids: string[];
  userId: string;
  onPress: () => void;
  testID?: string;
}) {
  const scale = useRef(new Animated.Value(0.35)).current;
  useEffect(() => {
    Animated.sequence([
      Animated.spring(scale, { toValue: 1.18, damping: 6, stiffness: 260, mass: 0.55, useNativeDriver: true }),
      Animated.spring(scale, { toValue: 1, damping: 8, stiffness: 230, mass: 0.65, useNativeDriver: true }),
    ]).start();
  }, [scale]);
  const mine = ids.includes(userId);
  return (
    <Animated.View style={[styles.reactionChip, mine && styles.reactionChipMine, { transform: [{ scale }] }]}>
      <TouchableOpacity onPress={onPress} accessibilityRole="button" testID={testID}
        accessibilityLabel={`${mine ? "Retirer" : "Ajouter"} la réaction ${emoji}`}>
        <Text style={styles.reaction}>{emoji} {ids.length}</Text>
      </TouchableOpacity>
    </Animated.View>
  );
}
function AnimatedEmojiGlyph({ emoji, size, style }: { emoji: string; size: number; style: any }) {
  const [failed, setFailed] = useState(false);
  const url = useMemo(() => notoAnimatedEmojiUrl(emoji), [emoji]);
  if (!url || failed) {
    return <Text style={[style, { fontSize: Math.round(size * 0.72), lineHeight: Math.round(size * 0.92) }]}>{emoji}</Text>;
  }
  return (
    <Image
      source={{ uri: url }}
      style={{ width: size, height: size }}
      resizeMode="contain"
      onError={() => setFailed(true)}
      accessibilityLabel={emoji}
    />
  );
}

function AnimatedEmojiMessage({ text, style, scale = 1 }: { text: string; style: any; scale?: number }) {
  const emojis = useMemo(() => splitEmojiGraphemes(text), [text]);
  const size = (emojis.length <= 1 ? 68 : emojis.length <= 3 ? 48 : 34) * scale;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 }} testID="messenger-animated-emoji">
      {emojis.map((emoji, index) => (
        <AnimatedEmojiGlyph key={`${index}-${emoji}`} emoji={emoji} size={size} style={style} />
      ))}
    </View>
  );
}
const isEmojiOnlyMessage = (value: string) => {
  const text = value.trim();
  return !!text && !/[A-Za-z0-9]/.test(text) && /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u.test(text);
};
const logo = require("../../assets/images/spiloveure-logo-ui.png");
const MemoEmojiKeyboard = React.memo(LazyEmojiKeyboard);
const emojiThemeLight = {
  container: "#ffffff",
  header: "#ffffff",
  category: { icon: "#64748b", iconActive: blue, container: "#f3f6fb", containerActive: "#e3efff" },
  search: { background: "#f2f5f9", text: ink, placeholder: muted, icon: muted },
  emoji: { selected: "#e3efff" },
};
const emojiThemeDark = {
  container: "#101619",
  header: "#101619",
  category: { icon: "#aab5c4", iconActive: blue, container: "#1e272b", containerActive: "#26394a" },
  search: { background: "#1e272b", text: "#f1f3f4", placeholder: muted, icon: muted },
  emoji: { selected: "#26394a" },
};
const emojiTranslation: Record<CategoryTypes, string> = {
  smileys_emotion: "Visages",
  people_body: "Personnes",
  animals_nature: "Animaux et nature",
  food_drink: "Nourriture",
  travel_places: "Voyages",
  activities: "Activités",
  objects: "Objets",
  symbols: "Symboles",
  flags: "Drapeaux",
  favorites: "Favoris",
  recently_used: "Récents",
  search: "Recherche",
};
const makeId = () => typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const messageKey = (message: Message) => message.client_id ? `client:${message.sender_id}:${message.client_id}` : `id:${message.id}`;
const composerHeightFor = (value: string, contentWidth: number) => {
  const charsPerLine = Math.max(12, Math.floor(contentWidth / 8.5));
  const lines = value.split("\n").reduce((total, line) => total + Math.max(1, Math.ceil(Array.from(line).length / charsPerLine)), 0);
  return Math.min(176, Math.max(42, lines * 22 + 18));
};
const ComposerTextInput = React.memo(function ComposerTextInput({
  initialValue,
  revision,
  inputRef,
  selectionRef,
  onChange,
  onFocus,
  canSend,
  darkMode,
  onOpenCamera,
  onOpenAttachments,
}: {
  initialValue: string;
  revision: number;
  inputRef: React.Ref<TextInput>;
  selectionRef: React.MutableRefObject<{ start: number; end: number }>;
  onChange: (value: string) => void;
  onFocus: () => void;
  canSend: boolean;
  darkMode: boolean;
  onOpenCamera: () => void;
  onOpenAttachments: () => void;
}) {
  const [value, setValue] = useState(initialValue);
  const [height, setHeight] = useState(42);
  const contentWidth = useRef(190);
  const latestInitialValue = useRef(initialValue);
  latestInitialValue.current = initialValue;
  useEffect(() => {
    const nextValue = latestInitialValue.current;
    setValue(nextValue);
    setHeight(composerHeightFor(nextValue, contentWidth.current));
  }, [revision]);
  return <View
    style={styles.inputShell}
    onLayout={event => {
      const width = Math.max(48, event.nativeEvent.layout.width - 58);
      if (Math.abs(width - contentWidth.current) > 4) {
        contentWidth.current = width;
        setHeight(composerHeightFor(value, width));
      }
    }}
  >
    <TextInput
      ref={inputRef}
      value={value}
      onChangeText={next => {
        setValue(next);
        setHeight(composerHeightFor(next, contentWidth.current));
        onChange(next);
      }}
      onFocus={onFocus}
      onSelectionChange={event => { selectionRef.current = event.nativeEvent.selection; }}
      editable={canSend}
      placeholder={canSend ? "Message" : "Lecture seule"}
      multiline
      blurOnSubmit={false}
      scrollEnabled={height >= 176}
      style={[styles.input, { height }, !canSend && styles.readOnlyInput]}
      testID="messenger-composer-input"
    />
    {canSend && !value.trim() && <TouchableOpacity
      onPress={onOpenCamera}
      style={styles.inputAttach}
      accessibilityLabel="Ouvrir la caméra directe"
      testID="messenger-camera-open"
    ><Ionicons name="camera-outline" size={23} color={blue} /></TouchableOpacity>}
    {canSend && <TouchableOpacity
      onPress={onOpenAttachments}
      style={styles.inputAttach}
      accessibilityLabel="Pièce jointe et options"
      testID="messenger-composer-actions"
    ><Ionicons name="attach" size={23} color={blue} /></TouchableOpacity>}
  </View>;
});
function mergeMessages(existing: Message[], incoming: Message[]) {
  const byKey = new Map<string, Message>();
  existing.forEach(message => byKey.set(messageKey(message), message));
  incoming.forEach(message => byKey.set(messageKey(message), message));
  return [...byKey.values()].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
}

function ProtectedVoicePlayer({ file, own, userId, scope, autoLoad = true, played = false, onPlayed, avatarUrl, senderName }: { file: Attachment; own: boolean; userId: string; scope: CacheScope; autoLoad?: boolean; played?: boolean; onPlayed?: () => void; avatarUrl?: string | null; senderName?: string }) {
  const viewOnce = Boolean(file.view_once && !own);
  const [src, setSrc] = useState(() => (!viewOnce ? getMemoryCachedMediaUrl(file.id, userId) || "" : ""));
  const [progress, setProgress] = useState(() => (!viewOnce && getMemoryCachedMediaUrl(file.id, userId) ? 100 : 0));
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [viewOnceOpened, setViewOnceOpened] = useState(Boolean(file.view_once_opened));
  const [requested, setRequested] = useState(() => (autoLoad && !viewOnce) || Boolean(!viewOnce && getMemoryCachedMediaUrl(file.id, userId)));
  useEffect(() => {
    const cached = !viewOnce ? getMemoryCachedMediaUrl(file.id, userId) : null;
    if (cached) {
      setSrc(cached);
      setProgress(100);
      setRequested(true);
      setError("");
    }
  }, [file.id, userId, viewOnce]);
  useEffect(() => {
    if (viewOnce) setViewOnceOpened(Boolean(file.view_once_opened));
    if (autoLoad && !viewOnce) setRequested(true);
  }, [autoLoad, file.view_once_opened, viewOnce]);
  useEffect(() => {
    if (!requested || src) return;
    let active = true;
    let url = "";
    protectedFileUrl(file.id, {
      cache: !viewOnce,
      scope,
      userId,
      mime: file.mime,
      name: file.name,
      viewOnce,
      onProgress: value => { if (active) setProgress(value); },
    }).then(value => {
      url = value;
      if (active) {
        setSrc(value);
        setProgress(100);
        if (viewOnce) setViewOnceOpened(true);
      } else if (!isCachedMediaUrl(value) && value.startsWith("blob:")) {
        URL.revokeObjectURL(value);
      }
    }).catch((loadError: any) => {
      if (!active) return;
      if (viewOnce && loadError?.status === 410) setViewOnceOpened(true);
      else setError(messengerErrorMessage(loadError, "Impossible de charger ce vocal."));
    });
    return () => {
      active = false;
      if (url && !isCachedMediaUrl(url) && url.startsWith("blob:")) URL.revokeObjectURL(url);
    };
  }, [file.id, file.mime, file.name, scope, userId, requested, attempt, viewOnce, src]);
  if (viewOnce && viewOnceOpened && !src) return <View style={styles.onceOpened}>
    <Ionicons name="checkmark-circle-outline" size={19} color="#6d9271" />
    <Text style={styles.onceOpenedText}>Vocal déjà écouté</Text>
    <Ionicons name="timer-outline" size={18} color="#6d9271" />
  </View>;
  if (viewOnce && !requested) return <TouchableOpacity
    onPress={() => { setError(""); setRequested(true); }}
    accessibilityRole="button"
    accessibilityLabel="Ouvrir le message vocal en vue unique"
    testID={`messenger-voice-once-open-${file.id}`}
    style={styles.voiceOnceCard}
  >
    <View style={styles.onceBadgeCircle}><Text style={styles.onceBadgeCircleText}>1</Text></View>
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text style={styles.voiceOnceTitle}>Vocal · Vue unique</Text>
      <Text style={styles.voiceOnceSub}>Écouter 1 seule fois</Text>
    </View>
    <Ionicons name="mic-outline" size={18} color={blue} />
  </TouchableOpacity>;
  if (!requested) return <TouchableOpacity onPress={() => setRequested(true)} accessibilityRole="button" accessibilityLabel={`Charger le vocal ${file.name}`} testID={`messenger-voice-load-${file.id}`} style={styles.voiceLoad}>
    <Ionicons name="download-outline" size={20} color={blue} /><Text style={styles.fileLabel}>Charger le vocal</Text>
  </TouchableOpacity>;
  if (error) return <View style={styles.voiceLoadError}>
    <TouchableOpacity onPress={() => { setError(""); setAttempt(value => value + 1); }} accessibilityRole="button" accessibilityLabel="Réessayer de charger le vocal" testID={`messenger-voice-retry-${file.id}`} style={styles.voiceLoad}>
      <Ionicons name="refresh-outline" size={18} color={blue} /><Text style={styles.fileLabel}>Réessayer le vocal</Text>
    </TouchableOpacity>
    <Text style={styles.voiceLoadErrorText} numberOfLines={4}>{error}</Text>
  </View>;
  return <VoiceMessage
    src={src}
    durationSeconds={file.duration_seconds}
    loading={!src}
    downloadProgress={progress}
    tint={own ? "own" : "other"}
    testID={`messenger-voice-${file.id}`}
    viewOnce={viewOnce}
    played={played}
    onPlayed={onPlayed}
    avatarUrl={avatarUrl}
    senderName={senderName}
  />;
}

function PendingClockIcon({ color = "#707a85", testID }: { color?: string; testID?: string }) {
  const spin = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(spin, {
        toValue: 1,
        duration: 1400,
        easing: Easing.linear,
        useNativeDriver: Platform.OS !== "web",
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [spin]);
  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  return (
    <Animated.View
      style={[styles.pendingClockWrap, { transform: [{ rotate }] }]}
      accessibilityLabel="Envoi en cours"
      testID={testID}
    >
      <Ionicons name="time-outline" size={12} color={color} />
    </Animated.View>
  );
}

export default function ConversationThread({ conversation, userId, onBack, onChanged, onMessageSent, onDetails, onViewPhoto, onOpenUsername, onLookupPhone, hasActiveStatus, onOpenStatus, version, typing, scheduledEnabled = true, readReceipts, focusComposer = false, focusMessageId }: Props) {
  const { height: windowHeight, width: windowWidth } = useWindowDimensions();
  const emojiPickerHeight = Math.min(420, Math.max(180, windowHeight - 300));
  const [storagePreferences, setStoragePreferences] = useState<DataStoragePreferences>(DEFAULT_DATA_STORAGE_PREFERENCES);
  const [networkKind, setNetworkKind] = useState<NetworkKind>("unknown");
  const [networkOnline, setNetworkOnline] = useState(true);
  const mediaScope = useMemo(() => cacheScopeForConversation(conversation.kind), [conversation.kind]);
  useEffect(() => {
    setActiveDataStorageUserId(userId);
    setStoragePreferences(DEFAULT_DATA_STORAGE_PREFERENCES);
    setNetworkKind("unknown");
    setNetworkOnline(true);
    let active = true;
    void loadDataStoragePreferences(userId).then(value => {
      if (active) setStoragePreferences(value);
    });
    const refreshNetwork = () => {
      void getNetworkStatus().then(status => {
        if (active) {
          setNetworkKind(status.kind);
          setNetworkOnline(status.online);
        }
      });
    };
    refreshNetwork();
    const unsubscribe = subscribeDataStoragePreferences(userId, setStoragePreferences);
    const onOnline = () => refreshNetwork();
    const onOffline = () => {
      if (active) setNetworkOnline(false);
      refreshNetwork();
    };
    if (typeof window !== "undefined") {
      window.addEventListener("online", onOnline);
      window.addEventListener("offline", onOffline);
    }
    const appStateSubscription = AppState.addEventListener("change", state => {
      if (state === "active") refreshNetwork();
    });
    return () => {
      active = false;
      unsubscribe();
      appStateSubscription.remove();
      if (typeof window !== "undefined") {
        window.removeEventListener("online", onOnline);
        window.removeEventListener("offline", onOffline);
      }
    };
  }, [userId]);
  const shouldAutoLoadFile = (file: Attachment) => (
    visualSettings.auto_load_media !== false
    && shouldAutoDownload(storagePreferences, networkKind, file.mime, file.size, networkOnline)
  );
  const shouldAutoLoadReply = (message?: Message) => {
    const file = replyPreviewAttachment(message);
    return Boolean(file && shouldAutoLoadFile(file));
  };
  const initialCachedMessages = useMemo(() => {
    const inMemory = getMemoryCachedMessages(userId, conversation.id);
    if (inMemory && inMemory.length > 0) return inMemory;
    if (conversation.last_message && !conversation.last_message.deleted) {
      return [conversation.last_message];
    }
    return [];
  // Seed once per conversation mount so cached/known history appears immediately on open.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.id, userId]);
  const [messages, setMessages] = useState<Message[]>(initialCachedMessages);
  const [openedOnceFiles, setOpenedOnceFiles] = useState<Set<string>>(() => new Set());
  const [playedVoices, setPlayedVoices] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    if (!userId) return;
    let active = true;
    void storage.getItem<string>(`spv_messenger_played_voices_v1:${userId}`, "").then(raw => {
      if (!active || !raw) return;
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setPlayedVoices(new Set(parsed.filter((v): v is string => typeof v === "string")));
      } catch { /* ignore */ }
    });
    return () => { active = false; };
  }, [userId]);
  const markVoicePlayed = (fileId: string, message: Message, own: boolean) => {
    if (own) return;
    setPlayedVoices(previous => {
      if (previous.has(fileId)) return previous;
      const next = new Set(previous);
      next.add(fileId);
      if (userId) void storage.setItem(`spv_messenger_played_voices_v1:${userId}`, JSON.stringify([...next].slice(-400)));
      return next;
    });
    if (userId) {
      setMessages(previous => previous.map(current => current.id === message.id
        ? { ...current, played_by: [...new Set([...(current.played_by || []), userId])] }
        : current));
    }
    if (!message.id.startsWith("pending:")) {
      void messengerApi.markMessagePlayed(conversation.id, message.id).catch(() => undefined);
    }
  };
  const [pinnedMessages, setPinnedMessages] = useState<Message[]>([]);
  const [jumpingToPinned, setJumpingToPinned] = useState(false);
  const [visualSettings, setVisualSettings] = useState<ChatVisualSettings>({});
  useEffect(() => {
    let active = true;
    const load = async () => {
      const [server, cache] = await Promise.all([
        api.get<ChatVisualSettings>("/messenger/settings").catch(() => undefined),
        readChatAppearanceCache(userId),
      ]);
      if (!active) return;
      setVisualSettings({ ...server, ...mergeChatAppearance(server, cache) });
    };
    void load();
    return () => { active = false; };
  }, [conversation.id, userId]);
  useEffect(() => {
    if (!readReceipts) return;
    setMessages(previous => previous.map(message => ({
      ...message,
      read_by: [...new Set([
        ...(message.read_by || []),
        ...Object.entries(readReceipts).filter(([, stamp]) => stamp >= message.created_at).map(([uid]) => uid),
      ])],
    })));
  }, [readReceipts]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(() => initialCachedMessages.length === 0);
  const [initialHistoryReady, setInitialHistoryReady] = useState(false);
  const [messageError, setMessageError] = useState("");
  const [attachmentPreview, setAttachmentPreview] = useState<AttachmentPreview | null>(null);
  const [savedStickers, setSavedStickers] = useState<Attachment[]>([]);
  const [packStickers, setPackStickers] = useState<Attachment[]>([]);
  const [builtinStickers, setBuiltinStickers] = useState<Attachment[]>([]);
  const [stickerLibraryError, setStickerLibraryError] = useState("");
  const [pendingMedia, setPendingMedia] = useState<File[] | null>(null);
  const [draftFlags, setDraftFlags] = useState(() => ({
    hasValue: Boolean(conversation.draft),
    canSend: Boolean(conversation.draft?.trim()),
  }));
  const [draftRevision, setDraftRevision] = useState(0);
  const composerSelectionRef = useRef({ start: (conversation.draft || "").length, end: (conversation.draft || "").length });
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [pickerTab, setPickerTab] = useState<"emoji" | "stickers">("emoji");
  const [composerActionsOpen, setComposerActionsOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [mediaPermissionKind, setMediaPermissionKind] = useState<MediaPermissionKind | null>(null);
  const pendingMediaPermissionAction = useRef<(() => void) | null>(null);
  const requestMediaPermission = (kind: MediaPermissionKind, action: () => void) => {
    if (hasMediaPermission(kind)) {
      action();
      return;
    }
    pendingMediaPermissionAction.current = action;
    setMediaPermissionKind(kind);
  };
  const [pendingStickerCreation, setPendingStickerCreation] = useState(false);
  const [stickerVideo, setStickerVideo] = useState<File | null>(null);
  const [reply, setReply] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [historyQuery, setHistoryQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [contextMessage, setContextMessage] = useState<Message | null>(null);
  const [deletePromptMessage, setDeletePromptMessage] = useState<Message | null>(null);
  const [contextAnchor, setContextAnchor] = useState({ left: 12, top: 100, width: 1, height: 1 });
  const messagePressables = useRef(new Map<string, any>());
  const messageLayoutY = useRef(new Map<string, number>());
  const [focusedMessageId, setFocusedMessageId] = useState<string | null>(null);
  const [forwarding, setForwarding] = useState<Message | null>(null);
  const [targets, setTargets] = useState<Conversation[]>([]);
  const [recording, setRecording] = useState(false);
  const [recordingLocked, setRecordingLocked] = useState(false);
  const [recordingPaused, setRecordingPaused] = useState(false);
  const [recordingViewOnce, setRecordingViewOnce] = useState(false);
  const [voiceSending, setVoiceSending] = useState(false);
  const [voiceStarting, setVoiceStarting] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const voiceButtonTranslateY = useRef(new Animated.Value(0)).current;
  const [failedIds, setFailedIds] = useState<string[]>([]);
  const [failedMessages, setFailedMessages] = useState<Record<string, string>>({});
  const [queuedIds, setQueuedIds] = useState<string[]>([]);
  const [sharingContact, setSharingContact] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [silent, setSilent] = useState(false);
  const [shareContacts, setShareContacts] = useState<Person[]>([]);
  const [contactsLoading, setContactsLoading] = useState(false);
  const recentStickers = useMemo(
    () => messages
      .filter(message => message.sender_id === userId)
      .flatMap(message => message.attachments || [])
      .filter(file => (file.sticker || file.name.startsWith("sticker-")) && file.mime.startsWith("image/") && !file.view_once)
      .reverse()
      .slice(0, 24),
    [messages, userId],
  );
  const composerStickers = useMemo(
    () => Array.from(new Map(
      [...recentStickers, ...savedStickers, ...packStickers, ...builtinStickers]
        .map(file => [file.id, file] as const),
    ).values()),
    [recentStickers, savedStickers, packStickers, builtinStickers],
  );
  const clearFailedMessage = (clientId: string) => setFailedMessages(previous => {
    if (!previous[clientId]) return previous;
    const next = { ...previous };
    delete next[clientId];
    return next;
  });
  useEffect(() => {
    let active = true;
    Promise.all([messengerApi.stickers(), messengerApi.stickerPack(), messengerApi.myStickerPack()])
      .then(([items, pack, mine]) => { if (active) { setSavedStickers(items); setBuiltinStickers(pack); setPackStickers(mine); setStickerLibraryError(""); } })
      .catch((error: any) => { if (active) setStickerLibraryError(error?.detail || "Les stickers enregistrés ne sont pas disponibles."); });
    return () => { active = false; };
  }, [userId]);
  const recorder = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const voiceCaptureGeneration = useRef(0);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const recordingElapsed = useRef({ activeMs: 0, segmentStartedAt: 0 });
  const voiceHold = useRef({
    active: false,
    started: false,
    locked: false,
  });
  const voiceHoldCallbacks = useRef<{ start: () => void; move: (deltaY: number) => void; finish: () => void }>({
    start: () => {},
    move: () => {},
    finish: () => {},
  });
  const localVoiceUrls = useRef(new Set<string>());
  const discardRecording = useRef(false);
  const sendRecordingAfterStop = useRef(false);
  const recordingViewOnceRef = useRef(false);
  const sendVoiceRef = useRef<(blob: Blob, durationSeconds: number, viewOnce: boolean) => Promise<void>>(async () => {});
  const scroll = useRef<ScrollView>(null);
  const nearBottom = useRef(true);
  const initialScrollPending = useRef(true);
  const savedScrollPosition = useRef<ConversationScrollPosition | null>(null);
  const pendingScrollRestore = useRef<ConversationScrollPosition | null>(null);
  const positionRestoreStarted = useRef(false);
  const lastScrollOffset = useRef(0);
  const scrollSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [scrollPositionReady, setScrollPositionReady] = useState(false);
  const saveDraft = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftValue = useRef(conversation.draft || "");
  const draftQueue = useRef<Promise<void>>(Promise.resolve());
  const retries = useRef<Record<string, () => Promise<Message>>>({});
  const lastVersion = useRef(version);
  const lastTypingAt = useRef(0);
  const composerInput = useRef<TextInput>(null);
  const focusPendingMessage = useRef<string | null>(null);
  const focusedMessageRequest = useRef("");
  const syncingQueue = useRef(false);
  const syncQueueRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (focusComposer) requestAnimationFrame(() => composerInput.current?.focus());
  }, [focusComposer, conversation.id]);
  const updateDraftFlags = useCallback((value: string) => {
    const next = { hasValue: value.length > 0, canSend: Boolean(value.trim()) };
    setDraftFlags(previous => previous.hasValue === next.hasValue && previous.canSend === next.canSend ? previous : next);
  }, []);
  const enqueueDraftSnapshot = useCallback((snapshot: string, conversationId: string) => {
    draftQueue.current = draftQueue.current
      .catch(() => {})
      .then(async () => {
        if (draftValue.current !== snapshot) return;
        await messengerApi.patchConversation(conversationId, { draft: snapshot });
      })
      .catch(() => {});
  }, []);
  const scheduleDraftSave = useCallback((snapshot: string) => {
    if (saveDraft.current) clearTimeout(saveDraft.current);
    saveDraft.current = setTimeout(() => {
      saveDraft.current = null;
      enqueueDraftSnapshot(snapshot, conversation.id);
    }, 450);
  }, [conversation.id, enqueueDraftSnapshot]);
  useEffect(() => () => {
    if (saveDraft.current) {
      clearTimeout(saveDraft.current);
      saveDraft.current = null;
    }
    enqueueDraftSnapshot(draftValue.current, conversation.id);
  }, [conversation.id, enqueueDraftSnapshot]);
  const notifyTyping = useCallback((value: string) => {
    if (value.trim() && Date.now() - lastTypingAt.current > 1800) {
      lastTypingAt.current = Date.now();
      api.post(`/messenger/conversations/${encodeURIComponent(conversation.id)}/typing`).catch(() => {});
    }
  }, [conversation.id]);
  const changeDraft = useCallback((value: string) => {
    draftValue.current = value;
    updateDraftFlags(value);
    setDraftRevision(previous => previous + 1);
    scheduleDraftSave(value);
  }, [scheduleDraftSave, updateDraftFlags]);
  const updateComposer = useCallback((value: string) => {
    changeDraft(value);
    notifyTyping(value);
  }, [changeDraft, notifyTyping]);
  const handleComposerChange = useCallback((value: string) => {
    draftValue.current = value;
    updateDraftFlags(value);
    scheduleDraftSave(value);
    notifyTyping(value);
  }, [notifyTyping, scheduleDraftSave, updateDraftFlags]);
  const beginReply = (message: Message) => {
    setReply(message);
    setContextMessage(null);
    setEmojiPickerOpen(false);
    requestAnimationFrame(() => composerInput.current?.focus());
  };
  const [copyToast, setCopyToast] = useState("");
  const copyToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressNextBubbleContextUntil = useRef(0);
  const entityHoldTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const entityLongPressHandled = useRef(false);
  const openMessageContext = (message: Message, event?: any) => {
    if (Date.now() < suppressNextBubbleContextUntil.current) return;
    const native = event?.nativeEvent || {};
    const pageX = Number(native.pageX ?? native.clientX) || windowWidth / 2;
    const pageY = Number(native.pageY ?? native.clientY) || windowHeight / 2;
    const setAnchor = (left: number, top: number, width: number, height: number) => {
      setContextAnchor({ left, top, width: Math.max(1, width), height: Math.max(1, height) });
      setContextMessage(message);
    };
    const target = messagePressables.current.get(message.id);
    if (target?.measureInWindow) {
      target.measureInWindow((left: number, top: number, width: number, height: number) => {
        if (Number.isFinite(top) && height > 1) setAnchor(left, top, width, height);
        else setAnchor(pageX, pageY - 24, 1, 48);
      });
    } else {
      setAnchor(pageX, pageY - 24, 1, 48);
    }
  };

  const syncQueuedMessages = async () => {
    if (syncingQueue.current || !userId || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
    syncingQueue.current = true;
    try {
      const pending = await getQueuedMessages(userId, conversation.id);
      for (const item of pending) {
        if (!item.retryable) continue;
        try {
          const sent = await messengerApi.send(conversation.id, item.payload);
          await removeQueuedMessage(userId, item.payload.client_id);
          setMessages(previous => mergeMessages(previous, [sent]));
          onMessageSent?.(sent);
          setQueuedIds(previous => previous.filter(id => id !== item.payload.client_id));
          setFailedIds(previous => previous.filter(id => id !== item.payload.client_id));
          clearFailedMessage(item.payload.client_id);
          delete retries.current[item.payload.client_id];
          onChanged();
        } catch (error: any) {
          const status = Number(error?.status);
          const retryable = !status || status === 408 || status === 429 || status >= 500;
          await saveQueuedMessage(userId, {
            ...item,
            retryable,
            ...(retryable ? { error: undefined } : { error: messengerErrorMessage(error, "L’envoi du message a échoué.") }),
          });
          if (retryable) {
            setFailedIds(previous => previous.filter(id => id !== item.payload.client_id));
            clearFailedMessage(item.payload.client_id);
            break;
          }
          setFailedIds(previous => previous.includes(item.payload.client_id) ? previous : [...previous, item.payload.client_id]);
          setFailedMessages(previous => ({ ...previous, [item.payload.client_id]: messengerErrorMessage(error, "L’envoi du message a échoué.") }));
          continue;
        }
      }
      const remaining = await getQueuedMessages(userId, conversation.id);
      const pendingIds = new Set(remaining.map(item => item.payload.client_id));
      setQueuedIds(previous => [...new Set([...previous.filter(id => pendingIds.has(id)), ...pendingIds])]);
      setMessages(previous => {
        const withPending = remaining.map(item => item.message);
        const merged = mergeMessages(previous, withPending);
        void saveCachedMessages(userId, conversation.id, merged);
        return merged;
      });
    } finally {
      syncingQueue.current = false;
    }
  };
  syncQueueRef.current = syncQueuedMessages;

  const loadMessages = async (q?: string, mode: "replace" | "merge" = "replace") => {
    const seed = !q && mode === "replace" ? getMemoryCachedMessages(userId, conversation.id) : null;
    let hasCachedHistory = Boolean((seed && seed.length > 0) || messages.length > 0 || (!q && conversation.last_message && !conversation.last_message.deleted));
    let held: Message[] = seed || [];
    if (!q && mode === "replace") {
      try {
        const [cached, queued] = await Promise.all([
          getCachedMessages(userId, conversation.id),
          getQueuedMessages(userId, conversation.id),
        ]);
        held = cached || held;
        if (cached?.length || queued.length) {
          const pending = queued.map(item => item.message);
          setMessages(previous => mergeMessages(cached || [], [...pending, ...previous.filter(message => message.id.startsWith("pending:") || Boolean(message.attachments?.length))]));
          setQueuedIds(queued.map(item => item.payload.client_id));
          const failed = queued.filter(item => item.error);
          setFailedIds(failed.map(item => item.payload.client_id));
          setFailedMessages(Object.fromEntries(failed.map(item => [item.payload.client_id, item.error || ""])));
          hasCachedHistory = true;
        }
      } catch {
        // Fall back to the network without clearing the in-memory history.
      }
    }
    if (!hasCachedHistory) setLoading(true);
    else setLoading(false);
    try {
      // Opening: confirm the whole history held, without ever shortening it.
      const result = !q && mode === "replace" && !focusMessageId
        ? await syncHistory(held, before => messengerApi.messages(conversation.id, before))
        : await messengerApi.messages(conversation.id, undefined, q);
      const resolved = new Set(result.items
        .filter(message => message.sender_id === userId)
        .map(message => message.client_id)
        .filter((id): id is string => Boolean(id)));
      for (const id of resolved) {
        await removeQueuedMessage(userId, id);
        delete retries.current[id];
      }
      const queued = q ? [] : await getQueuedMessages(userId, conversation.id);
      const base = q
        ? []
        : mode === "merge" || focusMessageId
          ? messages
          : messages.filter(message => message.id.startsWith("pending:"));
      const oldestRecent = result.items[0];
      const retained = mode === "merge" && !q
        ? base.filter(message => {
          if (message.id.startsWith("pending:")) return true;
          const expiresAt = message.expires_at ? Date.parse(message.expires_at) : Number.POSITIVE_INFINITY;
          if (message.deleted || expiresAt <= Date.now()) return false;
          if (!oldestRecent) return false;
          const messageTime = Date.parse(message.created_at);
          const oldestTime = Date.parse(oldestRecent.created_at);
          return messageTime < oldestTime || (messageTime === oldestTime && message.id < oldestRecent.id);
        })
        : base;
      const combined = mergeMessages(retained, [...result.items, ...queued.map(item => item.message)]);
      setMessages(combined);
      setQueuedIds(queued.map(item => item.payload.client_id));
      setFailedIds(previous => previous.filter(id => !resolved.has(id)));
      setFailedMessages(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => !resolved.has(id))));
      if (!q) {
        setMemoryCachedMessages(userId, conversation.id, combined);
        void saveCachedMessages(userId, conversation.id, combined);
      }
      setMore(result.has_more);
      setMessageError("");
      if (!q && queued.some(item => item.retryable)) void syncQueuedMessages();
    } catch (e: any) {
      if (!hasCachedHistory) setMessageError(e?.detail || "Impossible de charger l’historique.");
    }
    finally { setLoading(false); setInitialHistoryReady(true); }
  };
  const loadPinnedMessages = async () => {
    try {
      const result = await messengerApi.pinnedMessages(conversation.id);
      setPinnedMessages(result.items);
    } catch {
      setPinnedMessages([]);
    }
  };
  useEffect(() => {
    setMessages(initialCachedMessages);
    setLoading(initialCachedMessages.length === 0);
    setInitialHistoryReady(false);
    setMore(false);
    setPinnedMessages([]);
    messageLayoutY.current.clear();
    initialScrollPending.current = true;
    nearBottom.current = true;
    savedScrollPosition.current = null;
    pendingScrollRestore.current = null;
    positionRestoreStarted.current = false;
    lastScrollOffset.current = 0;
    loadMessages();
    loadPinnedMessages();
  // The thread belongs to a conversation and account; text is intentionally not a fetch dependency.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.id, userId]);
  useEffect(() => {
    let active = true;
    setScrollPositionReady(false);
    savedScrollPosition.current = null;
    pendingScrollRestore.current = null;
    positionRestoreStarted.current = false;
    void getConversationScrollPosition(userId, conversation.id).then(position => {
      if (!active) return;
      savedScrollPosition.current = position;
      setScrollPositionReady(true);
    }).catch(() => {
      if (!active) return;
      setScrollPositionReady(true);
    });
    return () => { active = false; };
  }, [userId, conversation.id]);
  useEffect(() => {
    void syncQueueRef.current();
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const onOnline = () => {
      void syncQueueRef.current();
      void loadMessages(undefined, "merge");
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.id, userId, version]);
  useEffect(() => {
    if (!queuedIds.length) return;
    const timer = setInterval(() => {
      void syncQueueRef.current();
    }, 4000);
    return () => clearInterval(timer);
  }, [queuedIds.length]);
  useEffect(() => {
    if (!focusMessageId) return;
    const requestKey = `${conversation.id}:${focusMessageId}`;
    if (focusedMessageRequest.current === requestKey) return;
    focusedMessageRequest.current = requestKey;
    focusPendingMessage.current = focusMessageId;
    nearBottom.current = false;
    initialScrollPending.current = false;
    setFocusedMessageId(focusMessageId);
    let active = true;
    messengerApi.message(conversation.id, focusMessageId)
      .then(message => { if (active) setMessages(previous => mergeMessages(previous, [message])); })
      .catch(() => {
        if (!active) return;
        setMessageError("Ce message est introuvable ou a expiré.");
        initialScrollPending.current = true;
        nearBottom.current = true;
        requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: false }));
      });
    return () => { active = false; };
  }, [conversation.id, focusMessageId]);
  useEffect(() => {
    if (lastVersion.current !== version) {
      lastVersion.current = version;
      loadMessages(undefined, "merge");
      loadPinnedMessages();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => {
      const now = Date.now();
      const elapsed = recordingElapsed.current.activeMs
        + (recordingPaused || !recordingElapsed.current.segmentStartedAt
          ? 0
          : now - recordingElapsed.current.segmentStartedAt);
      setRecordSeconds(Math.floor(elapsed / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [recording, recordingPaused]);
  useEffect(() => () => {
    voiceCaptureGeneration.current += 1;
    voiceHold.current.active = false;
    discardRecording.current = true;
    sendRecordingAfterStop.current = false;
    if (recorder.current && recorder.current.state !== "inactive") {
      try { recorder.current.stop(); } catch { /* Continue releasing the microphone and analyser. */ }
    }
    stopVoiceStream(streamRef.current);
    streamRef.current = null;
    audioContextRef.current?.close().catch(() => {});
  }, []);
  useEffect(() => () => {
    localVoiceUrls.current.forEach(url => URL.revokeObjectURL(url));
    localVoiceUrls.current.clear();
  }, []);
  const fetchOlder = async () => {
    const oldest = messages[0];
    if (!oldest || !more) return;
    try {
      const result = await messengerApi.messages(conversation.id, oldest.id);
      setMessages(prev => mergeMessages(prev, result.items)); setMore(result.has_more);
    } catch (e: any) { setMessageError(e?.detail || "Impossible de charger les anciens messages."); }
  };
  const jumpToMessage = async (messageId: string, missingMessage: string) => {
    pendingScrollRestore.current = null;
    initialScrollPending.current = false;
    nearBottom.current = false;
    focusPendingMessage.current = messageId;
    setFocusedMessageId(messageId);
    let loadedMessages = messages;
    let hasOlder = more;
    while (!loadedMessages.some(message => message.id === messageId) && hasOlder && loadedMessages.length) {
      const page = await messengerApi.messages(conversation.id, loadedMessages[0].id);
      if (!page.items.length) {
        hasOlder = false;
        break;
      }
      loadedMessages = mergeMessages(loadedMessages, page.items);
      hasOlder = page.has_more;
      setMessages(loadedMessages);
      setMore(hasOlder);
    }
    if (!loadedMessages.some(message => message.id === messageId)) {
      focusPendingMessage.current = null;
      setFocusedMessageId(null);
      setMessageError(missingMessage);
      return;
    }
    const y = messageLayoutY.current.get(messageId);
    if (y !== undefined) {
      focusPendingMessage.current = null;
      requestAnimationFrame(() => scroll.current?.scrollTo({ y: Math.max(0, y - 64), animated: true }));
      setTimeout(() => setFocusedMessageId(current => current === messageId ? null : current), 2400);
    }
  };
  const jumpToPinnedMessage = async (messageId: string) => {
    if (jumpingToPinned) return;
    setJumpingToPinned(true);
    try {
      await jumpToMessage(messageId, "Le message épinglé n’est plus disponible.");
    } catch (error: any) {
      setMessageError(error?.detail || "Impossible d’ouvrir le message épinglé.");
    } finally {
      setJumpingToPinned(false);
    }
  };
  const jumpToReplyMessage = async (messageId: string) => {
    try {
      await jumpToMessage(messageId, "Le message cité n’est plus disponible.");
    } catch (error: any) {
      setMessageError(error?.detail || "Impossible d’ouvrir le message cité.");
    }
  };
  const send = async (extra: Partial<{ attachments: Attachment[]; forwarded_from: string; text: string }> = {}) => {
    const content = (extra.text ?? draftValue.current).trim();
    if (!canSend || (!content && !extra.attachments?.length)) return;
    nearBottom.current = true;
    const client_id = makeId(), silentSend = silent;
    const optimistic: Message = {
      id: `pending:${client_id}`, client_id, conversation_id: conversation.id, sender_id: userId,
      sender_name: "Vous", text: content, created_at: new Date().toISOString(), deleted: false,
      attachments: extra.attachments || [], reactions: {}, pinned: false, read_by: [], reply_to: reply?.id,
      forwarded_from: extra.forwarded_from,
    };
    setMessages(prev => [...prev, optimistic]); changeDraft(""); setReply(null);
    const transmit = async () => messengerApi.send(conversation.id, {
      text: content, client_id, attachments: extra.attachments, reply_to: optimistic.reply_to,
      forwarded_from: extra.forwarded_from, silent: silentSend || undefined,
    });
    setSilent(false);
    retries.current[client_id] = transmit;
    const persistable = !extra.attachments?.some(file => file.view_once)
      && (extra.attachments || []).every(file => !file.local_url && !file.uploading);
    let queuePersistPromise: Promise<boolean> = Promise.resolve(false);
    if (persistable && userId) {
      const safeMessage = cacheableMessage({
        ...optimistic,
        offline_attachments: Boolean(extra.attachments?.length),
      }) || { ...optimistic, attachments: [], offline_attachments: true };
      const queued: QueuedMessage = {
        message: safeMessage,
        payload: {
          text: content,
          client_id,
          ...(extra.attachments?.length ? { attachments: extra.attachments.map(file => ({ id: file.id })) } : {}),
          ...(optimistic.reply_to ? { reply_to: optimistic.reply_to } : {}),
          ...(extra.forwarded_from ? { forwarded_from: extra.forwarded_from } : {}),
          ...(silentSend ? { silent: true } : {}),
        },
        queued_at: Date.now(),
        retryable: true,
      };
      setQueuedIds(previous => previous.includes(client_id) ? previous : [...previous, client_id]);
      queuePersistPromise = saveQueuedMessage(userId, queued).catch(() => false);
    }
    try {
      const sent = await transmit();
      setMessages(prev => {
        const next = prev.map(m => m.client_id === client_id ? sent : m);
        if (userId) void saveCachedMessages(userId, conversation.id, next);
        return next;
      });
        onMessageSent?.(sent);
      onChanged();
      delete retries.current[client_id];
      if (persistable && userId) {
        await queuePersistPromise;
        await removeQueuedMessage(userId, client_id);
      }
      setQueuedIds(previous => previous.filter(id => id !== client_id));
      setFailedIds(previous => previous.filter(id => id !== client_id));
      clearFailedMessage(client_id);
    } catch (error) {
      const status = Number((error as any)?.status);
      const retryable = !status || status === 408 || status === 429 || status >= 500;
      const queuePersisted = await queuePersistPromise;
      if (retryable && persistable && queuePersisted) {
        setQueuedIds(previous => previous.includes(client_id) ? previous : [...previous, client_id]);
        return;
      }
      setFailedIds(prev => prev.includes(client_id) ? prev : [...prev, client_id]);
      setFailedMessages(previous => ({
        ...previous,
        [client_id]: messengerErrorMessage(error, "L’envoi du message a échoué."),
      }));
      if (persistable && userId) {
        const saved = (await getQueuedMessages(userId, conversation.id)).find(item => item.payload.client_id === client_id);
        if (saved) await saveQueuedMessage(userId, {
          ...saved, retryable,
          error: messengerErrorMessage(error, "L’envoi du message a échoué."),
        });
      }
      if (persistable && !queuePersisted) {
        setFailedMessages(previous => ({
          ...previous,
          [client_id]: "Échec de l’envoi. La reprise après fermeture n’a pas pu être enregistrée sur cet appareil.",
        }));
      }
    }
  };
  const handleHistoryContentSizeChange = () => {
    if (!scrollPositionReady || loading) return;
    if (initialScrollPending.current) {
      scroll.current?.scrollToEnd({ animated: false });
      nearBottom.current = true;
      return;
    }
    if (!nearBottom.current) return;
    scroll.current?.scrollToEnd({ animated: true });
  };
  const handleHistoryScroll = (event: any) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    lastScrollOffset.current = Math.max(0, contentOffset.y);
    nearBottom.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 90;
    if (scrollSaveTimer.current) clearTimeout(scrollSaveTimer.current);
    scrollSaveTimer.current = setTimeout(() => {
      scrollSaveTimer.current = null;
      persistCurrentScrollPosition();
    }, 180);
  };
  const persistCurrentScrollPosition = () => {
    if (!userId) return;
    const position = nearBottom.current
      ? { offset: 0, at_bottom: true }
      : findConversationScrollAnchor(messageLayoutY.current, lastScrollOffset.current)
        || { offset: lastScrollOffset.current, at_bottom: false };
    void saveConversationScrollPosition(userId, conversation.id, position);
  };
  const restoreConversationScrollPosition = async (position: ConversationScrollPosition) => {
    if (position.at_bottom || !position.message_id) {
      pendingScrollRestore.current = null;
      nearBottom.current = true;
      scroll.current?.scrollToEnd({ animated: false });
      return;
    }

    nearBottom.current = false;
    let loadedMessages = messages;
    let hasOlder = more;
    while (!loadedMessages.some(message => message.id === position.message_id) && hasOlder && loadedMessages.length) {
      const page = await messengerApi.messages(conversation.id, loadedMessages[0].id);
      if (!page.items.length) {
        hasOlder = false;
        break;
      }
      loadedMessages = mergeMessages(loadedMessages, page.items);
      hasOlder = page.has_more;
      setMessages(loadedMessages);
      setMore(hasOlder);
    }
    if (!loadedMessages.some(message => message.id === position.message_id)) {
      pendingScrollRestore.current = null;
      nearBottom.current = true;
      scroll.current?.scrollToEnd({ animated: false });
      return;
    }

    pendingScrollRestore.current = position;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const y = getConversationScrollY(position, messageLayoutY.current);
    if (y !== null) {
      pendingScrollRestore.current = null;
      lastScrollOffset.current = y;
      scroll.current?.scrollTo({ y, animated: false });
      nearBottom.current = false;
    }
  };
  const resumeScrollPosition = useRef<() => void>(() => {});
  resumeScrollPosition.current = () => {
    if (!scrollPositionReady || loading) return;
    void getConversationScrollPosition(userId, conversation.id)
      .then(position => { if (position) return restoreConversationScrollPosition(position); })
      .catch(() => undefined);
  };
  useEffect(() => {
    const subscription = AppState.addEventListener("change", state => {
      if (state === "active") resumeScrollPosition.current();
    });
    if (Platform.OS === "web" && typeof document !== "undefined") {
      const onVisibilityChange = () => {
        if (document.visibilityState === "visible") resumeScrollPosition.current();
      };
      document.addEventListener("visibilitychange", onVisibilityChange);
      return () => {
        subscription.remove();
        document.removeEventListener("visibilitychange", onVisibilityChange);
      };
    }
    return () => subscription.remove();
  }, [conversation.id, userId]);
  useEffect(() => {
    if (!userId) return;
    return () => {
      if (scrollSaveTimer.current) clearTimeout(scrollSaveTimer.current);
      scrollSaveTimer.current = null;
      persistCurrentScrollPosition();
    };
  // Conversation and user identify the storage destination; the refs keep the latest scroll state.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, conversation.id]);
  useEffect(() => {
    if (!scrollPositionReady || !initialHistoryReady || loading || !initialScrollPending.current || focusMessageId) return;
    if (positionRestoreStarted.current) return;
    positionRestoreStarted.current = true;
    initialScrollPending.current = false;
    const saved = savedScrollPosition.current;
    if (!saved) {
      nearBottom.current = true;
      requestAnimationFrame(() => requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: false })));
      return;
    }
    void restoreConversationScrollPosition(saved).catch(() => {
      pendingScrollRestore.current = null;
      nearBottom.current = true;
      scroll.current?.scrollToEnd({ animated: false });
    });
  }, [scrollPositionReady, initialHistoryReady, loading, messages.length, more, conversation.id, focusMessageId]);
  const insertEmoji = useCallback((emoji: string) => {
    const current = draftValue.current;
    const sel = composerSelectionRef.current;
    const start = Math.max(0, Math.min(sel.start, current.length));
    const end = Math.max(start, Math.min(sel.end, current.length));
    const next = `${current.slice(0, start)}${emoji}${current.slice(end)}`;
    const cursor = start + emoji.length;
    composerSelectionRef.current = { start: cursor, end: cursor };
    updateComposer(next);
  }, []);
  const handleEmojiPick = useCallback((item: { emoji: string }) => {
    insertEmoji(item.emoji);
  }, [insertEmoji]);
  const deleteBackwardInComposer = useCallback(() => {
    const current = draftValue.current;
    if (!current.length) return;
    const sel = composerSelectionRef.current;
    const start = Math.max(0, Math.min(sel.start, current.length));
    const end = Math.max(start, Math.min(sel.end, current.length));
    if (end > start) {
      const next = `${current.slice(0, start)}${current.slice(end)}`;
      composerSelectionRef.current = { start, end: start };
      updateComposer(next);
      return;
    }
    const targetPos = start > 0 ? start : current.length;
    const before = current.slice(0, targetPos);
    if (!before.length) return;
    let trimmedBefore = "";
    if (typeof Intl !== "undefined" && typeof (Intl as any).Segmenter === "function") {
      const segments = Array.from(
        new (Intl as any).Segmenter("fr", { granularity: "grapheme" }).segment(before),
        (part: any) => String(part.segment),
      );
      segments.pop();
      trimmedBefore = segments.join("");
    } else {
      const chars = Array.from(before);
      chars.pop();
      trimmedBefore = chars.join("");
    }
    const next = `${trimmedBefore}${current.slice(targetPos)}`;
    composerSelectionRef.current = { start: trimmedBefore.length, end: trimmedBefore.length };
    updateComposer(next);
  }, []);
  useBackLayer(emojiPickerOpen, () => setEmojiPickerOpen(false));
  useBackLayer(!!contextMessage, () => setContextMessage(null));
  useBackLayer(headerMenuOpen, () => setHeaderMenuOpen(false));
  useBackLayer(searching, () => setSearching(false));
  useBackLayer(!!forwarding, () => setForwarding(null));
  useBackLayer(!!deletePromptMessage, () => setDeletePromptMessage(null));
  useBackLayer(sharingContact, () => setSharingContact(false));
  const toggleEmojiPicker = () => {
    if (emojiPickerOpen) {
      setEmojiPickerOpen(false);
      requestAnimationFrame(() => composerInput.current?.focus());
      return;
    }
    Keyboard.dismiss();
    composerInput.current?.blur();
    setPickerTab("emoji");
    setEmojiPickerOpen(true);
  };
  const toggleStickerPicker = () => {
    Keyboard.dismiss();
    composerInput.current?.blur();
    setPickerTab("stickers");
    setEmojiPickerOpen(true);
  };
  const retrySend = async (clientId: string) => {
    const stored = (await getQueuedMessages(userId, conversation.id)).find(item => item.payload.client_id === clientId);
    const retry = retries.current[clientId] || (stored
      ? () => messengerApi.send(conversation.id, stored.payload)
      : null);
    if (!retry) return;
    const pendingUrls = messages
      .find(message => message.client_id === clientId)?.attachments
      .map(file => file.local_url)
      .filter((url): url is string => Boolean(url)) || [];
    setFailedIds(prev => prev.filter(id => id !== clientId));
    clearFailedMessage(clientId);
    setMessages(previous => previous.map(message => message.client_id === clientId ? {
      ...message,
      attachments: message.attachments.map(file => file.local_url
        ? { ...file, uploading: true, upload_failed: false }
        : file),
    } : message));
    try {
      const sent = await retry();
      setMessages(prev => {
        const next = prev.map(m => m.client_id === clientId ? sent : m);
        void saveCachedMessages(userId, conversation.id, next);
        return next;
      });
      onMessageSent?.(sent);
      delete retries.current[clientId];
      await removeQueuedMessage(userId, clientId);
      setQueuedIds(previous => previous.filter(id => id !== clientId));
      clearFailedMessage(clientId);
      pendingUrls.forEach(url => {
        URL.revokeObjectURL(url);
        localVoiceUrls.current.delete(url);
      });
      onChanged();
    } catch (error) {
      setFailedIds(prev => prev.includes(clientId) ? prev : [...prev, clientId]);
      const status = Number((error as any)?.status);
      const retryable = !status || status === 408 || status === 429 || status >= 500;
      const failureMessage = messengerErrorMessage(error, "L’envoi du message a échoué.");
      setFailedMessages(previous => ({
        ...previous,
        [clientId]: failureMessage,
      }));
      if (stored) await saveQueuedMessage(userId, { ...stored, retryable, error: failureMessage });
      setMessages(previous => previous.map(message => message.client_id === clientId ? {
        ...message,
        attachments: message.attachments.map(file => file.local_url
          ? { ...file, uploading: false, upload_failed: true }
          : file),
      } : message));
    }
  };
  const action = async (message: Message, kind: string, body?: any) => {
    const root = `/messenger/conversations/${encodeURIComponent(conversation.id)}/messages/${encodeURIComponent(message.id)}`;
    try {
      let updated: Message | undefined;
      if (kind === "edit") updated = await messengerApiPatch(root, body);
      if (kind === "delete") await fetchAction(`${root}?scope=${body?.scope === "me" ? "me" : "everyone"}`, "DELETE");
      if (kind === "reaction") updated = await fetchAction(`${root}/reaction`, "POST", body);
      if (kind === "pin") updated = await fetchAction(`${root}/pin`, "POST");
       if (kind === "edit" && updated) setMessages(prev => prev.map(m => m.id === message.id ? updated! : m));
       else if (kind === "delete") {
         setMessages(prev => prev.filter(m => m.id !== message.id));
         setPinnedMessages(prev => prev.filter(item => item.id !== message.id));
       }
      else if (updated) setMessages(prev => prev.map(m => m.id === message.id ? updated! : m));
       if (kind === "pin" && updated) {
         setPinnedMessages(previous => [
           ...previous.filter(item => item.id !== updated!.id),
           ...(updated!.pinned ? [updated!] : []),
         ].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()));
       }
      setContextMessage(null);
      setDeletePromptMessage(null);
      return true;
    } catch (e: any) { if (typeof window !== "undefined") window.alert(e?.detail || "Action impossible."); return false; }
  };
  const copyMessage = async (message: Message) => {
    const text = message.text || message.attachments?.map(file => file.name).filter(Boolean).join("\n") || "";
    if (!text) return;
    try { await Clipboard.setStringAsync(text); setContextMessage(null); }
    catch { if (typeof window !== "undefined") window.alert("Copie du message impossible."); }
  };
  const copyMessageLink = async (message: Message) => {
    const origin = typeof window !== "undefined" ? window.location.origin : "https://spiloveure.org";
    const url = `${origin}/messenger?conversation=${encodeURIComponent(conversation.id)}&message=${encodeURIComponent(message.id)}`;
    try { await Clipboard.setStringAsync(url); setContextMessage(null); }
    catch { if (typeof window !== "undefined") window.alert("Copie du lien impossible."); }
  };
  const saveMessageMedia = async (message: Message) => {
    if (Platform.OS !== "web" || typeof document === "undefined") {
      if (typeof window !== "undefined") window.alert("Enregistrement direct disponible depuis la version web.");
      return;
    }
    const files = (message.attachments || []).filter(file => !file.view_once);
    try {
      for (const file of files) {
        const url = await protectedFileUrl(file.id, {
          download: true, scope: mediaScope, mime: file.mime, name: file.name, userId,
        });
        const link = document.createElement("a");
        link.href = url;
        link.download = file.name || `spiloveure-${file.id}`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        if (url.startsWith("blob:")) window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
      setContextMessage(null);
    } catch (e: any) {
      if (typeof window !== "undefined") window.alert(e?.message || "Enregistrement du média impossible.");
    }
  };
  const messengerApiPatch = async (path: string, body: any) => {
    return api.patch<Message>(path, body);
  };
  const fetchAction = async (path: string, method: string, body?: any) => {
    if (method === "DELETE") return api.delete(path);
    return api.post<Message>(path, body);
  };
  const openAttachment = async (file: Attachment, loadedUrl?: string) => {
    try {
      await openProtectedAttachment(file, setAttachmentPreview, loadedUrl, mediaScope, userId);
    } catch (e: any) { if (typeof window !== "undefined") window.alert(e.message); }
  };
  const openSticker = async (file: Attachment, messageId: string) => {
    try {
      const url = await protectedFileUrl(file.id, {
        scope: mediaScope, mime: file.mime, name: file.name, userId,
      });
      setAttachmentPreview({
        url, mime: file.mime, name: file.name, fileId: file.id,
        releaseUrl: url.startsWith("blob:"),
        sticker: { conversationId: conversation.id, messageId },
      });
    } catch (e: any) { if (typeof window !== "undefined") window.alert(e?.message || "Impossible d’ouvrir ce sticker."); }
  };
  const savePreviewSticker = async () => {
    const preview = attachmentPreview;
    if (!preview?.sticker || !preview.fileId) throw new Error("Ce sticker n’est plus disponible.");
    const saved = await messengerApi.saveSticker(
      preview.sticker.conversationId, preview.sticker.messageId, preview.fileId,
    );
    setSavedStickers(current => [saved, ...current.filter(file => file.id !== saved.id)]);
  };
  const removePreviewSticker = async () => {
    if (!attachmentPreview?.fileId) return;
    const id = attachmentPreview.fileId;
    await messengerApi.removeSticker(id);
    setSavedStickers(current => current.filter(file => file.id !== id));
  };
  const addPreviewStickerToPack = async () => {
    const preview = attachmentPreview;
    if (!preview?.sticker || !preview.fileId) throw new Error("Ce sticker n’est plus disponible.");
    const added = await messengerApi.addStickerToPack(
      preview.sticker.conversationId, preview.sticker.messageId, preview.fileId,
    );
    setPackStickers(current => [added, ...current.filter(file => file.id !== added.id)]);
  };
  const removePreviewStickerFromPack = async () => {
    if (!attachmentPreview?.fileId) return;
    const id = attachmentPreview.fileId;
    await messengerApi.removeStickerFromPack(id);
    setPackStickers(current => current.filter(file => file.id !== id));
  };
  const editPreviewSticker = async () => {
    const preview = attachmentPreview;
    if (!preview?.sticker || !preview.url || typeof File === "undefined") return;
    const blob = await (await fetch(preview.url)).blob();
    const originalName = preview.name.replace(/^sticker-/i, "");
    const editedFile = normalizeMediaFile(new File([blob], `sticker-${originalName || "modifie.webp"}`, {
      type: blob.type || preview.mime, lastModified: Date.now(),
    }));
    setPendingStickerCreation(true);
    setPendingMedia([editedFile]);
    if (preview.releaseUrl) URL.revokeObjectURL(preview.url);
    setAttachmentPreview(null);
  };
  const selectSticker = async (file: Attachment) => {
    setEmojiPickerOpen(false);
    try {
      const attachment = file.id.startsWith("pack-") || savedStickers.some(saved => saved.id === file.id) || packStickers.some(saved => saved.id === file.id)
        ? await messengerApi.copySticker(conversation.id, file.id)
        : file;
      await send({ attachments: [attachment], text: "" });
    } catch (error: any) {
      if (typeof window !== "undefined") window.alert(error?.detail || error?.message || "Impossible d’envoyer ce sticker.");
    }
  };
  const attachFile = (accept = "image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.zip,.txt") => {
    if (!canSend || typeof document === "undefined") return;
    const input = document.createElement("input"); input.type = "file"; input.multiple = true;
    input.accept = accept;
    input.onchange = async () => {
      try {
        const files = Array.from(input.files || []).map(normalizeMediaFile);
        if (!files.length) return;
        validateChatFiles(files);
        setPendingStickerCreation(false);
        setPendingMedia(files);
      } catch (e: any) { window.alert(e?.detail || e.message || "Envoi du fichier impossible."); }
    };
    input.click();
  };
  const shareCurrentLocation = () => {
    setComposerActionsOpen(false);
    if (!canSend || typeof navigator === "undefined" || !navigator.geolocation) {
      if (typeof window !== "undefined") window.alert("La localisation n’est pas disponible sur cet appareil.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      position => {
        const latitude = position.coords.latitude;
        const longitude = position.coords.longitude;
        void send({ text: `Localisation : https://maps.google.com/?q=${latitude},${longitude}` });
      },
      error => {
        const message = error.code === error.PERMISSION_DENIED
          ? "Autorisez l’accès à votre position pour la partager."
          : error.code === error.TIMEOUT
            ? "La récupération de votre position a pris trop de temps."
            : "Impossible de récupérer votre position.";
        if (typeof window !== "undefined") window.alert(message);
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 },
    );
  };
  const handleCameraCapture = (rawFile: File) => {
    try {
      const normalized = normalizeMediaFile(rawFile);
      validateChatFiles([normalized]);
      setPendingStickerCreation(false);
      setPendingMedia([normalized]);
    } catch (e: any) {
      if (typeof window !== "undefined") window.alert(e?.detail || e.message || "Capture caméra impossible.");
    }
  };
  const createSticker = () => {
    if (!canSend || typeof document === "undefined") return;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/png,image/jpeg,image/webp,image/gif,video/*";
    input.onchange = () => {
      try {
        const selected = input.files?.[0];
        if (!selected) return;
        const file = normalizeMediaFile(selected);
        validateChatFiles([file]);
        if (file.type.startsWith("video/")) {
          setStickerVideo(file); setEmojiPickerOpen(false); return;
        }
        setPendingStickerCreation(true);
        setPendingMedia([file]);
        setEmojiPickerOpen(false);
      } catch (e: any) {
        window.alert(e?.detail || e.message || "Impossible de créer le sticker.");
      }
    };
    input.click();
  };
  const sendSelectedMedia = async (files: File[], caption: string, viewOnce = false) => {
    const filesToSend = pendingStickerCreation
      ? files.map(file => file.name.startsWith("sticker-") ? file : new File(
        [file], `sticker-${file.name}`, { type: file.type, lastModified: file.lastModified },
      ))
      : files;
    validateChatFiles(filesToSend);
    const attached: Attachment[] = [];
    const sendAsViewOnce = !pendingStickerCreation && Boolean(viewOnce);
    for (const file of filesToSend) {
      attached.push(await messengerApi.file(conversation.id, file, undefined, sendAsViewOnce, pendingStickerCreation, mediaScope, userId));
    }
    await send({ attachments: attached, text: pendingStickerCreation ? "" : caption });
    setPendingMedia(null);
    setPendingStickerCreation(false);
  };
  const sendVoiceBlob = async (blob: Blob, durationSeconds: number, viewOnce: boolean) => {
    const client_id = makeId();
    try {
      const mime = blob.type || "audio/webm";
      const extension = mime.includes("ogg") ? ".ogg" : mime.includes("mp4") ? ".m4a" : mime.includes("mpeg") ? ".mp3" : ".webm";
      const file = new File([blob], `message-vocal-${Date.now()}${extension}`, { type: mime });
      const localUrl = URL.createObjectURL(blob);
      localVoiceUrls.current.add(localUrl);
      const localAttachment: Attachment = {
        id: `pending:${client_id}`, name: file.name, mime, size: file.size, url: localUrl,
        duration_seconds: durationSeconds, view_once: viewOnce, local_url: localUrl, uploading: true,
      };
      const silentSend = silent;
      const replyTo = reply?.id;
      const optimistic: Message = {
        id: `pending:${client_id}`, client_id, conversation_id: conversation.id, sender_id: userId,
        sender_name: "Vous", text: "", created_at: new Date().toISOString(), deleted: false,
        attachments: [localAttachment], reactions: {}, pinned: false, read_by: [], reply_to: replyTo,
      };
      nearBottom.current = true;
      setMessages(previous => [...previous, optimistic]);
      setReply(null);
      changeDraft("");
      setSilent(false);

      let uploaded: Attachment | null = null;
      const transmit = async () => {
        if (!uploaded) uploaded = await messengerApi.file(conversation.id, file, durationSeconds, viewOnce, false, mediaScope, userId);
        if (!viewOnce && userId) {
          const safeMessage = cacheableMessage({ ...optimistic, offline_attachments: true });
          if (safeMessage) {
            setQueuedIds(previous => previous.includes(client_id) ? previous : [...previous, client_id]);
            await saveQueuedMessage(userId, {
              message: safeMessage,
              payload: {
                text: "",
                client_id,
                attachments: [{ id: uploaded.id }],
                ...(replyTo ? { reply_to: replyTo } : {}),
                ...(silentSend ? { silent: true } : {}),
              },
              queued_at: Date.now(),
              retryable: true,
            });
          }
        }
        return messengerApi.send(conversation.id, {
          text: "", client_id, attachments: [uploaded], reply_to: replyTo,
          silent: silentSend || undefined,
        });
      };
      retries.current[client_id] = transmit;
      try {
        const sent = await transmit();
        setMessages(previous => {
          const next = previous.map(message => message.client_id === client_id ? sent : message);
          if (userId) void saveCachedMessages(userId, conversation.id, next);
          return next;
        });
      onMessageSent?.(sent);
        setFailedIds(previous => previous.filter(id => id !== client_id));
        delete retries.current[client_id];
        if (!viewOnce && userId) await removeQueuedMessage(userId, client_id);
        setQueuedIds(previous => previous.filter(id => id !== client_id));
        localVoiceUrls.current.delete(localUrl);
        URL.revokeObjectURL(localUrl);
        setVoiceSending(false);
        onChanged();
      } catch (error) {
        setVoiceSending(false);
        setFailedIds(previous => previous.includes(client_id) ? previous : [...previous, client_id]);
        const status = Number((error as any)?.status);
        const retryable = !status || status === 408 || status === 429 || status >= 500;
        const failureMessage = messengerErrorMessage(error, "L’envoi du vocal a échoué.");
        setFailedMessages(previous => ({
          ...previous,
          [client_id]: failureMessage,
        }));
        if (uploaded && !viewOnce && userId) {
          const saved = (await getQueuedMessages(userId, conversation.id)).find(item => item.payload.client_id === client_id);
          if (saved) await saveQueuedMessage(userId, { ...saved, retryable, error: failureMessage });
        }
        setMessages(previous => previous.map(message => message.client_id === client_id ? {
          ...message,
          attachments: message.attachments.map(item => item.local_url === localUrl
            ? { ...item, uploading: false, upload_failed: true }
            : item),
        } : message));
      }
    } catch (e: any) {
      setVoiceSending(false);
      if (typeof window !== "undefined") window.alert(e?.detail || e?.message || "Envoi vocal impossible.");
    }
  };
  sendVoiceRef.current = sendVoiceBlob;
  const releaseVoiceResources = () => {
    stopVoiceStream(streamRef.current);
    streamRef.current = null;
    analyserRef.current = null;
    const context = audioContextRef.current;
    audioContextRef.current = null;
    if (context && context.state !== "closed") void context.close().catch(() => {});
  };
  const resetVoiceButtonPosition = () => {
    voiceButtonTranslateY.stopAnimation();
    Animated.spring(voiceButtonTranslateY, {
      toValue: 0, damping: 16, stiffness: 220, mass: 0.7, useNativeDriver: false,
    }).start();
  };
  const cancelVoiceRecording = () => {
    voiceCaptureGeneration.current += 1;
    voiceHold.current.active = false;
    voiceHold.current.started = false;
    voiceHold.current.locked = false;
    resetVoiceButtonPosition();
    setRecordingLocked(false);
    discardRecording.current = true;
    sendRecordingAfterStop.current = false;
    if (recorder.current?.state !== "inactive") {
      try { recorder.current?.stop(); } catch { /* Track cleanup still runs if stop fails. */ }
    }
    releaseVoiceResources();
    recordingElapsed.current = { activeMs: 0, segmentStartedAt: 0 };
    recordingViewOnceRef.current = false;
    setRecording(false);
    setRecordingPaused(false);
    setRecordingViewOnce(false);
    setRecordSeconds(0);
    setVoiceStarting(false);
  };
  const toggleVoicePause = () => {
    const rec = recorder.current;
    const now = Date.now();
    if (!rec) return;
    if (rec.state === "recording") {
      recordingElapsed.current.activeMs += Math.max(0, now - recordingElapsed.current.segmentStartedAt);
      recordingElapsed.current.segmentStartedAt = 0;
      rec.pause();
      setRecordingPaused(true);
    } else if (rec.state === "paused") {
      recordingElapsed.current.segmentStartedAt = now;
      rec.resume();
      setRecordingPaused(false);
    }
  };
  const sendVoiceRecording = () => {
    resetVoiceButtonPosition();
    const rec = recorder.current;
    if (!rec || rec.state === "inactive") return;
    voiceHold.current.active = false;
    sendRecordingAfterStop.current = true;
    setVoiceSending(true);
    try {
      rec.stop();
    } catch (error) {
      sendRecordingAfterStop.current = false;
      setVoiceSending(false);
      if (typeof window !== "undefined") {
        window.alert(`Impossible de finaliser le vocal : ${voiceRecordingErrorMessage(error)}`);
      }
      return;
    }
    setRecording(false);
    setRecordingLocked(false);
    setRecordingPaused(false);
  };
  const toggleRecordingViewOnce = () => {
    const next = !recordingViewOnceRef.current;
    recordingViewOnceRef.current = next;
    setRecordingViewOnce(next);
  };
  const resetFailedVoiceStart = () => {
    voiceHold.current.active = false;
    voiceHold.current.started = false;
    voiceHold.current.locked = false;
    setRecordingLocked(false);
    setRecording(false);
    setVoiceStarting(false);
    resetVoiceButtonPosition();
  };
  const voice = async () => {
    if (!canSend) {
      resetFailedVoiceStart();
      return;
    }
    if (recording || voiceSending) {
      setVoiceStarting(false);
      return;
    }
    if (Platform.OS === "web" && typeof window !== "undefined" && (window as any).isSecureContext === false) {
      resetFailedVoiceStart();
      window.alert("Le microphone nécessite une connexion sécurisée HTTPS. Ouvrez le Chat depuis son adresse sécurisée puis réessayez.");
      return;
    }
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      resetFailedVoiceStart();
      if (typeof window !== "undefined") window.alert("L’enregistrement vocal n’est pas disponible sur ce navigateur.");
      return;
    }
    const captureGeneration = voiceCaptureGeneration.current;
    try {
      const capture = await openVoiceCapture(navigator.mediaDevices, MediaRecorder);
      const { stream, recorder: rec, chunks, mimeType } = capture;
      if (captureGeneration !== voiceCaptureGeneration.current) {
        stopVoiceStream(stream);
        return;
      }
      streamRef.current = stream;
      discardRecording.current = false;
      sendRecordingAfterStop.current = false;
      recordingViewOnceRef.current = false;
      setRecordingViewOnce(false);
      setRecordingPaused(false);
      try {
        const AudioContextCtor = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioContextCtor) {
          const context = new AudioContextCtor();
          const analyser = context.createAnalyser();
          analyser.fftSize = 256;
          context.createMediaStreamSource(stream).connect(analyser);
          audioContextRef.current = context;
          analyserRef.current = analyser;
          if (context.state === "suspended") void context.resume().catch(() => {});
        }
      } catch {
        analyserRef.current = null;
      }
      rec.onstop = () => {
        const elapsed = recordingElapsed.current.activeMs
          + (recordingElapsed.current.segmentStartedAt
            ? Date.now() - recordingElapsed.current.segmentStartedAt
            : 0);
        const durationSeconds = Math.max(0.1, elapsed / 1000);
        recordingElapsed.current = { activeMs: 0, segmentStartedAt: 0 };
        setRecording(false);
        setRecordingLocked(false);
        setRecordingPaused(false);
        resetVoiceButtonPosition();
        if (!discardRecording.current && sendRecordingAfterStop.current) {
          sendRecordingAfterStop.current = false;
          const blob = voiceRecordingBlob(chunks, rec.mimeType || mimeType || "");
          if (blob.size) void sendVoiceRef.current(blob, durationSeconds, recordingViewOnceRef.current);
          else {
            setVoiceSending(false);
            if (typeof window !== "undefined") window.alert("Aucun son n’a été enregistré. Réessayez.");
          }
        }
        releaseVoiceResources();
        recorder.current = null;
        recordingViewOnceRef.current = false;
        setRecordingViewOnce(false);
      };
      recorder.current = rec;
      recordingElapsed.current = { activeMs: 0, segmentStartedAt: Date.now() };
      setRecordSeconds(0);
      setRecordingLocked(voiceHold.current.locked);
      setVoiceStarting(false);
      setRecording(true);
      rec.start(100);
    } catch (error) {
      if (captureGeneration !== voiceCaptureGeneration.current) return;
      discardRecording.current = true;
      sendRecordingAfterStop.current = false;
      resetFailedVoiceStart();
      if (recorder.current && recorder.current.state !== "inactive") {
        try { recorder.current.stop(); } catch { /* Release the microphone even if the recorder cannot stop. */ }
      }
      releaseVoiceResources();
      recorder.current = null;
      if (typeof window !== "undefined") window.alert(voiceRecordingErrorMessage(error));
    }
  };
  const startVoiceHold = () => {
    if (recording || voiceSending || voiceStarting) return;
    const hold = voiceHold.current;
    hold.active = true;
    hold.started = false;
    hold.locked = false;
    voiceButtonTranslateY.stopAnimation();
    voiceButtonTranslateY.setValue(0);
  };
  const moveVoiceHold = (deltaY: number) => {
    const hold = voiceHold.current;
    if (!hold.active || hold.started || hold.locked || !Number.isFinite(deltaY)) return;
    const movement = voiceHoldMovement(0, deltaY);
    voiceButtonTranslateY.setValue(movement.translateY);
    if (!movement.reachedLock) return;
    hold.started = true;
    hold.locked = true;
    setRecordingLocked(true);
    setVoiceStarting(true);
    void voice();
  };
  const finishVoiceHold = () => {
    const hold = voiceHold.current;
    if (!hold.active) return;
    hold.active = false;
    if (!hold.started && !hold.locked) resetVoiceButtonPosition();
  };
  voiceHoldCallbacks.current = {
    start: startVoiceHold,
    move: moveVoiceHold,
    finish: finishVoiceHold,
  };
  const voiceHoldResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onStartShouldSetPanResponderCapture: () => true,
    onMoveShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponderCapture: () => true,
    onPanResponderGrant: () => voiceHoldCallbacks.current.start(),
    onPanResponderMove: (_event, gesture) => voiceHoldCallbacks.current.move(gesture.dy),
    onPanResponderRelease: () => voiceHoldCallbacks.current.finish(),
    onPanResponderTerminate: () => voiceHoldCallbacks.current.finish(),
    onPanResponderTerminationRequest: () => false,
    onShouldBlockNativeResponder: () => true,
  }), []);
  const forward = async (target: Conversation) => {
    if (!forwarding) return;
    try {
      const attachments: Attachment[] = [];
      for (const source of forwarding.attachments || []) {
        if (source.view_once) throw new Error("Les messages vocaux à écoute unique ne peuvent pas être transférés.");
        const protectedUrl = await protectedFileUrl(source.id, {
          scope: mediaScope, mime: source.mime, name: source.name, userId,
        });
        try {
          const response = await fetch(protectedUrl);
          if (!response.ok) throw new Error("Téléchargement de la pièce jointe impossible.");
          const blob = await response.blob();
          const file = new File([blob], source.name || `fichier-${source.id}`, { type: source.mime || blob.type });
          attachments.push(await messengerApi.file(target.id, file, source.duration_seconds, false, false, cacheScopeForConversation(target.kind), userId));
        } finally {
          if (protectedUrl.startsWith("blob:")) URL.revokeObjectURL(protectedUrl);
        }
      }
      const sent = await messengerApi.send(target.id, { text: forwarding.text, client_id: makeId(), attachments, forwarded_from: forwarding.id });
      onMessageSent?.(sent);
      setForwarding(null);
      onChanged();
    }
    catch (e: any) { window.alert(e?.detail || "Transfert impossible."); }
  };
  const openContactShare = async () => {
    setSharingContact(true); setContactsLoading(true);
    try {
      const state = await api.get<ContactState>("/messenger/contacts");
      setShareContacts(state.contacts || []);
    } catch (e: any) {
      setShareContacts([]);
      if (typeof window !== "undefined") window.alert(e?.detail || "Impossible de charger les contacts.");
    } finally { setContactsLoading(false); }
  };
  const shareContact = async (person: Person) => {
    if (!canSend) return;
    try {
      const message = await messengerApi.send(conversation.id, {
        text: `Contact SPILOVEURE : SPV@${person.username}\n${chatProfileUrl(person.username)}`,
        client_id: makeId(),
      });
      setMessages(previous => mergeMessages(previous, [message]));
      setSharingContact(false);
      onMessageSent?.(message);
      onChanged();
    } catch (e: any) { if (typeof window !== "undefined") window.alert(e?.detail || "Partage du contact impossible."); }
  };
  const showCopyToast = (label: string) => {
    setCopyToast(label);
    if (copyToastTimer.current) clearTimeout(copyToastTimer.current);
    copyToastTimer.current = setTimeout(() => setCopyToast(""), 2200);
  };
  const copyEntityValue = async (value: string, label: string) => {
    suppressNextBubbleContextUntil.current = Date.now() + 750;
    try {
      await Clipboard.setStringAsync(value);
      showCopyToast(label);
    } catch {
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(value);
          showCopyToast(label);
          return;
        }
      } catch { /* ignore */ }
      if (typeof window !== "undefined") window.alert("Copie impossible.");
    }
  };
  const openUrl = (url: string) => {
    suppressNextBubbleContextUntil.current = Date.now() + 450;
    if (/^(mailto:|tel:)/i.test(url)) {
      if (Platform.OS === "web" && typeof window !== "undefined") {
        window.location.href = url;
        return;
      }
      Linking.openURL(url).catch(() => {});
      return;
    }
    if (Platform.OS === "web" && typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
    else Linking.openURL(url).catch(() => {});
  };
  const startEntityHold = (value: string, label: string) => {
    if (entityHoldTimer.current) clearTimeout(entityHoldTimer.current);
    entityLongPressHandled.current = false;
    entityHoldTimer.current = setTimeout(() => {
      entityLongPressHandled.current = true;
      void copyEntityValue(value, label);
    }, 360);
  };
  const cancelEntityHold = () => {
    if (entityHoldTimer.current) {
      clearTimeout(entityHoldTimer.current);
      entityHoldTimer.current = null;
    }
  };
  const renderText = (content: string) => parseMessageEntities(content).map((entity, index) => {
    if (entity.kind === "url") {
      return <Text key={`${index}-${entity.value}`} style={styles.linkText} onPress={event => { event.stopPropagation?.(); openUrl(entity.href); }}>{entity.value}</Text>;
    }
    if (entity.kind === "handle") {
      return <Text key={`${index}-${entity.value}`} style={styles.linkText} onPress={event => { event.stopPropagation?.(); suppressNextBubbleContextUntil.current = Date.now() + 450; onOpenUsername?.(entity.username); }}>{entity.value}</Text>;
    }
    if (entity.kind === "email" || entity.kind === "phone") {
      const copyValue = entity.kind === "phone" ? entity.copyValue : entity.value;
      const toastLabel = entity.kind === "phone" ? "Numéro copié" : "E-mail copié";
      const webProps = Platform.OS === "web" ? {
        onTouchStart: () => startEntityHold(copyValue, toastLabel),
        onTouchMove: cancelEntityHold,
        onTouchEnd: cancelEntityHold,
        onTouchCancel: cancelEntityHold,
        onContextMenu: (event: any) => {
          event.preventDefault?.();
          event.stopPropagation?.();
          cancelEntityHold();
          entityLongPressHandled.current = true;
          void copyEntityValue(copyValue, toastLabel);
        },
      } : {};
      return <Text
        key={`${index}-${entity.value}`}
        style={styles.linkText}
        onPress={event => {
          event.stopPropagation?.();
          cancelEntityHold();
          if (entityLongPressHandled.current) {
            entityLongPressHandled.current = false;
            return;
          }
          if (entity.kind === "phone") {
            onLookupPhone?.(entity.copyValue);
          } else {
            openUrl(entity.href);
          }
        }}
        onLongPress={event => {
          event.stopPropagation?.();
          cancelEntityHold();
          entityLongPressHandled.current = true;
          void copyEntityValue(copyValue, toastLabel);
        }}
        {...(webProps as any)}
      >{entity.value}</Text>;
    }
    return <Text key={`${index}-${entity.value}`}>{entity.value}</Text>;
  });
  const otherPerson = conversation.member_profiles.find(person => person.id !== userId);
  const ownPhoto = conversation.member_profiles.find(person => person.id === userId)?.avatar;
  const otherPhoto = (conversation.is_saved
    ? ownPhoto
    : otherPerson?.avatar) || conversation.photo;
  const isChannelAdmin = conversation.admins.includes(userId) || conversation.owner_id === userId;
  const canSend = conversation.kind !== "channel" || isChannelAdmin;
  const darkMode = visualSettings.appearance === "dark";
  const chatSurface = darkMode ? "#111827" : "transparent";
  const ownBubbleColor = getMessageBubbleColor(visualSettings.message_color);
  const mediaMaxWidth = Math.max(1, Math.min(240, Math.floor(windowWidth * 0.64)));
  const textScale = Math.min(22 / 16, Math.max(1, Number(visualSettings.font_scale) || 1));
  const presence = conversation.is_saved
    ? "Votre espace privé"
    : otherPerson?.online
      ? "En ligne"
      : otherPerson?.last_seen
        ? formatLastSeen(otherPerson.last_seen)
        : conversation.kind === "private"
          ? "Membre SPILOVEURE"
          : `${conversation.member_profiles.length} membres`;
  const pinnedMessage = pinnedMessages[0];
  const pinnedMessagePreview = getMessagePreview(pinnedMessage).label || "Message épinglé";

  return (
    <View
      style={[styles.thread, { backgroundColor: darkMode ? "#111827" : "#b9e3d9" }]}
    >
      {!darkMode && <ChatWallpaper wallpaper={visualSettings.wallpaper} />}
      <View style={[styles.threadHead, darkMode && styles.threadHeadDark]}>
        <TouchableOpacity onPress={onBack} style={[styles.backButton, darkMode && styles.headerControlDark]} accessibilityLabel="Retour aux conversations" testID="messenger-back"><Ionicons name="arrow-back" size={22} color={blue} /></TouchableOpacity>
        <View style={[styles.identityPill, darkMode && styles.headerPillDark]}>
          <TouchableOpacity onPress={() => conversation.is_saved ? onDetails() : hasActiveStatus ? onOpenStatus?.() : otherPhoto ? onViewPhoto(otherPhoto, conversation.title) : onDetails()} style={[styles.avatar, conversation.is_saved && styles.savedAvatar, hasActiveStatus && styles.avatarStoryRing]} accessibilityRole="button" accessibilityLabel={hasActiveStatus ? `Voir le statut de ${conversation.title}` : conversation.is_saved ? "Messages enregistrés" : otherPhoto ? `Afficher la photo de ${conversation.title}` : `Détails de ${conversation.title}`} testID="messenger-thread-avatar">
            {conversation.is_saved ? <Ionicons name="bookmark" size={20} color="#fff" /> : otherPhoto ? <Image source={{ uri: otherPhoto }} style={[styles.avatarPhoto, hasActiveStatus && styles.avatarPhotoStory]} /> : <Text style={styles.avatarText}>{conversation.title.slice(0, 1).toUpperCase()}</Text>}
          </TouchableOpacity>
          <TouchableOpacity onPress={onDetails} style={styles.identityText} activeOpacity={0.75} accessibilityRole="button">
            <Text style={[styles.name, darkMode && styles.nameDark]} numberOfLines={1} testID="messenger-thread-title">{conversation.title}</Text><Text style={[styles.presence, darkMode && styles.presenceDark, typing && styles.typing]}>{typing ? `${typing.username || "Quelqu’un"} écrit…` : presence}</Text>
          </TouchableOpacity>
        </View>
        <View style={[styles.headerActionPill, darkMode && styles.headerControlDark]}>
          <TouchableOpacity style={styles.headerAction} onPress={() => setSearching(v => !v)} accessibilityLabel="Rechercher dans la discussion" testID="messenger-thread-search"><Ionicons name="search" size={21} color={blue} /></TouchableOpacity>
          <TouchableOpacity style={styles.headerAction} onPress={() => setHeaderMenuOpen(true)} accessibilityLabel="Plus d’options" testID="messenger-header-more"><Ionicons name="ellipsis-vertical" size={20} color={blue} /></TouchableOpacity>
        </View>
      </View>
      {searching && <View style={[styles.searchRow, { backgroundColor: chatSurface }]}><TextInput value={historyQuery} onChangeText={setHistoryQuery} placeholder="Rechercher dans l’historique" style={styles.searchInput} onSubmitEditing={() => loadMessages(historyQuery)} /><TouchableOpacity onPress={() => loadMessages(historyQuery)}><Ionicons name="search" size={20} color={blue} /></TouchableOpacity></View>}
      {pinnedMessage && <TouchableOpacity
        style={[styles.pinnedMessageBanner, darkMode && styles.pinnedMessageBannerDark]}
        onPress={() => void jumpToPinnedMessage(pinnedMessage.id)}
        disabled={jumpingToPinned}
        accessibilityRole="button"
        accessibilityLabel={`Aller au message épinglé : ${pinnedMessagePreview}`}
        testID="messenger-pinned-message-banner"
      >
        <Ionicons name="pin" size={19} color={blue} />
        <View style={styles.pinnedMessageCopy}>
          <Text style={styles.pinnedMessageLabel}>Message épinglé{pinnedMessages.length > 1 ? ` · ${pinnedMessages.length}` : ""}</Text>
          <Text numberOfLines={1} style={[styles.pinnedMessageText, darkMode && styles.pinnedMessageTextDark]}>{pinnedMessagePreview}</Text>
        </View>
        {jumpingToPinned ? <ActivityIndicator size="small" color={blue} /> : <Ionicons name="chevron-forward" size={19} color={muted} />}
      </TouchableOpacity>}
      <ScrollView ref={scroll} style={[styles.history, { backgroundColor: chatSurface }]} contentContainerStyle={[styles.historyContent, { backgroundColor: chatSurface }]} onContentSizeChange={handleHistoryContentSizeChange} onScroll={handleHistoryScroll} scrollEventThrottle={100}>
        {more && <TouchableOpacity onPress={fetchOlder} style={styles.older}><Text style={styles.olderText}>Charger les messages précédents</Text></TouchableOpacity>}
        {messageError ? <TouchableOpacity onPress={() => loadMessages(historyQuery || undefined)} style={styles.historyError}><Text style={styles.historyErrorText}>{messageError} · Réessayer</Text></TouchableOpacity> : null}
        {loading ? <ActivityIndicator color={blue} /> : messages.length === 0 && !messageError ? <View style={styles.empty}><Text style={styles.emptyTitle}>Votre conversation commence ici</Text><Text style={styles.emptyText}>Envoyez un message à {conversation.title}.</Text></View> : null}
        {messages.map(message => {
          const own = message.sender_id === userId;
          const quoted = message.reply_to ? messages.find(item => item.id === message.reply_to) : undefined;
          const stickerFiles = (message.attachments || []).filter(file => (file.sticker || file.name.toLowerCase().startsWith("sticker-")) && file.mime.startsWith("image/"));
          const mediaFiles = (message.attachments || []).filter(file =>
            (file.mime.startsWith("image/") || file.mime.startsWith("video/"))
            && !(file.sticker || file.name.toLowerCase().startsWith("sticker-")));
          const stickerOnlyMessage = stickerFiles.length === 1 && !mediaFiles.length
            && !message.text && !message.reply_to && !message.forwarded_from && !message.status_reply;
          const mediaOnlyMessage = mediaFiles.length === 1 && !message.text && !message.reply_to
            && !message.forwarded_from && !message.status_reply && !stickerFiles.length;
          const hasStickerAttachment = stickerFiles.length > 0;
          const emojiOnlyMessage = Boolean(message.text && isEmojiOnlyMessage(message.text));
          const bubbleColor = stickerOnlyMessage ? "transparent" : own ? ownBubbleColor : darkMode ? "#263244" : "#fff";
          const bubbleBorderColor = darkMode
            ? "#3a4759"
            : own ? getMessageBubbleBorderColor(visualSettings.message_color) : "#e1e7ed";
          const bubble = <View style={[styles.bubbleFrame, own ? styles.ownBubbleFrame : styles.otherBubbleFrame]}>
            <View
             style={[
               styles.bubble, own ? styles.ownBubble : styles.otherBubble,
               stickerOnlyMessage && styles.stickerBubble,
               emojiOnlyMessage && styles.emojiBubble,
               mediaOnlyMessage && { padding: 3, paddingBottom: 3, borderRadius: 13 },
                {
                  backgroundColor: bubbleColor,
                  borderColor: bubbleBorderColor,
                  borderRadius: visualSettings.bubble_radius || 10,
                },
                focusedMessageId === message.id && styles.focusedBubble,
             ]}
            accessibilityRole="text"
            accessibilityLabel={`${own ? "Message envoyé" : `Message de ${message.sender_name}`}${message.text ? ` : ${message.text}` : message.attachments?.some(file => file.mime.startsWith("audio/")) ? " : message vocal" : ""}`}
            testID={`messenger-message-bubble-${message.id}`}
          >
              {!own && !stickerOnlyMessage && !mediaOnlyMessage && <Text style={styles.sender}>{message.sender_name}</Text>}
              {message.deleted ? <Text style={styles.deleted}>Message supprimé</Text> : <>
                {message.forwarded_from && <Text style={styles.forwarded}>Message transféré</Text>}
                {!!message.reply_to && <TouchableOpacity
                  style={styles.replyQuote}
                  onPress={event => { event.stopPropagation?.(); void jumpToReplyMessage(message.reply_to!); }}
                  accessibilityRole="button"
                  accessibilityLabel="Aller au message cité"
                  testID={`messenger-reply-quote-${message.id}`}
                >
                  <Text style={styles.replyQuoteSender}>{quoted?.sender_name || "Message précédent"}</Text>
                  <ReplyAttachmentPreview
                    message={quoted}
                    dark={darkMode}
                    userId={userId}
                    scope={mediaScope}
                    autoLoad={shouldAutoLoadReply(quoted)}
                    onThumbnailPress={() => void jumpToReplyMessage(message.reply_to!)}
                    testID={`messenger-reply-preview-content-${message.id}`}
                  />
                </TouchableOpacity>}
                {message.status_reply && <View style={styles.statusReplyCard} testID={`messenger-status-reply-${message.id}`}>
                  <TouchableOpacity style={styles.statusReplyHeader} onPress={event => { event.stopPropagation?.(); onOpenStatus?.(message.status_reply?.author_id, message.status_reply?.status_id); }} accessibilityRole="button" accessibilityLabel={`Revoir le statut de ${message.status_reply.author_name}`}>
                    <View style={styles.statusReplyCopy}>
                      <Text style={styles.statusReplyTitle}>Statut de {message.status_reply.author_name}</Text>
                      <Text numberOfLines={2} style={styles.statusReplyText}>{message.status_reply.text || (message.status_reply.attachments?.length ? "Photo du statut" : "Statut")}</Text>
                    </View>
                    <Ionicons name="arrow-forward" size={15} color={blue} />
                  </TouchableOpacity>
                  {!!message.status_reply.attachments?.length && <View style={styles.statusReplyMedia}>
                     {message.status_reply.attachments.slice(0, 1).map(file =>
                        <ProtectedMessageMedia key={file.id} file={file} userId={userId} scope={mediaScope} autoLoad={shouldAutoLoadFile(file)} compact maxWidth={180} onOpen={url => openAttachment(file, url)} onLongPress={event => openMessageContext(message, event)} />)}
                  </View>}
                </View>}
                {!!stickerFiles.length && <View style={[styles.stickerGroup, { maxWidth: mediaMaxWidth }, own ? { alignSelf: "flex-end", justifyContent: "flex-end" } : { alignSelf: "flex-start" }]}>
                  {stickerFiles.map(file =>
                    <ProtectedMessageMedia key={file.id} file={file} userId={userId} scope={mediaScope} maxWidth={mediaMaxWidth} onOpen={() => openSticker(file, message.id)} onLongPress={event => openMessageContext(message, event)} autoLoad={shouldAutoLoadFile(file)} />)}
                </View>}
                {!!mediaFiles.length && <View style={[styles.mediaGroup, { maxWidth: mediaMaxWidth }, own ? { alignSelf: "flex-end", justifyContent: "flex-end" } : { alignSelf: "flex-start" }]}>
                  {mediaFiles.map(file =>
                    <ProtectedMessageMedia key={file.id} file={file} own={own} userId={userId} scope={mediaScope} compact={message.attachments.length > 1} maxWidth={mediaMaxWidth} onOpen={url => openAttachment(file, url)} onLongPress={event => openMessageContext(message, event)} autoLoad={shouldAutoLoadFile(file)} />)}
                </View>}
                {!!message.text && (isEmojiOnlyMessage(message.text)
                  ? <AnimatedEmojiMessage
                    text={message.text}
                    scale={textScale}
                    style={{ color: visualSettings.high_contrast ? (darkMode && !own ? "#fff" : "#0b111b") : darkMode && !own ? "#f5f7fa" : undefined }}
                  />
                  : <Text style={[
                    styles.messageText,
                    { fontSize: 16 * textScale, lineHeight: 22 * textScale, color: visualSettings.high_contrast ? (darkMode && !own ? "#fff" : "#0b111b") : darkMode && !own ? "#f5f7fa" : undefined },
                  ]}>{renderText(message.text)}</Text>)}
                {message.offline_attachments && <Text style={styles.offlineAttachmentHint}>
                  {message.client_id && queuedIds.includes(message.client_id)
                    ? "Pièce jointe prête à être envoyée avec la connexion."
                    : "Pièce jointe indisponible hors connexion."}
                </Text>}
                {message.attachments?.filter(file => file.mime.startsWith("audio/")).map(file => {
                  const peers = conversation.members.filter(memberId => memberId !== userId);
                  const senderProfile = conversation.member_profiles.find(person => person.id === message.sender_id);
                  const voiceAvatar = senderProfile?.avatar || (message.sender_id === userId ? ownPhoto : otherPhoto);
                  const voiceSenderName = senderProfile?.username || message.sender_name || conversation.title;
                  const voicePlayed = own
                    ? peers.some(peerId => message.played_by?.includes(peerId))
                    : playedVoices.has(file.id) || Boolean(message.played_by?.includes(userId));
                  return <View key={file.id} style={[styles.voiceCard, own && styles.ownAttachment]}>
                    {own && file.view_once && <View style={styles.onceSenderTag} testID={`messenger-voice-once-badge-${file.id}`}>
                      <Text style={styles.onceSenderTagText}>① Vue unique</Text>
                    </View>}
                    {file.local_url
                      ? <VoiceMessage src={file.local_url} durationSeconds={file.duration_seconds} tint={own ? "own" : "other"} played={voicePlayed} onPlayed={own ? undefined : () => markVoicePlayed(file.id, message, own)} avatarUrl={voiceAvatar} senderName={voiceSenderName} testID={`messenger-pending-voice-${message.client_id}`} />
                      : <ProtectedVoicePlayer file={file} own={own} userId={userId} scope={mediaScope} played={voicePlayed} onPlayed={own ? undefined : () => markVoicePlayed(file.id, message, own)} avatarUrl={voiceAvatar} senderName={voiceSenderName} autoLoad={shouldAutoLoadFile(file)} />}
                    {file.uploading && <Text style={styles.uploadingText}>Envoi du vocal…</Text>}
                  </View>;
                })}
                {message.attachments?.filter(file => !file.mime.startsWith("audio/") && !file.mime.startsWith("image/") && !file.mime.startsWith("video/")).map(file => {
                  const fileReceiverOnce = Boolean(file.view_once && !own);
                  const fileConsumed = fileReceiverOnce && (openedOnceFiles.has(file.id) || Boolean(file.view_once_opened));
                  if (fileConsumed) {
                    return <View key={file.id} style={[styles.onceOpened, own && styles.ownAttachment]} testID={`messenger-file-once-opened-${file.id}`}>
                      <Ionicons name="checkmark-circle-outline" size={18} color="#6d9271" />
                      <Text style={styles.onceOpenedText}>Fichier déjà ouvert</Text>
                      <Ionicons name="timer-outline" size={16} color="#6d9271" />
                    </View>;
                  }
                  return <TouchableOpacity
                    key={file.id}
                    onPress={event => {
                      event.stopPropagation?.();
                      if (fileReceiverOnce) {
                        setOpenedOnceFiles(previous => new Set(previous).add(file.id));
                      }
                      void openAttachment(file);
                    }}
                    style={[styles.fileChip, file.view_once && styles.fileChipOnce, own && styles.ownAttachment]}
                    testID={file.view_once ? `messenger-file-once-${file.id}` : `messenger-file-${file.id}`}
                  >
                    {file.view_once
                      ? <View style={styles.onceBadgeCircle}><Text style={styles.onceBadgeCircleText}>1</Text></View>
                      : <Ionicons name="document-outline" size={17} color={blue} />}
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.fileLabel} numberOfLines={1}>{file.name}</Text>
                      {file.view_once && <Text style={styles.voiceOnceSub}>{own ? "Vue unique" : "Vue unique · 1 seule ouverture"}</Text>}
                    </View>
                    <Ionicons name="download-outline" size={16} color={blue} />
                  </TouchableOpacity>;
                })}
              </>}
              <View style={[styles.meta, mediaOnlyMessage && { position: "absolute", bottom: 7, right: 8, backgroundColor: "#0007", borderRadius: 10, paddingHorizontal: 5, paddingVertical: 1 }]}><Text style={[styles.time, mediaOnlyMessage && { color: "#fff" }]}>{new Date(message.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}{message.edited_at ? " · modifié" : ""}</Text>{own && (() => {
                const isFailed = Boolean(message.client_id && failedIds.includes(message.client_id));
                const isPending = message.id.startsWith("pending:")
                  || Boolean(message.client_id && queuedIds.includes(message.client_id));
                if (isPending && !isFailed) {
                  return (
                    <PendingClockIcon
                      color={mediaOnlyMessage ? "#fff" : "#707a85"}
                      testID={`messenger-pending-clock-${message.client_id || message.id}`}
                    />
                  );
                }
                if (isFailed) return null;
                const peers = conversation.members.filter(memberId => memberId !== userId);
                const read = peers.length > 0 && peers.every(peerId => message.read_by?.includes(peerId));
                const delivered = peers.some(peerId => message.delivered_by?.includes(peerId));
                return <Text style={[styles.receipt, delivered && styles.receiptDelivered, read && styles.receiptRead]} accessibilityLabel={read ? "Lu" : delivered ? "Distribué" : "Envoyé"}>{read || delivered ? "✓✓" : "✓"}</Text>;
              })()}
              </View>
              {message.client_id && failedIds.includes(message.client_id) && <View style={styles.sendFailure}>
                <Text style={styles.sendFailureText} numberOfLines={4}>
                  {failedMessages[message.client_id] || "L’envoi du message a échoué."}
                </Text>
                <TouchableOpacity onPress={() => retrySend(message.client_id!)}>
                  <Text style={styles.retryText}>Réessayer</Text>
                </TouchableOpacity>
              </View>}
              {Object.entries(message.reactions || {}).filter(([, ids]) => ids.length).map(([emoji, ids]) => <AnimatedReactionChip
                key={`${emoji}-${ids.length}`}
                emoji={emoji}
                ids={ids}
                userId={userId}
                onPress={() => void action(message, "reaction", { emoji })}
                testID={`messenger-message-reaction-${message.id}-${emoji}`}
              />)}
            </View>
          </View>;
          const handleMessageLayout = (event: any) => {
            messageLayoutY.current.set(message.id, event.nativeEvent.layout.y);
            if (pendingScrollRestore.current?.message_id === message.id) {
              const position = pendingScrollRestore.current;
              const restoredY = getConversationScrollY(position, messageLayoutY.current);
              if (restoredY !== null) {
                pendingScrollRestore.current = null;
                lastScrollOffset.current = restoredY;
                nearBottom.current = false;
                requestAnimationFrame(() => scroll.current?.scrollTo({ y: restoredY, animated: false }));
              }
            }
            if (focusPendingMessage.current !== message.id) return;
            focusPendingMessage.current = null;
            const y = Math.max(0, event.nativeEvent.layout.y - 64);
            requestAnimationFrame(() => scroll.current?.scrollTo({ y, animated: true }));
            setTimeout(() => setFocusedMessageId(current => current === message.id ? null : current), 2400);
          };
          const rowActionsPressable = <Pressable
            ref={(node: any) => {
              if (node) messagePressables.current.set(message.id, node);
              else messagePressables.current.delete(message.id);
            }}
            style={[styles.swipeMessage, own && styles.swipeMessageOwn]}
            onPress={!hasStickerAttachment ? event => openMessageContext(message, event) : undefined}
            onLongPress={event => openMessageContext(message, event)}
            delayLongPress={420}
            testID={`messenger-message-press-${message.id}`}
          >{bubble}</Pressable>;
          return <View key={message.id} onLayout={handleMessageLayout} style={[styles.bubbleWrap, own && styles.ownWrap]}>
            {!message.deleted
              ? <SwipeToReply direction="left" onReply={() => beginReply(message)}>{rowActionsPressable}</SwipeToReply>
              : rowActionsPressable}
          </View>;
        })}
      </ScrollView>
      {reply && <View style={[styles.replyBanner, { backgroundColor: chatSurface }]} testID="messenger-reply-preview">
        <View style={styles.replyBannerCopy}>
          <Text style={styles.replyBannerLabel}>Réponse à {reply.sender_name}</Text>
          <ReplyAttachmentPreview
            message={reply}
            dark={darkMode}
            maxLines={1}
            userId={userId}
            scope={mediaScope}
            autoLoad={shouldAutoLoadReply(reply)}
          />
        </View>
        <TouchableOpacity onPress={() => setReply(null)} accessibilityLabel="Annuler la réponse"><Ionicons name="close" size={19} color={blue} /></TouchableOpacity>
      </View>}
      {editing && <View style={styles.replyBanner}><Text style={styles.replyBannerText}>Modification du message</Text><TouchableOpacity onPress={() => { setEditing(null); changeDraft(""); }}><Ionicons name="close" size={19} color={blue} /></TouchableOpacity></View>}
      {!canSend && <View style={[styles.readOnly, { backgroundColor: chatSurface }]}><Ionicons name="eye-outline" size={17} color={muted} /><Text style={styles.readOnlyText}>Lecture seule · seuls les administrateurs peuvent publier dans ce canal.</Text></View>}
      {canSend && (recording || voiceSending || voiceStarting) ? <VoiceRecorderControls
        seconds={recordSeconds}
        analyserRef={analyserRef}
        locked={recordingLocked}
        paused={recordingPaused}
        viewOnce={recordingViewOnce}
        darkMode={darkMode}
        sending={voiceSending}
        starting={voiceStarting}
        onCancel={cancelVoiceRecording}
        onTogglePause={toggleVoicePause}
        onToggleViewOnce={toggleRecordingViewOnce}
        onSend={sendVoiceRecording}
      /> : <View style={styles.composer}>
        <View style={[styles.composerInputBar, darkMode && styles.composerInputBarDark]}>
          <TouchableOpacity onPress={toggleEmojiPicker} style={styles.composerIcon} accessibilityLabel={emojiPickerOpen ? "Revenir au clavier pour écrire" : "Choisir un emoji"} testID="messenger-emoji-toggle"><Ionicons name={emojiPickerOpen ? "keypad-outline" : "happy-outline"} size={23} color={blue} /></TouchableOpacity>
          <ComposerTextInput
            initialValue={draftValue.current}
            revision={draftRevision}
            inputRef={composerInput}
            selectionRef={composerSelectionRef}
            onChange={handleComposerChange}
            onFocus={() => setEmojiPickerOpen(false)}
            canSend={canSend}
            darkMode={darkMode}
            onOpenCamera={() => { setEmojiPickerOpen(false); requestMediaPermission("camera", () => setCameraOpen(true)); }}
            onOpenAttachments={() => setComposerActionsOpen(true)}
          />
        </View>
        {canSend && (draftFlags.canSend || editing
            ? <TouchableOpacity style={styles.sendButton} onPress={() => editing ? action(editing, "edit", { text: draftValue.current }).then(ok => { if (ok) { setEditing(null); changeDraft(""); } }) : send()} accessibilityLabel="Envoyer le message" testID="messenger-send"><Image source={logo} style={styles.sendLogo} resizeMode="contain" testID="messenger-send-brand" /></TouchableOpacity>
            : <Animated.View
                {...voiceHoldResponder.panHandlers}
                style={[styles.recordButton, Platform.OS === "web" && styles.recordButtonWeb, { transform: [{ translateY: voiceButtonTranslateY }] }]}
                accessibilityRole="button"
                accessibilityLabel="Glisser vers le haut pour démarrer et verrouiller l’enregistrement vocal"
                accessibilityHint="Appuyez sur le micro et faites glisser votre doigt vers le haut."
                testID="messenger-record-voice"
              ><Ionicons name="mic" size={22} color="#fff" /></Animated.View>)}
      </View>}
      <Modal visible={composerActionsOpen} transparent animationType="fade" onRequestClose={() => setComposerActionsOpen(false)}>
        <View style={styles.composerActionsBackdrop}>
          <TouchableOpacity style={styles.composerActionsDismiss} onPress={() => setComposerActionsOpen(false)} accessibilityLabel="Fermer les options" />
          <View style={[styles.composerActionsSheet, darkMode && styles.composerActionsSheetDark]} testID="messenger-attachment-sheet">
            <View style={styles.composerSheetTop}>
              <View style={styles.composerSheetHandle} />
              <TouchableOpacity
                onPress={() => setSilent(value => !value)}
                style={styles.composerSilentToggle}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: silent }}
                accessibilityLabel={silent ? "Désactiver l’envoi silencieux" : "Activer l’envoi silencieux"}
                testID="messenger-silent-toggle"
              >
                <Ionicons name={silent ? "notifications-off" : "notifications-outline"} size={20} color={silent ? blue : muted} />
              </TouchableOpacity>
            </View>
            <View style={styles.composerActionGrid}>
              <TouchableOpacity style={styles.composerActionTile} onPress={() => { setComposerActionsOpen(false); requestMediaPermission("gallery", () => attachFile("image/*,video/*")); }} accessibilityRole="button" accessibilityLabel="Ouvrir la galerie photo et vidéo" testID="messenger-action-gallery">
                <View style={[styles.composerActionIcon, styles.galleryActionIcon]}><Ionicons name="images-outline" size={23} color="#1976e8" /></View>
                <Text style={[styles.composerActionLabel, darkMode && styles.composerActionLabelDark]}>Galerie</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.composerActionTile} onPress={() => { setComposerActionsOpen(false); requestMediaPermission("camera", () => setCameraOpen(true)); }} accessibilityRole="button" testID="messenger-action-camera">
                <View style={[styles.composerActionIcon, styles.cameraActionIcon]}><Ionicons name="camera-outline" size={23} color="#e83e8c" /></View>
                <Text style={[styles.composerActionLabel, darkMode && styles.composerActionLabelDark]}>Caméra</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.composerActionTile} onPress={shareCurrentLocation} accessibilityRole="button" testID="messenger-action-location">
                <View style={[styles.composerActionIcon, styles.locationActionIcon]}><Ionicons name="location-outline" size={23} color="#13b88a" /></View>
                <Text style={[styles.composerActionLabel, darkMode && styles.composerActionLabelDark]}>Localisation</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.composerActionTile} onPress={() => { setComposerActionsOpen(false); openContactShare(); }} accessibilityRole="button" testID="messenger-action-contact">
                <View style={[styles.composerActionIcon, styles.contactActionIcon]}><Ionicons name="person-outline" size={23} color="#1689d9" /></View>
                <Text style={[styles.composerActionLabel, darkMode && styles.composerActionLabelDark]}>Contact</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.composerActionTile} onPress={() => { setComposerActionsOpen(false); attachFile("application/pdf,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.zip,.txt"); }} accessibilityRole="button" testID="messenger-action-document">
                <View style={[styles.composerActionIcon, styles.documentActionIcon]}><Ionicons name="document-text-outline" size={23} color="#7853df" /></View>
                <Text style={[styles.composerActionLabel, darkMode && styles.composerActionLabelDark]}>Document</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
      <Modal visible={!!deletePromptMessage} transparent animationType="fade" onRequestClose={() => setDeletePromptMessage(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.forwardModal} testID="messenger-delete-options">
            <Text style={styles.modalTitle}>Supprimer le message</Text>
            <TouchableOpacity
              style={styles.deleteOption}
              onPress={() => deletePromptMessage && void action(deletePromptMessage, "delete", { scope: "me" })}
              testID="messenger-delete-for-me"
            >
              <Ionicons name="person-outline" size={19} color={blue} />
              <Text style={styles.targetName}>Supprimer pour moi</Text>
            </TouchableOpacity>
            {deletePromptMessage && (
              conversation.kind === "private" || conversation.kind === "saved"
              || deletePromptMessage.sender_id === userId || isChannelAdmin
            ) && <TouchableOpacity
              style={styles.deleteOption}
              onPress={() => deletePromptMessage && void action(deletePromptMessage, "delete", { scope: "everyone" })}
              testID="messenger-delete-for-everyone"
            >
              <Ionicons name="people-outline" size={19} color="#d73546" />
              <Text style={[styles.targetName, { color: "#d73546" }]}>Supprimer pour tout le monde</Text>
            </TouchableOpacity>}
            <TouchableOpacity onPress={() => setDeletePromptMessage(null)} style={styles.deleteCancel}>
              <Text style={styles.cancelText}>Annuler</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
      {canSend && emojiPickerOpen && <View style={[styles.emojiPickerPanel, { height: emojiPickerHeight, backgroundColor: darkMode ? "#101619" : "#fff" }]} testID="messenger-emoji-picker">
        <View style={[styles.pickerTabs, darkMode && styles.pickerTabsDark]}>
          <TouchableOpacity
            onPress={() => { setPickerTab("emoji"); Keyboard.dismiss(); composerInput.current?.blur(); }}
            style={[styles.pickerTab, pickerTab === "emoji" && styles.pickerTabActive, darkMode && styles.pickerTabDark]}
            accessibilityRole="tab"
            accessibilityState={{ selected: pickerTab === "emoji" }}
            testID="messenger-picker-emoji-tab"
          >
            <Ionicons name="happy-outline" size={18} color={pickerTab === "emoji" ? blue : darkMode ? "#aab5c4" : muted} />
            <Text style={[styles.pickerTabText, darkMode && styles.pickerTabTextDark, pickerTab === "emoji" && styles.pickerTabTextActive]}>Émojis</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={toggleStickerPicker}
            style={[styles.pickerTab, pickerTab === "stickers" && styles.pickerTabActive, darkMode && styles.pickerTabDark]}
            accessibilityRole="tab"
            accessibilityLabel="Stickers"
            accessibilityState={{ selected: pickerTab === "stickers" }}
            testID="messenger-picker-sticker-tab"
          >
            <Ionicons name="albums-outline" size={18} color={pickerTab === "stickers" ? blue : darkMode ? "#aab5c4" : muted} />
            <Text style={[styles.pickerTabText, darkMode && styles.pickerTabTextDark, pickerTab === "stickers" && styles.pickerTabTextActive]}>Stickers</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={deleteBackwardInComposer}
            disabled={!draftFlags.hasValue}
            style={[
              styles.pickerBackspace,
              darkMode && styles.pickerTabDark,
              !draftFlags.hasValue && { opacity: 0.4 },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Effacer un caractère ou un emoji"
            testID="messenger-picker-backspace"
          >
            <Ionicons name="backspace-outline" size={20} color={draftFlags.hasValue ? blue : darkMode ? "#aab5c4" : muted} />
          </TouchableOpacity>
        </View>
        {pickerTab === "emoji" ? <View style={styles.pickerContent}>
          <MemoEmojiKeyboard
            onEmojiSelected={handleEmojiPick}
            enableRecentlyUsed
            storageKey="thread"
            enableSearchBar
            categoryPosition="top"
            defaultHeight={Math.max(150, emojiPickerHeight - 44)}
            hideHeader
            disableSafeArea
            colorScheme={darkMode ? "dark" : "light"}
            translation={emojiTranslation}
            theme={darkMode ? emojiThemeDark : emojiThemeLight}
          />
        </View> : <StickerPickerPanel
          userId={userId}
          stickers={recentStickers}
          savedStickers={savedStickers}
          packStickers={packStickers}
          builtinStickers={builtinStickers}
          darkMode={darkMode}
          error={stickerLibraryError}
          onCreate={createSticker}
          onSelect={file => { void selectSticker(file); }}
        />}
      </View>}
      <Modal visible={!!forwarding} transparent animationType="fade" onRequestClose={() => setForwarding(null)}>
        <View style={styles.modalBackdrop}><View style={styles.forwardModal}><Text style={styles.modalTitle}>Transférer vers</Text><ScrollView style={{ maxHeight: 340 }}>{targets.filter(target => target.id !== conversation.id).map(target => <TouchableOpacity key={target.id} onPress={() => forward(target)} style={styles.targetRow}><Text style={styles.targetName}>{target.title}</Text><Ionicons name="chevron-forward" size={18} color={muted} /></TouchableOpacity>)}</ScrollView><TouchableOpacity onPress={() => setForwarding(null)}><Text style={styles.cancelText}>Annuler</Text></TouchableOpacity></View></View>
      </Modal>
      {attachmentPreview?.sticker
        ? <StickerActionSheet
          preview={attachmentPreview}
          saved={Boolean(attachmentPreview.fileId && savedStickers.some(file => file.id === attachmentPreview.fileId))}
          packed={Boolean(attachmentPreview.fileId && packStickers.some(file => file.id === attachmentPreview.fileId))}
          onClose={() => setAttachmentPreview(null)}
          onSave={savePreviewSticker}
          onRemove={removePreviewSticker}
          onAddToPack={addPreviewStickerToPack}
          onRemoveFromPack={removePreviewStickerFromPack}
          onEdit={editPreviewSticker}
        />
        : <ProtectedAttachmentViewer preview={attachmentPreview} onClose={() => setAttachmentPreview(null)} />}
      <MessageContextMenu
        message={contextMessage}
        anchor={contextAnchor}
        screenWidth={windowWidth}
        screenHeight={windowHeight}
        canPin={conversation.kind === "private" || isChannelAdmin}
        canEdit={!!contextMessage && contextMessage.sender_id === userId && !contextMessage.deleted}
        canDelete={!!contextMessage && !contextMessage.deleted}
        onClose={() => setContextMessage(null)}
        onReply={() => contextMessage && beginReply(contextMessage)}
        onReact={emoji => contextMessage && void action(contextMessage, "reaction", { emoji })}
        onCopy={() => contextMessage && void copyMessage(contextMessage)}
        onCopyLink={() => contextMessage && void copyMessageLink(contextMessage)}
        onForward={() => {
          if (!contextMessage) return;
          setForwarding(contextMessage);
          setContextMessage(null);
          messengerApi.conversations().then(setTargets).catch(() => setTargets([]));
        }}
        onPin={() => contextMessage && void action(contextMessage, "pin")}
        onEdit={() => {
          if (!contextMessage) return;
          setEditing(contextMessage);
          changeDraft(contextMessage.text);
          setContextMessage(null);
          requestAnimationFrame(() => composerInput.current?.focus());
        }}
        onDelete={() => {
          if (!contextMessage) return;
          setDeletePromptMessage(contextMessage);
          setContextMessage(null);
        }}
        onSave={() => contextMessage && void saveMessageMedia(contextMessage)}
      />
      {!!copyToast && <View pointerEvents="none" style={styles.copyToastWrap} testID="messenger-entity-copy-toast">
        <View style={styles.copyToast}>
          <Ionicons name="copy-outline" size={14} color="#fff" />
          <Text style={styles.copyToastText}>{copyToast}</Text>
        </View>
      </View>}
      <Modal visible={headerMenuOpen} transparent animationType="fade" onRequestClose={() => setHeaderMenuOpen(false)}>
        <View style={styles.headerMenuOverlay}>
          <TouchableOpacity style={styles.headerMenuDismiss} onPress={() => setHeaderMenuOpen(false)} accessibilityLabel="Fermer le menu" />
          <View style={[styles.headerMenu, darkMode && styles.headerMenuDark]}>
            <TouchableOpacity style={styles.headerMenuItem} onPress={() => { setHeaderMenuOpen(false); onDetails(); }}>
              <Ionicons name="information-circle-outline" size={19} color={blue} /><Text style={[styles.headerMenuText, darkMode && styles.nameDark]}>Détails de la discussion</Text>
            </TouchableOpacity>
            {canSend && scheduledEnabled && <TouchableOpacity style={styles.headerMenuItem} onPress={() => { setHeaderMenuOpen(false); setScheduleOpen(true); }} accessibilityLabel="Messages programmés" testID="messenger-scheduled-open">
              <Ionicons name="calendar-outline" size={19} color={blue} /><Text style={[styles.headerMenuText, darkMode && styles.nameDark]}>Messages programmés</Text>
            </TouchableOpacity>}
          </View>
        </View>
      </Modal>
      <ChatCameraModal
        visible={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCapture={handleCameraCapture}
      />
      <MediaPermissionModal
        visible={mediaPermissionKind !== null}
        kind={mediaPermissionKind}
        onDeny={() => {
          pendingMediaPermissionAction.current = null;
          setMediaPermissionKind(null);
        }}
        onAllow={() => {
          const next = pendingMediaPermissionAction.current;
          pendingMediaPermissionAction.current = null;
          setMediaPermissionKind(null);
          next?.();
        }}
      />
      <MediaComposer
        visible={!!pendingMedia}
        files={pendingMedia || []}
        stickerFiles={composerStickers}
        initialCaption={pendingStickerCreation ? "" : draftValue.current}
        allowViewOnce={!pendingStickerCreation}
        onClose={() => { setPendingMedia(null); setPendingStickerCreation(false); }}
        onConfirm={sendSelectedMedia}
      />
      {stickerVideo && <VideoStickerComposer
        file={stickerVideo}
        onClose={() => setStickerVideo(null)}
        onConfirm={async (start, duration) => {
          const attachment = await messengerApi.videoSticker(conversation.id, stickerVideo, start, duration);
          await send({ attachments: [attachment], text: "" });
          setStickerVideo(null);
        }}
      />}
      {canSend && scheduledEnabled && <ScheduledMessages conversationId={conversation.id} visible={scheduleOpen} onClose={() => setScheduleOpen(false)} />}
      <Modal visible={sharingContact} transparent animationType="slide" onRequestClose={() => setSharingContact(false)}>
        <View style={styles.modalBackdrop}><View style={styles.forwardModal}><Text style={styles.modalTitle}>Partager un contact</Text>
          {contactsLoading ? <ActivityIndicator color={blue} /> : <ScrollView style={{ maxHeight: 340 }}>
            {shareContacts.map(person => <TouchableOpacity key={person.id} onPress={() => shareContact(person)} style={styles.targetRow}><Text style={styles.targetName}>@{person.username}</Text><Ionicons name="send-outline" size={18} color={blue} /></TouchableOpacity>)}
            {!shareContacts.length && <Text style={styles.emptyText}>Ajoutez d’abord des contacts pour les partager.</Text>}
          </ScrollView>}
          <TouchableOpacity onPress={() => setSharingContact(false)}><Text style={styles.cancelText}>Annuler</Text></TouchableOpacity>
        </View></View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  thread: { flex: 1, backgroundColor: chatVisual.canvas, minHeight: 0, position: "relative" },
  threadHead: { alignSelf: "stretch", height: 62, marginHorizontal: 10, marginTop: 7, marginBottom: 4, paddingHorizontal: 0, paddingVertical: 0, flexDirection: "row", alignItems: "center", backgroundColor: "transparent", borderWidth: 0, borderRadius: 0, gap: 8, flexShrink: 0 },
  threadHeadDark: { backgroundColor: "transparent", borderColor: "transparent" },
  backButton: { width: 46, height: 46, borderRadius: 15, alignItems: "center", justifyContent: "center", flexShrink: 0, backgroundColor: chatVisual.surface, borderWidth: 1, borderColor: chatVisual.border, shadowColor: "#102042", shadowOffset: { width: 0, height: 2 }, shadowOpacity: .045, shadowRadius: 7, elevation: 2 },
  identityPill: { flex: 1, minWidth: 0, height: 48, flexDirection: "row", alignItems: "center", gap: 9, borderRadius: 16, backgroundColor: chatVisual.surface, borderWidth: 1, borderColor: chatVisual.border, paddingHorizontal: 10, paddingVertical: 3, shadowColor: "#102042", shadowOffset: { width: 0, height: 2 }, shadowOpacity: .045, shadowRadius: 7, elevation: 2 },
  headerPillDark: { backgroundColor: "#1b2635", borderColor: "#344153" },
  headerControlDark: { backgroundColor: "#1b2635", borderColor: "#344153" },
  identityText: { flex: 1, minWidth: 0, justifyContent: "center" },
  avatar: { width: 32, height: 32, borderRadius: 16, backgroundColor: "#e4edff", alignItems: "center", justifyContent: "center", overflow: "hidden", flexShrink: 0 },
  savedAvatar: { backgroundColor: "#2999ef" },
  avatarStoryRing: { width: 36, height: 36, borderRadius: 18, padding: 2, borderWidth: 2, borderColor: "#f2a934" },
  avatarPhoto: { width: 32, height: 32, borderRadius: 16 }, avatarPhotoStory: { width: 28, height: 28, borderRadius: 14 }, avatarText: { color: blue, fontWeight: "900", fontSize: 14 },
  name: { fontSize: 14, color: ink, fontWeight: "800", lineHeight: 17 }, nameDark: { color: "#f3f6fb" }, presence: { fontSize: 11, color: muted, marginTop: 1, lineHeight: 14 }, presenceDark: { color: "#aab5c4" }, typing: { color: blue, fontWeight: "700" },
  headerActionPill: { width: 92, height: 48, flexDirection: "row", alignItems: "center", justifyContent: "center", borderRadius: 16, flexShrink: 0, backgroundColor: chatVisual.surface, borderWidth: 1, borderColor: chatVisual.border, shadowColor: "#102042", shadowOffset: { width: 0, height: 2 }, shadowOpacity: .045, shadowRadius: 7, elevation: 2 },
  headerAction: { width: 40, height: 44, alignItems: "center", justifyContent: "center" },
  headerMenuOverlay: { flex: 1, backgroundColor: "rgba(16,32,66,.14)" },
  headerMenuDismiss: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  headerMenu: { position: "absolute", top: 64, right: 12, minWidth: 236, borderRadius: 15, backgroundColor: "#fffefa", paddingHorizontal: 12, paddingVertical: 5, borderWidth: 1, borderColor: "#e2e8f0", shadowColor: "#102042", shadowOffset: { width: 0, height: 6 }, shadowOpacity: .14, shadowRadius: 16, elevation: 10 },
  headerMenuDark: { backgroundColor: "#202b3a", borderWidth: 1, borderColor: "#37465a" },
  headerMenuItem: { minHeight: 47, flexDirection: "row", alignItems: "center", gap: 11, borderBottomWidth: 1, borderColor: "#edf0f4" },
  headerMenuText: { fontSize: 13, color: ink, fontWeight: "700" },
  searchRow: { backgroundColor: "#fff", flexDirection: "row", alignItems: "center", paddingHorizontal: 16, gap: 10 },
  searchInput: { flex: 1, height: 44, fontSize: 14, color: ink },
  pinnedMessageBanner: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: 12, marginTop: 5, marginBottom: 3, paddingHorizontal: 10, borderRadius: 12, borderWidth: 1, borderColor: "rgba(16,32,66,.08)", borderLeftWidth: 3, borderLeftColor: blue, backgroundColor: "#fffefa" },
  pinnedMessageBannerDark: { backgroundColor: "#1b2635" },
  pinnedMessageCopy: { flex: 1, minWidth: 0 },
  pinnedMessageLabel: { color: blue, fontSize: 10, fontWeight: "800" },
  pinnedMessageText: { color: ink, fontSize: 12, marginTop: 1 },
  pinnedMessageTextDark: { color: "#f3f6fb" },
  history: { flex: 1, minHeight: 0 }, historyContent: { paddingHorizontal: 16, paddingVertical: 16, paddingBottom: 18, gap: 10 },
  older: { alignSelf: "center", backgroundColor: "rgba(255,255,255,.88)", borderWidth: 1, borderColor: "rgba(16,32,66,.09)", borderRadius: 18, paddingVertical: 8, paddingHorizontal: 14 }, olderText: { color: blue, fontSize: 12, fontWeight: "700" },
  historyError: { alignSelf: "center", backgroundColor: "#fff3f1", paddingVertical: 9, paddingHorizontal: 13, borderRadius: 11, borderWidth: 1, borderColor: "#f1d7d5" }, historyErrorText: { color: "#b63d45", fontSize: 12, fontWeight: "700" },
  empty: { flex: 1, minHeight: 240, justifyContent: "center", alignItems: "center" }, emptyTitle: { fontSize: 17, color: ink, fontWeight: "800" }, emptyText: { marginTop: 7, color: muted, fontSize: 13 },
  bubbleWrap: { width: "100%", alignItems: "stretch", minWidth: 0 }, ownWrap: { alignItems: "stretch" }, swipeMessage: { width: "100%", alignItems: "flex-start", minWidth: 0 }, swipeMessageOwn: { alignItems: "flex-end" },
  bubbleFrame: { position: "relative", maxWidth: "88%", minWidth: 0, flexShrink: 1 },
  ownBubbleFrame: { alignSelf: "flex-end" }, otherBubbleFrame: { alignSelf: "flex-start" },
  bubble: { maxWidth: "100%", minWidth: 0, flexShrink: 1, position: "relative", zIndex: 1, borderRadius: 17, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 8, borderWidth: 1, borderColor: "rgba(16,32,66,.07)", shadowColor: "#19364f", shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.045, shadowRadius: 3, elevation: 1 },
  stickerBubble: { paddingHorizontal: 0, paddingTop: 0, paddingBottom: 0, borderWidth: 0, borderRadius: 0, shadowOpacity: 0, elevation: 0 },
  emojiBubble: { paddingHorizontal: 10, paddingTop: 8, paddingBottom: 6 },
  ownBubble: { alignSelf: "flex-end", backgroundColor: chatVisual.sentBubble, borderColor: "#d6e5f8" },
  otherBubble: { alignSelf: "flex-start", backgroundColor: chatVisual.receivedBubble, borderColor: "#e1e7ed" },
  sender: { fontSize: 11, color: blue, fontWeight: "800", marginBottom: 4, maxWidth: "100%", flexShrink: 1 }, messageText: ({ color: "#172016", fontSize: 15, lineHeight: 22, maxWidth: "100%", flexShrink: 1, overflowWrap: "anywhere", wordBreak: "break-word" } as any), linkText: { color: blue, textDecorationLine: "underline" }, deleted: { color: muted, fontStyle: "italic" }, forwarded: { fontSize: 10, color: muted, marginBottom: 4 },
  replyQuote: { borderLeftWidth: 3, borderColor: blue, paddingLeft: 8, paddingVertical: 4, marginBottom: 6, backgroundColor: "rgba(23,105,232,.055)", borderTopRightRadius: 7, borderBottomRightRadius: 7, maxWidth: "100%", minWidth: 0 },
  statusReplyCard: { maxWidth: "100%", minWidth: 0, marginBottom: 6, padding: 7, borderLeftWidth: 3, borderLeftColor: blue, borderRadius: 8, backgroundColor: "rgba(23,105,232,.06)" },
  statusReplyHeader: { flexDirection: "row", alignItems: "center", gap: 7, minWidth: 0 },
  statusReplyCopy: { flex: 1, minWidth: 0 },
  statusReplyTitle: { color: blue, fontSize: 11, fontWeight: "800" },
  statusReplyText: ({ color: muted, fontSize: 11, marginTop: 2, overflowWrap: "anywhere" } as any),
  statusReplyMedia: { marginTop: 6, maxWidth: 220, alignSelf: "flex-start" },
   replyQuoteSender: ({ color: blue, fontSize: 11, fontWeight: "800", maxWidth: "100%", flexShrink: 1, overflowWrap: "anywhere" } as any),
   fileChip: { flexDirection: "row", alignItems: "center", gap: 7, backgroundColor: "#f2f6fd", borderRadius: 10, padding: 9, marginTop: 5, maxWidth: "100%", minWidth: 0 }, fileChipOnce: { backgroundColor: "#eef5ff", borderWidth: 1, borderColor: "#c7ddff" }, voiceOnceCard: { flexDirection: "row", alignItems: "center", gap: 9, minHeight: 44, borderRadius: 12, backgroundColor: "#eef5ff", borderWidth: 1, borderColor: "#c7ddff", paddingHorizontal: 10, paddingVertical: 7 }, onceBadgeCircle: { width: 22, height: 22, borderRadius: 11, backgroundColor: blue, alignItems: "center", justifyContent: "center", flexShrink: 0 }, onceBadgeCircleText: { color: "#fff", fontSize: 11, fontWeight: "900" }, voiceOnceTitle: { color: ink, fontSize: 13, fontWeight: "800" }, voiceOnceSub: { color: blue, fontSize: 10, fontWeight: "700", marginTop: 1 }, onceSenderTag: { alignSelf: "flex-start", backgroundColor: "#e6f0ff", borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2, marginBottom: 3 }, onceSenderTagText: { color: blue, fontSize: 10, fontWeight: "800" }, mediaGroup: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: 4, maxWidth: "100%", minWidth: 0 }, ownMediaGroup: { alignSelf: "flex-end", alignItems: "flex-end" }, otherMediaGroup: { alignSelf: "flex-start", alignItems: "flex-start" }, stickerGroup: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4, maxWidth: "100%", minWidth: 0 }, ownStickerGroup: { alignSelf: "flex-end", justifyContent: "flex-end" }, otherStickerGroup: { alignSelf: "flex-start", justifyContent: "flex-start" }, ownAttachment: { alignSelf: "flex-end" }, voiceCard: { width: 224, maxWidth: "100%", minWidth: 0, borderRadius: 14, paddingHorizontal: 0, marginTop: 4, alignSelf: "flex-start" }, voiceLoad: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 42, borderRadius: 14, backgroundColor: "#edf2fa", paddingHorizontal: 12 }, voiceLoadError: { width: "100%", maxWidth: 280, gap: 4 }, voiceLoadErrorText: { color: "#a33b35", fontSize: 11, lineHeight: 15, paddingHorizontal: 6 }, sendFailure: { alignSelf: "flex-end", alignItems: "flex-end", maxWidth: 280, paddingTop: 3 }, sendFailureText: { color: "#a33b35", fontSize: 11, lineHeight: 15, textAlign: "right" }, offlinePending: { alignSelf: "flex-end", paddingTop: 3, color: "#8a6a2b", fontSize: 11 }, offlineAttachmentHint: { color: "#748198", fontSize: 11, lineHeight: 15, marginTop: 4 }, onceOpened: { minHeight: 42, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, borderRadius: 14, backgroundColor: "#edf2fa" }, onceOpenedText: { flex: 1, color: "#66865e", fontSize: 13, fontWeight: "700" }, fileLabel: { flex: 1, fontSize: 13, color: ink },
  meta: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 5, marginTop: 5 }, time: { fontSize: 10, color: "#71836d" }, receipt: { color: "#71836d", fontSize: 11, fontWeight: "700" }, receiptDelivered: { color: "#71836d" }, receiptRead: { color: blue }, pendingClockWrap: { width: 13, height: 13, alignItems: "center", justifyContent: "center" }, retryText: { color: "#c33", fontWeight: "800", fontSize: 10 },
  reactionChip: { alignSelf: "flex-start", marginTop: 4, borderRadius: 14, borderWidth: 1, borderColor: "#e1e7ed", backgroundColor: "#fff", shadowColor: "#19364f", shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.07, shadowRadius: 2, elevation: 1 }, reactionChipMine: { borderColor: "#a9c8f5", backgroundColor: "#edf4ff" }, reaction: { color: ink, fontSize: 12, paddingHorizontal: 8, paddingVertical: 3 },
  uploadingText: { color: muted, fontSize: 11, marginTop: 3, alignSelf: "flex-end" },
  focusedBubble: { borderColor: "#2684ff", borderWidth: 2 },
  replyBanner: { backgroundColor: "#fffefa", borderTopWidth: 1, borderColor: "#e2e8f0", flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 14, paddingVertical: 9, gap: 8 }, replyBannerCopy: { flex: 1, borderLeftWidth: 3, borderColor: blue, paddingLeft: 9 }, replyBannerLabel: { color: blue, fontSize: 11, fontWeight: "800" }, replyBannerText: { color: muted, fontSize: 12, flex: 1 },
  recordStatus: { flexDirection: "row", alignItems: "center", backgroundColor: "#fff", paddingHorizontal: 16, paddingVertical: 9, gap: 8 }, recordDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: "#dd3e45" }, recordText: { flex: 1, color: ink, fontSize: 13 }, cancelText: { color: "#d64545", fontWeight: "700", padding: 7 },
  readOnly: { flexDirection: "row", alignItems: "center", gap: 7, paddingVertical: 7, paddingHorizontal: 14, backgroundColor: "#fff" }, readOnlyText: { color: muted, fontSize: 11, flex: 1 }, disabled: { opacity: .45 }, readOnlyInput: { opacity: .65 },
   emojiPickerPanel: { height: 420, maxHeight: "100%", flexShrink: 0, overflow: "hidden", backgroundColor: "#fffefa", borderTopWidth: 1, borderColor: "#e2e8f0" },
   pickerTabs: { height: 46, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingHorizontal: 12, backgroundColor: "#fffefa" },
   pickerTabsDark: { backgroundColor: "#101619", borderBottomWidth: 1, borderBottomColor: "#253137" },
   pickerTab: { minWidth: 118, height: 34, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, borderRadius: 12, backgroundColor: "#f1f4f8", paddingHorizontal: 14 },
   pickerTabDark: { backgroundColor: "#1e272b" },
   pickerTabActive: { backgroundColor: "#e5efff" },
  pickerBackspace: { width: 40, height: 34, borderRadius: 10, backgroundColor: "#f2f5f9", alignItems: "center", justifyContent: "center", flexShrink: 0 },
   pickerTabText: { color: muted, fontSize: 13, fontWeight: "700" },
   pickerTabTextDark: { color: "#aab5c4" },
   pickerTabTextActive: { color: blue },
   pickerContent: { flex: 1, minHeight: 0, overflow: "hidden" },
  composer: { alignSelf: "stretch", minHeight: 48, minWidth: 0, maxWidth: "100%", flexDirection: "row", flexWrap: "nowrap", alignItems: "center", marginHorizontal: 10, marginBottom: 8, gap: 10, flexShrink: 0 },
  composerInputBar: { flex: 1, minWidth: 0, minHeight: 50, flexDirection: "row", alignItems: "center", backgroundColor: chatVisual.surface, paddingHorizontal: 8, paddingVertical: 2, borderWidth: 1, borderColor: chatVisual.border, borderRadius: 18, gap: 5, shadowColor: "#102042", shadowOffset: { width: 0, height: 2 }, shadowOpacity: .045, shadowRadius: 7, elevation: 2 },
  composerInputBarDark: { backgroundColor: "#1b2635", borderColor: "#344153" },
  composerIcon: { width: 37, height: 42, alignItems: "center", justifyContent: "center", flexShrink: 0 }, inputShell: { flex: 1, flexBasis: 0, flexShrink: 1, flexDirection: "row", alignItems: "flex-end", minWidth: 0, minHeight: 42, backgroundColor: "#f2f5f9", borderRadius: 21, paddingLeft: 11, paddingRight: 5 }, input: { flex: 1, flexBasis: 0, flexShrink: 1, minWidth: 0, maxHeight: 176, minHeight: 42, borderRadius: 21, backgroundColor: "transparent", paddingHorizontal: 3, paddingTop: 10, paddingBottom: 8, color: ink, fontSize: 16, lineHeight: 22, outlineStyle: "none" as any }, inputAttach: { width: 36, height: 42, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  sendButton: { width: 44, height: 44, borderRadius: 14, backgroundColor: blue, alignItems: "center", justifyContent: "center", overflow: "hidden", flexShrink: 0 }, recordButton: { width: 48, height: 48, borderRadius: 24, backgroundColor: blue, alignItems: "center", justifyContent: "center", flexShrink: 0, shadowColor: blue, shadowOffset: { width: 0, height: 3 }, shadowOpacity: .24, shadowRadius: 6, elevation: 4 }, recordButtonWeb: { touchAction: "none" as any }, sendLogo: { width: 37, height: 37, borderRadius: 19, backgroundColor: "#fff" },
   composerActionsBackdrop: { flex: 1, backgroundColor: "rgba(15,28,50,.35)", justifyContent: "flex-end" },
   composerActionsDismiss: { flex: 1 },
   composerActionsSheet: { backgroundColor: "#fff", borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 12, paddingTop: 4, paddingBottom: 22 },
   composerActionsSheetDark: { backgroundColor: "#111a24" },
   composerSheetTop: { height: 30, alignItems: "center", justifyContent: "center" },
   composerSheetHandle: { width: 40, height: 4, borderRadius: 3, backgroundColor: "#9aa4b2" },
   composerSilentToggle: { position: "absolute", right: 8, top: 0, width: 34, height: 30, alignItems: "center", justifyContent: "center" },
   composerActionGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-start" },
   composerActionTile: { width: "25%", minHeight: 82, alignItems: "center", justifyContent: "flex-start", paddingTop: 5 },
   composerActionIcon: { width: 58, height: 44, borderRadius: 22, borderWidth: 1, alignItems: "center", justifyContent: "center" },
   galleryActionIcon: { backgroundColor: "#f1f6ff", borderColor: "#dce8fa" },
   cameraActionIcon: { backgroundColor: "#fff3f8", borderColor: "#f9dfeb" },
   locationActionIcon: { backgroundColor: "#effbf7", borderColor: "#d4f2e8" },
   contactActionIcon: { backgroundColor: "#eff8ff", borderColor: "#d7edfb" },
   documentActionIcon: { backgroundColor: "#f5f1ff", borderColor: "#e4dafd" },
   composerActionLabel: { color: ink, fontSize: 12, fontWeight: "600", textAlign: "center", marginTop: 6 },
   composerActionLabelDark: { color: "#edf2f8" },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(15,28,50,.35)", justifyContent: "center", alignItems: "center", padding: 20 }, forwardModal: { backgroundColor: "#fff", borderRadius: 18, padding: 18, width: "100%", maxWidth: 380 }, modalTitle: { fontSize: 18, fontWeight: "800", color: ink, marginBottom: 12 }, targetRow: { minHeight: 48, borderBottomWidth: 1, borderColor: "#edf0f4", flexDirection: "row", alignItems: "center", justifyContent: "space-between" }, targetName: { color: ink, fontWeight: "700" }, deleteOption: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 11, borderBottomWidth: 1, borderColor: "#edf0f4" }, deleteCancel: { alignItems: "flex-end", paddingTop: 10 },
  copyToastWrap: { position: "absolute", bottom: 76, left: 0, right: 0, alignItems: "center", zIndex: 40 },
  copyToast: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "rgba(16,32,66,0.92)", paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999 },
  copyToastText: { color: "#fff", fontSize: 12, fontWeight: "700" },
});
