import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, AppState, BackHandler, FlatList, Image, Modal, Platform, RefreshControl, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, useWindowDimensions, View } from "react-native";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useLocalSearchParams, useRouter } from "expo-router";
import Svg, { Defs, LinearGradient as SvgLinearGradient, Path, Stop } from "react-native-svg";
import { useChat } from "@/src/chat/ChatContext";
import { api } from "@/src/api";
import { storage } from "@/src/utils/storage";
import { mergeChatAppearance, readChatAppearanceCache } from "./chatAppearance";
import { messengerApi, protectedFileUrl } from "./api";
import { useConversations } from "./useConversations";
import type { ChatStatus, Conversation, Message, MessengerCapabilities, Person } from "./types";
import ConversationThread from "./ConversationThread";
import ConversationDetails from "./ConversationDetails";
import PublicChannelsModal from "./PublicChannelsModal";
import ProfilePhotoViewer from "./ProfilePhotoViewer";
import ChatCameraModal from "./ChatCameraModal";
import HomeCameraCaptureModal from "./HomeCameraCaptureModal";
import { ContactsPanel, FeedPanel, ProfilePanel } from "./CommunityPanels";
import { useNavigationTransition } from "./NavigationTransition";
import { useBackLayer } from "./useBackNavigation";
import { normalizeSpvUsername } from "./userLinks";
import { setActiveNotificationConversation } from "./notificationRuntime";
import { wasChatExplicitlyLoggedOut } from "@/src/chat/chatLaunchState";
import { chatVisual } from "./chatVisualTokens";
import { floatingBottomNavStyles } from "@/src/components/floatingBottomNavStyles";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { sortConversations } from "./conversationOrder";
import { getConversationPreview, getOutgoingReceiptStatus } from "./messagePreview";
import { removeCachedConversationMessages, saveCachedConversations } from "./offlineCache";
import {
  getConversationListScrollStorageKey,
  normalizeConversationListScrollOffset,
  normalizeConversationListScrollState,
  type ConversationListScrollState,
} from "./conversationListPosition";
import { confirmAndroidAppExit, resolveAndroidBackAction } from "@/src/navigation/androidBack";
import { hasChatAccessCode, removeChatAccessCode } from "./chatAccessCode";
import { ChatAccessLockScreen } from "./PrivacySecuritySettings";
import {
  loadChatFolders,
  matchesChatFolder,
  subscribeToChatFolders,
  type ChatFolder,
} from "./chatFolders";

const logo = require("../../assets/images/spiloveure-logo-ui.png");
const blue = chatVisual.brand, ink = chatVisual.ink, muted = "#8993a4";
type Filter = "Tous" | "Messages privés" | "Groupes" | "Canaux";
type Tab = "Échanges" | "Contacts" | "Actus" | "Profil";
const filters: Filter[] = ["Tous", "Messages privés", "Groupes", "Canaux"];

export default function MessengerScreen() {
  const router = useRouter();
  const [webViewport, setWebViewport] = useState<{ top: number; height: number } | null>(null);
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined" || typeof document === "undefined") return;
    const visualViewport = window.visualViewport;
    const html = document.documentElement;
    const body = document.body;
    const originalHtmlOverflow = html.style.overflow;
    const originalHtmlHeight = html.style.height;
    const originalBodyOverflow = body.style.overflow;
    const originalBodyHeight = body.style.height;
    const originalScrollY = window.scrollY;

    // Keep Safari from scrolling the whole document to reveal the focused input.
    // The chat itself is resized to the visible viewport below, above the keyboard.
    html.style.overflow = "hidden";
    html.style.height = "100%";
    body.style.overflow = "hidden";
    body.style.height = "100%";

    const measureViewport = () => {
      const next = {
        top: Math.max(0, Math.round(visualViewport?.offsetTop ?? 0)),
        height: Math.max(1, Math.round(visualViewport?.height ?? window.innerHeight)),
      };
      setWebViewport(previous => previous?.top === next.top && previous.height === next.height ? previous : next);
      if (window.scrollY !== 0) window.scrollTo(0, 0);
    };
    measureViewport();
    visualViewport?.addEventListener("resize", measureViewport);
    visualViewport?.addEventListener("scroll", measureViewport);
    window.addEventListener("resize", measureViewport);
    window.addEventListener("orientationchange", measureViewport);

    return () => {
      visualViewport?.removeEventListener("resize", measureViewport);
      visualViewport?.removeEventListener("scroll", measureViewport);
      window.removeEventListener("resize", measureViewport);
      window.removeEventListener("orientationchange", measureViewport);
      html.style.overflow = originalHtmlOverflow;
      html.style.height = originalHtmlHeight;
      body.style.overflow = originalBodyOverflow;
      body.style.height = originalBodyHeight;
      window.scrollTo(0, originalScrollY);
    };
  }, []);
  const params = useLocalSearchParams<{ invite?: string | string[]; username?: string | string[]; phone?: string | string[]; conversation?: string | string[]; message?: string | string[]; notificationAction?: string | string[] }>();
  const conversationParam = Array.isArray(params.conversation) ? params.conversation[0] : params.conversation;
  const messageParam = Array.isArray(params.message) ? params.message[0] : params.message;
  const notificationAction = Array.isArray(params.notificationAction) ? params.notificationAction[0] : params.notificationAction;
  const handledNotification = useRef<string | null>(null);
  const inviteParam = Array.isArray(params.invite) ? params.invite[0] : params.invite;
  const directUsernameParam = Array.isArray(params.username) ? params.username[0] : params.username;
  const directPhoneParam = Array.isArray(params.phone) ? params.phone[0] : params.phone;
  const handledInvite = useRef<string | null>(null);
  const handledUserLink = useRef<string | null>(null);
  const handledPhoneLink = useRef<string | null>(null);
  const { user, loading: chatLoading, sessionExpired, refresh: refreshChat, logout } = useChat();
  const previousChatUserId = useRef<string | null>(null);
  const navTransition = useNavigationTransition();
  const { items, setItems, loading, error, refresh, archived, setArchived, version, feedVersion, typingByConversation, readReceipts, markConversationReadLocal } = useConversations(user?.id);
  const [refreshingConversations, setRefreshingConversations] = useState(false);
  const refreshConversationList = useCallback(async () => {
    if (refreshingConversations) return;
    setRefreshingConversations(true);
    try {
      await refresh();
    } finally {
      setRefreshingConversations(false);
    }
  }, [refresh, refreshingConversations]);
  const conversationListScrollRef = useRef<FlatList<Conversation> | null>(null);
  const conversationListScrollPositions = useRef(new Map<string, number>());
  const conversationListUserScrolledKey = useRef<string | null>(null);
  const pendingConversationListScrollSave = useRef<{ key: string; scrollState: ConversationListScrollState } | null>(null);
  const conversationListScrollSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { width } = useWindowDimensions();
  const { bottom: bottomInset } = useSafeAreaInsets();
  const wide = width >= 760;
  const [photoPreview, setPhotoPreview] = useState<{ uri: string; label: string } | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deletingSelected, setDeletingSelected] = useState(false);
  const longPressHandledRef = useRef(false);
  const selectionActive = selectedIds.length > 0;
  const toggleSelectConversation = (conversationId: string) => {
    setSelectedIds(previous => previous.includes(conversationId)
      ? previous.filter(id => id !== conversationId)
      : [...previous, conversationId]);
  };
  const clearSelection = () => {
    setSelectedIds([]);
    setDeleteConfirmOpen(false);
  };
  useEffect(() => {
    const previousId = previousChatUserId.current;
    const currentId = user?.id || null;
    if (previousId && currentId !== previousId) {
      setActiveNotificationConversation(null);
      setSelectedIds([]);
      setDeleteConfirmOpen(false);
      setSelected(null);
      setSelectedMessageId(null);
      setSelectedMessageConversationId(null);
      setPhotoPreview(null);
    }
    previousChatUserId.current = currentId;
  }, [user?.id]);
  const deleteSelectedConversations = async () => {
    if (!selectedIds.length || deletingSelected) return;
    setDeletingSelected(true);
    setActionError("");
    const targets = items.filter(item => selectedIds.includes(item.id));
    const deletedIds: string[] = [];
    let firstError = "";
    try {
      for (const target of targets) {
        try {
          if ((target.kind === "group" || target.kind === "channel") && target.owner_id !== user?.id) {
            await messengerApi.leaveConversation(target.id);
          } else {
            await messengerApi.deleteConversation(target.id);
          }
          deletedIds.push(target.id);
          if (user?.id) void removeCachedConversationMessages(user.id, target.id);
        } catch (e: any) {
          if (!firstError) firstError = e?.detail || "Impossible de supprimer certaines discussions.";
        }
      }
      if (deletedIds.length) {
        const deletedSet = new Set(deletedIds);
        setItems(previous => previous.filter(row => !deletedSet.has(row.id)));
        if (selected && deletedSet.has(selected.id)) {
          setSelected(null);
          setSelectedMessageId(null);
          setSelectedMessageConversationId(null);
        }
      }
      if (firstError) setActionError(firstError);
      setSelectedIds(previous => previous.filter(id => !deletedIds.includes(id)));
      setDeleteConfirmOpen(false);
      await refresh();
    } finally {
      setDeletingSelected(false);
    }
  };
  const [reduceMotion, setReduceMotion] = useState(false);
  const [logoutMarkerChecked, setLogoutMarkerChecked] = useState(false);
  const [explicitlyLoggedOut, setExplicitlyLoggedOut] = useState(false);
  useEffect(() => {
    let active = true;
    void wasChatExplicitlyLoggedOut().then(loggedOut => {
      if (!active) return;
      setExplicitlyLoggedOut(loggedOut);
      setLogoutMarkerChecked(true);
      if (loggedOut) {
        if (directUsernameParam) {
          const returnTo = `/messenger?username=${encodeURIComponent(directUsernameParam)}`;
          router.replace(`/verify-email?source=chat&expired=1&returnTo=${encodeURIComponent(returnTo)}` as any);
        } else {
          router.replace("/(auth)/login" as any);
        }
      }
    });
    return () => { active = false; };
  }, [directUsernameParam, router]);
  useEffect(() => { if (!chatLoading) void refreshChat(); }, [chatLoading, refreshChat]);
  useEffect(() => {
    if (!user?.id) return;
    let active = true;
    const load = async () => {
      const [server, cache] = await Promise.all([
        api.get<{ appearance?: "light" | "dark"; reduce_motion?: boolean }>("/messenger/settings").catch(() => undefined),
        readChatAppearanceCache(user.id),
      ]);
      if (!active) return;
      setAppearance(mergeChatAppearance(server, cache).appearance);
      setReduceMotion(Boolean(server?.reduce_motion));
    };
    void load();
    return () => { active = false; };
  }, [user?.id]);
  useEffect(() => {
    if (typeof document === "undefined") return;
    const style = document.createElement("style");
    style.dataset.spvAccessibility = "true";
    style.textContent = `
      [data-testid^="messenger-"]:focus-visible,
      [data-testid^="profile-settings-"]:focus-visible,
      [data-testid^="chat-list-"]:focus-visible {
        outline: 3px solid #c99a45 !important;
        outline-offset: 3px !important;
        z-index: 20;
      }
      [data-testid^="messenger-"]:hover { transition: opacity 120ms ease, transform 120ms ease; }
      .spv-chat-reduce-motion *, .spv-chat-reduce-motion *::before, .spv-chat-reduce-motion *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; }
    `;
    document.head.appendChild(style);
    document.documentElement.classList.toggle("spv-chat-reduce-motion", reduceMotion);
    return () => {
      document.documentElement.classList.remove("spv-chat-reduce-motion");
      style.remove();
    };
  }, [reduceMotion]);
  useEffect(() => {
    if (!sessionExpired || !logoutMarkerChecked || explicitlyLoggedOut) return;
    const returnTo = directUsernameParam
      ? `/messenger?username=${encodeURIComponent(directUsernameParam)}`
      : "/messenger";
    router.replace(`/verify-email?source=chat&expired=1&returnTo=${encodeURIComponent(returnTo)}` as any);
  }, [sessionExpired, directUsernameParam, router, logoutMarkerChecked, explicitlyLoggedOut]);
  const [tab, setTab] = useState<Tab>("Échanges");
  const [filter, setFilter] = useState<Filter>("Tous");
  const [chatFolders, setChatFolders] = useState<ChatFolder[]>([]);
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [foldersReadyFor, setFoldersReadyFor] = useState<string | null>(null);
  const [filterReadyFor, setFilterReadyFor] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const conversationListScrollKey = user?.id
    ? getConversationListScrollStorageKey(user.id, activeFolderId || filter, archived, query)
    : "";
  const [conversationListScrollRestore, setConversationListScrollRestore] = useState<{ key: string; offset: number } | null>(null);
  useEffect(() => {
    if (!conversationListScrollKey) {
      setConversationListScrollRestore(null);
      return;
    }
    let active = true;
    const inMemoryOffset = conversationListScrollPositions.current.get(conversationListScrollKey);
    if (inMemoryOffset !== undefined) {
      setConversationListScrollRestore({ key: conversationListScrollKey, offset: inMemoryOffset });
    } else {
      void storage.getItem<ConversationListScrollState>(
        conversationListScrollKey,
        { offset: 0, userScrolled: false },
      ).then(value => {
        if (!active) return;
        if (conversationListUserScrolledKey.current === conversationListScrollKey) {
          const currentOffset = conversationListScrollPositions.current.get(conversationListScrollKey) ?? 0;
          setConversationListScrollRestore({ key: conversationListScrollKey, offset: currentOffset });
          return;
        }
        const offset = normalizeConversationListScrollState(value).offset;
        conversationListScrollPositions.current.set(conversationListScrollKey, offset);
        setConversationListScrollRestore({ key: conversationListScrollKey, offset });
      });
    }
    return () => { active = false; };
  }, [conversationListScrollKey]);
  const flushConversationListScrollSave = useCallback(() => {
    if (conversationListScrollSaveTimer.current) {
      clearTimeout(conversationListScrollSaveTimer.current);
      conversationListScrollSaveTimer.current = null;
    }
    const pending = pendingConversationListScrollSave.current;
    if (!pending) return;
    pendingConversationListScrollSave.current = null;
    void storage.setItem(pending.key, pending.scrollState);
  }, []);
  useEffect(() => () => {
    if (pendingConversationListScrollSave.current?.key === conversationListScrollKey) {
      flushConversationListScrollSave();
    }
  }, [conversationListScrollKey, flushConversationListScrollSave]);
  const markConversationListUserScroll = useCallback(() => {
    if (conversationListScrollKey) conversationListUserScrolledKey.current = conversationListScrollKey;
  }, [conversationListScrollKey]);
  const saveConversationListScroll = useCallback((event: any) => {
    if (!conversationListScrollKey) return;
    if (conversationListUserScrolledKey.current !== conversationListScrollKey) return;
    const offset = normalizeConversationListScrollOffset(event.nativeEvent.contentOffset?.y);
    conversationListScrollPositions.current.set(conversationListScrollKey, offset);
    pendingConversationListScrollSave.current = {
      key: conversationListScrollKey,
      scrollState: { offset, userScrolled: true },
    };
    if (conversationListScrollSaveTimer.current) clearTimeout(conversationListScrollSaveTimer.current);
    conversationListScrollSaveTimer.current = setTimeout(flushConversationListScrollSave, 250);
  }, [conversationListScrollKey, flushConversationListScrollSave]);
  const restoreConversationListScroll = useCallback(() => {
    if (conversationListScrollRestore?.key !== conversationListScrollKey) return;
    const offset = conversationListScrollPositions.current.get(conversationListScrollKey)
      ?? conversationListScrollRestore.offset;
    conversationListScrollRef.current?.scrollToOffset({ offset, animated: false });
  }, [conversationListScrollKey, conversationListScrollRestore]);
  useEffect(() => {
    if (conversationListScrollRestore?.key !== conversationListScrollKey) return;
    const frame = requestAnimationFrame(restoreConversationListScroll);
    return () => cancelAnimationFrame(frame);
  }, [conversationListScrollKey, conversationListScrollRestore, restoreConversationListScroll]);
  useEffect(() => {
    if (Platform.OS !== "web" || tab !== "Échanges" || !conversationListScrollKey) return;
    const listRef = conversationListScrollRef.current as any;
    const node = listRef?.getScrollableNode?.()
      || listRef?._listRef?.getScrollableNode?.()
      || listRef?._listRef?._scrollRef?.getScrollableNode?.();
    if (!node?.addEventListener) return;
    const markUserWheel = () => { conversationListUserScrolledKey.current = conversationListScrollKey; };
    node.addEventListener("wheel", markUserWheel, { passive: true });
    return () => node.removeEventListener("wheel", markUserWheel);
  }, [conversationListScrollKey, tab, loading]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [selected, setSelected] = useState<Conversation | null>(null);
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [selectedMessageConversationId, setSelectedMessageConversationId] = useState<string | null>(null);
  const selectedUserId = useRef(user?.id);
  useEffect(() => {
    if (selectedUserId.current !== user?.id) {
      selectedUserId.current = user?.id;
      setSelected(null);
      setSelectedMessageId(null);
      setSelectedMessageConversationId(null);
      return;
    }
    if (selected?.id) markConversationReadLocal(selected.id);
  }, [selected?.id, user?.id, markConversationReadLocal]);
  const [appearance, setAppearance] = useState<"light" | "dark">("light");
  const [accessCodeLoading, setAccessCodeLoading] = useState(false);
  const [accessCodeEnabled, setAccessCodeEnabled] = useState(false);
  const [chatLocked, setChatLocked] = useState(false);
  const [notificationReplyTarget, setNotificationReplyTarget] = useState<string | null>(null);
  useEffect(() => {
    if (!user?.id) {
      setAccessCodeLoading(false);
      setAccessCodeEnabled(false);
      setChatLocked(false);
      return;
    }
    let active = true;
    setAccessCodeLoading(true);
    hasChatAccessCode(user.id).then(enabled => {
      if (!active) return;
      setAccessCodeEnabled(enabled);
      setChatLocked(enabled);
    }).catch(() => {
      if (active) setAccessCodeEnabled(false);
    }).finally(() => {
      if (active) setAccessCodeLoading(false);
    });
    return () => { active = false; };
  }, [user?.id]);
  useEffect(() => {
    if (!user?.id || !accessCodeEnabled) return;
    const lock = () => setChatLocked(true);
    const subscription = AppState.addEventListener("change", state => {
      if (state === "background" || state === "inactive") lock();
    });
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") lock();
    };
    if (Platform.OS === "web" && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    return () => {
      subscription.remove();
      if (Platform.OS === "web" && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [user?.id, accessCodeEnabled]);
  useEffect(() => {
    if (Platform.OS !== "web" || process.env.EXPO_PUBLIC_CAPACITOR_NATIVE !== "1") return;
    const onBack = (event: Event) => {
      if (!selected) return;
      event.preventDefault();
      setSelected(null);
      setSelectedMessageId(null);
      setSelectedMessageConversationId(null);
      setNotificationReplyTarget(null);
    };
    // Capture runs before the root's route-navigation handler.
    window.addEventListener("spv-capacitor-back", onBack, true);
    return () => window.removeEventListener("spv-capacitor-back", onBack, true);
  }, [selected]);
  useEffect(() => {
    if (tab !== "Échanges" && selectedIds.length) {
      setSelectedIds([]);
      setDeleteConfirmOpen(false);
    }
  }, [tab, selectedIds.length]);
  useBackLayer(!!selected, () => {
    setSelected(null);
    setSelectedMessageId(null);
    setSelectedMessageConversationId(null);
    setNotificationReplyTarget(null);
  });
  useBackLayer(searchOpen, () => { setSearchOpen(false); setQuery(""); });
  useBackLayer(deleteConfirmOpen, () => { if (!deletingSelected) setDeleteConfirmOpen(false); });
  useBackLayer(selectedIds.length > 0, () => { setSelectedIds([]); setDeleteConfirmOpen(false); });
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (selectedIds.length) {
        setSelectedIds([]);
        setDeleteConfirmOpen(false);
        return true;
      }
      const action = resolveAndroidBackAction({
        scope: "messenger",
        isMessengerRoute: true,
        hasOpenConversation: !!selected,
        canGoBack: router.canGoBack(),
      });
      if (action === "close-conversation") {
        setSelected(null);
        setSelectedMessageId(null);
        setSelectedMessageConversationId(null);
        setNotificationReplyTarget(null);
        return true;
      }
      if (action === "navigate-back") return false;
      confirmAndroidAppExit();
      return true;
    });
    return () => subscription.remove();
  }, [router, selected, selectedIds.length]);
  useEffect(() => {
    setActiveNotificationConversation(tab === "Échanges" ? selected?.id || null : null);
    return () => setActiveNotificationConversation(null);
  }, [tab, selected?.id]);
  useEffect(() => {
    // React Native also defines window (= global), without browser DOM events.
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const onUnread = (event: Event) => {
      const cid = (event as CustomEvent).detail?.conversationId;
      setSelected(previous => previous?.id === cid ? null : previous);
    };
    const onRefresh = () => { void refresh(); };
    window.addEventListener("spv-chat-mark-unread", onUnread);
    window.addEventListener("spv-chat-inbox-refresh", onRefresh);
    return () => {
      window.removeEventListener("spv-chat-mark-unread", onUnread);
      window.removeEventListener("spv-chat-inbox-refresh", onRefresh);
    };
  }, [refresh]);
  useEffect(() => {
    if (!conversationParam) { handledNotification.current = null; return; }
    if (!user?.id) return;
    const key = `${conversationParam}:${notificationAction || "open"}:${messageParam || ""}`;
    if (handledNotification.current === key) return;
    handledNotification.current = key;
    let cancelled = false;
    void (async () => {
      try {
        if (notificationAction === "unread") {
          setSelected(null);
          await api.post(`/messenger/conversations/${encodeURIComponent(conversationParam)}/unread`, {});
          await refresh();
        } else {
          const conversation = await messengerApi.conversation(conversationParam);
          if (cancelled) return;
          setNotificationReplyTarget(notificationAction === "reply" ? conversationParam : null);
          setSelectedMessageId(messageParam || null);
          setSelectedMessageConversationId(messageParam ? conversationParam : null);
          setSelected(conversation);
          setTab("Échanges");
        }
        if (!cancelled) router.setParams({ conversation: "", notificationAction: "" });
      } catch (failure: any) {
        if (!cancelled) setActionError(failure?.detail || "La discussion demandée est indisponible.");
      }
    })();
    return () => { cancelled = true; };
  }, [conversationParam, messageParam, notificationAction, user?.id, refresh, router]);
  const [creationOpen, setCreationOpen] = useState(false);
  const [kind, setKind] = useState<"private" | "group" | "channel">("private");
  const [isPublic, setIsPublic] = useState(false);
  const [title, setTitle] = useState("");
  const [personQuery, setPersonQuery] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [searchPeople, setSearchPeople] = useState<Person[]>([]);
  const [searchPeopleLoading, setSearchPeopleLoading] = useState(false);
  const [chosen, setChosen] = useState<Person[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [publicChannelsOpen, setPublicChannelsOpen] = useState(false);
  const [homeCameraOpen, setHomeCameraOpen] = useState(false);
  const [homeCapturedFile, setHomeCapturedFile] = useState<File | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  useBackLayer(detailsOpen, () => setDetailsOpen(false));
  useBackLayer(creationOpen, () => setCreationOpen(false));
  useBackLayer(menuOpen, () => setMenuOpen(false));
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [statusAuthorIds, setStatusAuthorIds] = useState<Set<string>>(new Set());
  const [statusUnreadAuthorIds, setStatusUnreadAuthorIds] = useState<Set<string>>(new Set());
  const [requestedStatusAuthor, setRequestedStatusAuthor] = useState<string | null>(null);
  const [requestedStatusId, setRequestedStatusId] = useState<string | null>(null);
  const [statusReturnTab, setStatusReturnTab] = useState<Tab | null>(null);
  const [unreadNewsCount, setUnreadNewsCount] = useState(0);
  const [rowMenu, setRowMenu] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<MessengerCapabilities | null>(null);
  const filterStorageKey = user?.id ? `spv_messenger_filter_v1:${user.id}` : "";
  useEffect(() => {
    if (!user?.id || !inviteParam || handledInvite.current === inviteParam) return;
    handledInvite.current = inviteParam;
    void api.post<Conversation>(`/messenger/invites/${encodeURIComponent(inviteParam)}/join`, {})
      .then(joined => {
        setSelected(joined);
        setTab("Échanges");
        setActionError("");
        void refresh();
        router.replace("/messenger" as any);
      })
      .catch((e: any) => {
        setActionError(e?.detail || "Le lien d’invitation ne fonctionne plus.");
        router.replace("/messenger" as any);
      });
  }, [inviteParam, user?.id, refresh, router]);
  const refreshStatusAuthors = useCallback(async () => {
    if (!user?.id) {
      setStatusAuthorIds(new Set());
      setStatusUnreadAuthorIds(new Set());
      return;
    }
    try {
      const rows = await api.get<ChatStatus[]>("/messenger/statuses");
      setStatusAuthorIds(new Set(rows.map(status => status.author_id)));
      setStatusUnreadAuthorIds(new Set(rows.filter(status => status.author_id !== user.id && !status.viewed_by_me).map(status => status.author_id)));
      const pendingOwnStatusMedia = rows
        .filter(status => status.author_id === user.id)
        .flatMap(status => status.attachments || [])
        .filter(file => Boolean(file.id) && !file.view_once && /^(image|video|audio)\//i.test(file.mime));
      const preloadWorker = async () => {
        while (pendingOwnStatusMedia.length) {
          const file = pendingOwnStatusMedia.shift();
          if (!file) continue;
          await protectedFileUrl(file.id, {
            scope: "stories",
            mime: file.mime,
            name: file.name,
            stream: false,
            userId: user.id,
          }).catch(() => undefined);
        }
      };
      void Promise.all([preloadWorker(), preloadWorker()]);
    } catch {
      setStatusAuthorIds(new Set());
      setStatusUnreadAuthorIds(new Set());
    }
  }, [user?.id]);
  useEffect(() => { void refreshStatusAuthors(); }, [refreshStatusAuthors, feedVersion]);
  useEffect(() => {
    if (!user?.id) { setUnreadNewsCount(0); return; }
    let active = true;
    api.get<{ count: number }>("/messenger/feed/unread-count")
      .then(result => { if (active) setUnreadNewsCount(result.count || 0); })
      .catch(() => { if (active) setUnreadNewsCount(0); });
    return () => { active = false; };
  }, [user?.id, feedVersion]);
  useEffect(() => {
    if (!user?.id) { setFilter("Tous"); setFilterReadyFor(null); return; }
    let active = true;
    const userId = user.id;
    const key = `spv_messenger_filter_v1:${userId}`;
    setFilter("Tous");
    setFilterReadyFor(null);
    void storage.getItem<string>(key, "Tous").then(saved => {
      if (!active) return;
      setFilter(filters.find(option => option === saved) || "Tous");
      setFilterReadyFor(userId);
    });
    return () => { active = false; };
  }, [user?.id]);
  useEffect(() => {
    const userId = user?.id;
    if (!userId) {
      setChatFolders([]);
      setActiveFolderId(null);
      setFoldersReadyFor(null);
      return;
    }
    let active = true;
    const activeFolderKey = `spv_messenger_active_folder_v1:${encodeURIComponent(userId)}`;
    setChatFolders([]);
    setActiveFolderId(null);
    setFoldersReadyFor(null);
    const unsubscribe = subscribeToChatFolders(userId, folders => {
      if (active) setChatFolders(folders);
    });
    void loadChatFolders(userId).then(async folders => {
      if (!active) return;
      setChatFolders(folders);
      const savedFolderId = await storage.getItem<string>(activeFolderKey, "");
      if (!active) return;
      setActiveFolderId(folders.some(folder => folder.id === savedFolderId) ? savedFolderId : null);
      setFoldersReadyFor(userId);
    }).catch(() => {
      if (!active) return;
      setChatFolders([]);
      setActiveFolderId(null);
      setFoldersReadyFor(userId);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [user?.id]);
  useEffect(() => {
    if (!user?.id || foldersReadyFor !== user.id) return;
    const activeFolderKey = `spv_messenger_active_folder_v1:${encodeURIComponent(user.id)}`;
    void storage.setItem(activeFolderKey, activeFolderId || "");
  }, [activeFolderId, foldersReadyFor, user?.id]);
  useEffect(() => {
    if (!user?.id || foldersReadyFor !== user.id || !activeFolderId) return;
    if (chatFolders.some(folder => folder.id === activeFolderId)) return;
    setActiveFolderId(null);
  }, [activeFolderId, chatFolders, foldersReadyFor, user?.id]);
  useEffect(() => {
    if (user?.id && filterReadyFor === user.id) void storage.setItem(filterStorageKey, filter);
  }, [filter, filterReadyFor, filterStorageKey, user?.id]);
  useEffect(() => { messengerApi.capabilities().then(setCapabilities).catch(() => setCapabilities(null)); }, []);
  useEffect(() => {
    if (!selected) return;
    const fresh = items.find(item => item.id === selected.id);
    if (fresh && fresh !== selected) setSelected(fresh);
  }, [items, selected]);
  useEffect(() => {
    const q = personQuery.trim();
    if (q.length < 2) { setPeople([]); return; }
    let current = true;
    const timer = setTimeout(() => messengerApi.people(q).then(result => current && setPeople(result.filter(person => person.id !== user?.id))).catch((e: any) => current && setActionError(e?.detail || "Recherche impossible.")), 250);
    return () => { current = false; clearTimeout(timer); };
  }, [personQuery, user?.id]);
  useEffect(() => {
    const q = query.trim();
    if (!searchOpen || q.length < 2) { setSearchPeople([]); setSearchPeopleLoading(false); return; }
    let current = true;
    setSearchPeopleLoading(true);
    const timer = setTimeout(() => messengerApi.people(q)
      .then(result => current && setSearchPeople(result.filter(person => person.id !== user?.id)))
      .catch((e: any) => current && setActionError(e?.detail || "Recherche de membres impossible."))
      .finally(() => current && setSearchPeopleLoading(false)), 250);
    return () => { current = false; clearTimeout(timer); };
  }, [query, searchOpen, user?.id]);
  const visible = useMemo(() => {
    const activeFolder = chatFolders.find(folder => folder.id === activeFolderId);
    return sortConversations(items.filter(item => {
    const matchesFilter = activeFolder
      ? matchesChatFolder(activeFolder, item)
      : filter === "Tous"
        || (filter === "Messages privés" && item.kind === "private")
        || (filter === "Groupes" && item.kind === "group")
        || (filter === "Canaux" && item.kind === "channel");
    const q = query.trim().toLowerCase();
    return matchesFilter && (!q || item.title.toLowerCase().includes(q) || item.last_message?.text?.toLowerCase().includes(q));
    }));
  }, [items, filter, query, chatFolders, activeFolderId]);
  const handleMessageSent = useCallback((message: Message) => {
    const ownerId = user?.id;
    setItems(previous => {
      if (!previous.some(row => row.id === message.conversation_id)) return previous;
      const next = sortConversations(previous.map(row => row.id === message.conversation_id
        ? { ...row, last_message: message, updated_at: message.created_at }
        : row));
      if (ownerId) void saveCachedConversations(ownerId, next, archived);
      return next;
    });
  }, [archived, setItems, user?.id]);

  const closeSearch = () => {
    setSearchOpen(false);
    setQuery("");
    setSearchPeople([]);
  };
  const openSearch = () => {
    setQuery("");
    setSearchPeople([]);
    setSearchOpen(true);
  };
  const goHome = () => {
    navTransition.toHome(() => router.replace("/account-access?source=chat" as any));
  };
  const createPrivate = (person: Person) => {
    setBusy(true); setActionError("");
    return messengerApi.createConversation({ kind: "private", member_ids: [person.id] }).then(result => {
      setSelected(result); setCreationOpen(false); setChosen([]); setPersonQuery(""); setSearchOpen(false); setQuery(""); setTab("Échanges"); refresh();
    }).catch((e: any) => setActionError(e?.detail || "Conversation impossible à créer.")).finally(() => setBusy(false));
  };
  const replyToStatus = async (authorId: string, text: string, statusId: string, voice?: Blob) => {
    const conversation = await messengerApi.createConversation({ kind: "private", member_ids: [authorId] });
    const attachments = voice ? [await messengerApi.file(
      conversation.id,
      new File([voice], `reponse-statut-${Date.now()}.${voice.type.includes("ogg") ? "ogg" : voice.type.includes("mp4") ? "m4a" : "webm"}`, {
        type: voice.type || "audio/webm",
      }),
      undefined,
      false,
      false,
      "private",
      user?.id,
    )] : [];
    await messengerApi.send(conversation.id, {
      text,
      attachments,
      status_reply_id: statusId,
      client_id: `status-reply-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    });
    await refresh();
  };
  const openSpvUser = useCallback(async (rawUsername: string) => {
    const username = normalizeSpvUsername(rawUsername);
    if (username.length < 2) return;
    setBusy(true);
    setActionError("");
    try {
      const rows = await messengerApi.people(`SPV@${username}`);
      const person = rows.find(item => item.username.toLocaleLowerCase() === username.toLocaleLowerCase() && item.id !== user?.id);
      if (!person) throw new Error(`Aucun membre ne correspond à SPV@${username}.`);
      const conversation = await messengerApi.createConversation({ kind: "private", member_ids: [person.id] });
      setSelected(conversation);
      setTab("Échanges");
      setSearchOpen(false);
      setQuery("");
      await refresh();
    } catch (e: any) {
      setActionError(e?.detail || e?.message || "Impossible d’ouvrir cette conversation.");
    } finally {
      setBusy(false);
    }
  }, [refresh, user?.id]);
  const openPhoneNumber = useCallback(async (phone: string) => {
    const cleaned = phone.trim();
    if (cleaned.length < 7) {
      setActionError("Ce numéro de téléphone est invalide.");
      return;
    }
    setBusy(true);
    setActionError("");
    try {
      const match = await messengerApi.lookupPhone(cleaned);
      if (match.is_self) {
        setActionError("Ce numéro correspond à votre propre compte SPILOVEURE.");
        return;
      }
      if (!match.on_chat || !match.person) {
        setActionError("Ce numéro n’est pas sur SPILOVEURE Chat.");
        return;
      }
      const conversation = await messengerApi.createConversation({
        kind: "private",
        member_ids: [match.person.id],
      });
      setSelected(conversation);
      setTab("Échanges");
      setSearchOpen(false);
      setQuery("");
      await refresh();
    } catch (e: any) {
      setActionError(e?.detail || e?.message || "Impossible de vérifier ce numéro.");
    } finally {
      setBusy(false);
    }
  }, [refresh]);
  useEffect(() => {
    if (!directUsernameParam) {
      handledUserLink.current = null;
      return;
    }
    if (!user?.id || inviteParam || handledUserLink.current === directUsernameParam) return;
    handledUserLink.current = directUsernameParam;
    let active = true;
    void openSpvUser(directUsernameParam).finally(() => {
      // Clear only the consumed query parameter. Replacing the route can
      // remount the messenger and drop the conversation selected above.
      if (active) router.setParams({ username: "" } as any);
    });
    return () => { active = false; };
  }, [directUsernameParam, inviteParam, openSpvUser, router, user?.id]);
  useEffect(() => {
    if (!directPhoneParam) {
      handledPhoneLink.current = null;
      return;
    }
    if (!user?.id || inviteParam || handledPhoneLink.current === directPhoneParam) return;
    handledPhoneLink.current = directPhoneParam;
    let active = true;
    void openPhoneNumber(directPhoneParam).finally(() => {
      if (active) router.setParams({ phone: "" } as any);
    });
    return () => { active = false; };
  }, [directPhoneParam, inviteParam, openPhoneNumber, router, user?.id]);
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    const onPhoneOpen = (event: Event) => {
      const phone = (event as CustomEvent<{ phone?: string }>).detail?.phone;
      if (phone) void openPhoneNumber(phone);
    };
    window.addEventListener("spv-phone-open-chat", onPhoneOpen);
    return () => window.removeEventListener("spv-phone-open-chat", onPhoneOpen);
  }, [openPhoneNumber]);
  const saveContactAndConversation = async (person: Person) => {
    setBusy(true); setActionError("");
    try {
      await api.post(`/messenger/contacts/${encodeURIComponent(person.id)}`);
      const conversation = await messengerApi.createConversation({ kind: "private", member_ids: [person.id] });
      const pinned = await messengerApi.patchConversation(conversation.id, { pinned: true });
      setSelected(pinned); setCreationOpen(false); setSearchOpen(false); setQuery(""); setPersonQuery("");
      setTab("Échanges"); await refresh();
    } catch (e: any) { setActionError(e?.detail || "Impossible d’enregistrer le contact et la discussion."); }
    finally { setBusy(false); }
  };
  const createConversation = async () => {
    setBusy(true); setActionError("");
    try {
      const conversation = await messengerApi.createConversation({
        kind, ...(kind !== "private" ? { title: title.trim() } : {}),
        member_ids: chosen.map(person => person.id),
        ...(kind === "channel" ? { is_public: isPublic } : {}),
      });
      setSelected(conversation); setCreationOpen(false); setChosen([]); setTitle(""); setPersonQuery(""); setTab("Échanges"); await refresh();
    } catch (e: any) { setActionError(e?.detail || "Création impossible."); }
    finally { setBusy(false); }
  };
  const openCreate = (initial: "private" | "group" | "channel" = "private") => {
    if (initial !== "private") {
      setFilter(initial === "group" ? "Groupes" : "Canaux");
      setCreationOpen(false);
      setMenuOpen(false);
      setActionError("");
      return;
    }
    setKind(initial); setTitle(""); setChosen([]); setIsPublic(false); setPersonQuery(""); setCreationOpen(true); setMenuOpen(false); setActionError("");
  };
  const togglePerson = (person: Person) => setChosen(old => {
    if (old.some(p => p.id === person.id)) return old.filter(p => p.id !== person.id);
    if (old.length >= 199) { setActionError("Un groupe ou canal peut compter au maximum 200 membres, vous compris."); return old; }
    return [...old, person];
  });
  const openJoinedChannel = (conversation: Conversation) => {
    setPublicChannelsOpen(false); setSelected(conversation); setTab("Échanges"); chooseFilter("Canaux"); refresh();
  };
  const runPreference = async (item: Conversation, key: "muted" | "archived" | "pinned") => {
    const previousValue = item[key];
    const nextValue = !previousValue;
    const applyOptimisticValue = (rows: Conversation[], value: boolean) => {
      const updated = rows.map(row => row.id === item.id ? { ...row, [key]: value } : row);
      const visibleInCurrentList = key !== "archived" || value === archived;
      return sortConversations(visibleInCurrentList ? updated : updated.filter(row => row.id !== item.id));
    };
    setItems(current => applyOptimisticValue(current, nextValue));
    try {
      const saved = await messengerApi.patchConversation(item.id, { [key]: nextValue });
      setItems(current => {
        const updated = current.map(row => row.id === item.id ? { ...row, [key]: saved[key] } : row);
        const visibleInCurrentList = key !== "archived" || saved.archived === archived;
        return sortConversations(visibleInCurrentList ? updated : updated.filter(row => row.id !== item.id));
      });
      await refresh();
    } catch (e: any) {
      setItems(current => {
        const existing = current.find(row => row.id === item.id) || item;
        return applyOptimisticValue([...current.filter(row => row.id !== item.id), existing], previousValue);
      });
      setActionError(e?.detail || "Mise à jour impossible.");
    }
  };
  const unreadConversationCount = (name: Filter) => items.filter(item =>
    item.unread > 0 && (
      name === "Tous" ||
      (name === "Messages privés" && item.kind === "private") ||
      (name === "Groupes" && item.kind === "group") ||
      (name === "Canaux" && item.kind === "channel")
    )
  ).length;
  const chooseFilter = (name: Filter) => {
    setActiveFolderId(null);
    setFilter(name);
    if (user?.id) void storage.setItem(`spv_messenger_active_folder_v1:${encodeURIComponent(user.id)}`, "");
    if (user?.id) void storage.setItem(`spv_messenger_filter_v1:${user.id}`, name);
  };
  const chooseFolder = (folderId: string) => {
    setActiveFolderId(folderId);
    setFilter("Tous");
    if (user?.id) {
      void storage.setItem(`spv_messenger_active_folder_v1:${encodeURIComponent(user.id)}`, folderId);
      void storage.setItem(`spv_messenger_filter_v1:${user.id}`, "Tous");
    }
  };
  const openStatusFor = (authorId: string, statusId?: string) => {
    setStatusReturnTab(tab === "Actus" ? null : tab);
    setRequestedStatusAuthor(authorId);
    setRequestedStatusId(statusId || null);
    if (tab !== "Actus") setTab("Actus");
  };
  const closeRequestedStatus = () => {
    if (statusReturnTab) setTab(statusReturnTab);
    setStatusReturnTab(null);
    setRequestedStatusAuthor(null);
    setRequestedStatusId(null);
    void refreshStatusAuthors();
  };
  const renderConversation = (item: Conversation, onSelect?: () => void) => {
    const preview = getConversationPreview(item, user?.id);
    const receiptStatus = getOutgoingReceiptStatus(item.last_message, item.members, user?.id || "", readReceipts[item.id]);
    const otherPerson = item.is_saved
      ? item.member_profiles.find(person => person.id === user?.id)
      : item.member_profiles.find(person => person.id !== user?.id);
    const photo = item.photo || (item.kind === "private" ? otherPerson?.avatar : undefined);
    const statusAuthorId = item.kind === "private" && !item.is_saved ? otherPerson?.id : undefined;
    const hasActiveStatus = !!statusAuthorId && statusAuthorIds.has(statusAuthorId);
    const hasUnreadStatus = !!statusAuthorId && statusUnreadAuthorIds.has(statusAuthorId);
    const selectable = !onSelect;
    const isChecked = selectable && selectedIds.includes(item.id);
    const openConversation = () => onSelect ? onSelect() : setSelected(item);
    return <TouchableOpacity
      key={item.id}
      style={[styles.conversationRow, selected?.id === item.id && styles.rowSelected, isChecked && styles.rowChecked]}
      onLongPress={selectable ? () => {
        longPressHandledRef.current = true;
        toggleSelectConversation(item.id);
      } : undefined}
      delayLongPress={320}
      onPress={() => {
        if (longPressHandledRef.current) {
          longPressHandledRef.current = false;
          return;
        }
        if (selectable && selectionActive) {
          toggleSelectConversation(item.id);
          return;
        }
        openConversation();
      }}
      activeOpacity={0.82}
      accessibilityRole="button"
      accessibilityState={selectable && selectionActive ? { selected: isChecked } : undefined}
      accessibilityLabel={selectable && selectionActive
        ? `${isChecked ? "Désélectionner" : "Sélectionner"} la conversation ${item.title}`
        : `Ouvrir la conversation ${item.title}`}
      testID={`messenger-conversation-${item.id}`}
    >
      <View style={[styles.avatarRing, hasActiveStatus && (hasUnreadStatus ? styles.avatarRingUnread : styles.avatarRingSeen)]}>
        <TouchableOpacity style={[styles.rowAvatar, hasActiveStatus && styles.rowAvatarInside]} onPress={event => {
          event.stopPropagation();
          if (selectable && selectionActive) {
            toggleSelectConversation(item.id);
            return;
          }
          if (hasActiveStatus && statusAuthorId) openStatusFor(statusAuthorId);
          else if (photo) setPhotoPreview({ uri: photo, label: item.title });
        }} disabled={!photo && !hasActiveStatus && !(selectable && selectionActive)} activeOpacity={0.8} accessibilityRole={photo || hasActiveStatus || (selectable && selectionActive) ? "button" : undefined} accessibilityLabel={hasActiveStatus ? `Voir le statut de ${item.title}` : photo ? `Afficher la photo de ${item.title}` : `Profil de ${item.title}`} testID={`messenger-conversation-avatar-${item.id}`}>
          {photo ? <Image source={{ uri: photo }} style={[styles.rowPhoto, hasActiveStatus && styles.rowPhotoInside]} /> : <Text style={styles.rowAvatarLetter}>{item.title.slice(0, 1).toUpperCase()}</Text>}
          {item.kind === "private" && otherPerson?.online && !isChecked && <View style={styles.onlineDot} />}
          {isChecked && <View style={styles.selectedCheckBadge} testID={`messenger-conversation-checked-${item.id}`}><Ionicons name="checkmark" size={13} color="#fff" /></View>}
        </TouchableOpacity>
      </View>
      <View style={styles.rowMain}>
        <View style={styles.rowTop}>
          <View style={styles.rowOpenTitle}>
            <Text style={styles.rowTitle} numberOfLines={1}>{item.title}</Text>
            <Text style={styles.rowTime}>{item.last_message?.created_at ? new Date(item.last_message.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""}</Text>
          </View>
          <View style={styles.rowControls}>
            <TouchableOpacity onPress={event => { event.stopPropagation(); void runPreference(item, "pinned"); }} hitSlop={8} accessibilityRole="button" accessibilityLabel={item.pinned ? "Désenregistrer la discussion" : "Enregistrer la discussion"} testID={`messenger-pin-${item.id}`}><Ionicons name={item.pinned ? "bookmark" : "bookmark-outline"} size={16} color={item.pinned ? blue : muted} /></TouchableOpacity>
            <TouchableOpacity onPress={event => { event.stopPropagation(); setRowMenu(rowMenu === item.id ? null : item.id); }} hitSlop={8} accessibilityLabel="Autres options de la discussion"><Ionicons name="ellipsis-horizontal" size={16} color={muted} /></TouchableOpacity>
          </View>
        </View>
        <View style={styles.rowOpenPreview}>
          <View style={styles.rowBottom}>
            <View style={styles.previewRow}>
              {preview.icon ? (
                <Ionicons
                  name={preview.icon}
                  size={14}
                  color={item.unread > 0 ? blue : "#748198"}
                  style={styles.previewIcon}
                />
              ) : null}
              <Text style={[styles.preview, preview.isDraft && styles.draftText]} numberOfLines={1}>
                {preview.sender ? `${preview.sender} : ` : preview.isDraft ? "Brouillon : " : ""}{preview.label}
              </Text>
            </View>
            <View style={styles.rowMarkers}>
              {receiptStatus && <Ionicons
                name={receiptStatus === "pending" ? "time-outline" : receiptStatus === "sent" ? "checkmark" : "checkmark-done"}
                size={14}
                color={receiptStatus === "read" ? "#3288e8" : "#8290a4"}
                accessibilityLabel={receiptStatus === "read" ? "Lu" : receiptStatus === "delivered" ? "Distribué" : receiptStatus === "pending" ? "En attente d’envoi" : "Envoyé"}
                testID={`messenger-conversation-receipt-${item.id}`}
              />}
              {item.muted && <Ionicons name="notifications-off" size={13} color="#9ba4b3" />}
              {item.pinned && <Ionicons name="pin" size={13} color={blue} />}
              {item.unread > 0 && <View style={styles.unread} accessibilityLabel={`${item.unread} messages non lus`} testID={`messenger-conversation-unread-${item.id}`}><Text style={styles.unreadText}>{item.unread > 999 ? "999+" : item.unread}</Text></View>}
            </View>
          </View>
        </View>
        {rowMenu === item.id && <View style={styles.rowQuickActions}>
          <TouchableOpacity onPress={event => { event.stopPropagation(); void runPreference(item, "pinned"); }}><Text style={styles.quickText}>{item.pinned ? "Désépingler" : "Épingler"}</Text></TouchableOpacity>
          <TouchableOpacity onPress={event => { event.stopPropagation(); void runPreference(item, "muted"); }}><Text style={styles.quickText}>{item.muted ? "Activer le son" : "Sourdine"}</Text></TouchableOpacity>
          <TouchableOpacity onPress={event => { event.stopPropagation(); void runPreference(item, "archived"); }}><Text style={styles.quickText}>{item.archived ? "Restaurer" : "Archiver"}</Text></TouchableOpacity>
        </View>}
      </View>
    </TouchableOpacity>;
  };
  const chatList = <View style={[styles.listPanel, wide && styles.wideList, appearance === "dark" && { backgroundColor: "#111827" }]}>
    <LinearGradient colors={["#063ba8", "#0057ee"]} style={styles.header}>
      <View pointerEvents="none" style={styles.goldSwoop} testID="messenger-header-gold-swoop">
        <Svg width="100%" height="100%" viewBox="0 0 575 94" preserveAspectRatio="none">
          <Defs>
            <SvgLinearGradient
              id="messenger-header-panel-gradient"
              gradientUnits="userSpaceOnUse"
              x1="315"
              y1="47"
              x2="575"
              y2="47"
            >
              <Stop offset="0" stopColor="#003ea3" />
              <Stop offset=".4" stopColor="#033ea6" />
              <Stop offset=".52" stopColor="#0040ab" />
              <Stop offset="1" stopColor="#004cbf" />
            </SvgLinearGradient>
            <SvgLinearGradient
              id="messenger-header-gold-gradient"
              x1="0"
              y1="0"
              x2="0"
              y2="94"
              gradientUnits="userSpaceOnUse"
            >
              <Stop offset="0" stopColor="#d7e0eb" />
              <Stop offset=".18" stopColor="#d7d8c8" />
              <Stop offset=".36" stopColor="#ead79b" />
              <Stop offset=".62" stopColor="#e2bd68" />
              <Stop offset="1" stopColor="#d2a13d" />
            </SvgLinearGradient>
          </Defs>
          <Path
            d="M 315 94 C 342 91 354 74 374 54 C 400 28 425 20 455 10 C 468 6 480 2 490 0 L 575 0 L 575 94 Z"
            fill="url(#messenger-header-panel-gradient)"
          />
          <Path
            d="M 315 94 C 342 91 354 74 374 54 C 400 28 425 20 455 10 C 421 21 405 31 382 54 C 362 74 352 94 325 94 Z"
            fill="url(#messenger-header-gold-gradient)"
          />
        </Svg>
      </View>
      {selectionActive ? (
        <>
          <TouchableOpacity onPress={clearSelection} style={styles.headerIcon} testID="messenger-selection-close" accessibilityLabel="Annuler la sélection">
            <Ionicons name="close" size={23} color="#fff" />
          </TouchableOpacity>
          <Text style={styles.selectionCount} numberOfLines={1} testID="messenger-selection-count">
            {selectedIds.length} {selectedIds.length > 1 ? "sélectionnées" : "sélectionnée"}
          </Text>
          <TouchableOpacity
            onPress={() => setDeleteConfirmOpen(true)}
            disabled={deletingSelected}
            style={[styles.headerIcon, styles.headerDeleteIcon]}
            testID="messenger-selection-delete"
            accessibilityLabel="Supprimer les discussions sélectionnées"
          >
            {deletingSelected
              ? <ActivityIndicator size="small" color="#fff" />
              : <Ionicons name="trash-outline" size={22} color="#fff" />}
          </TouchableOpacity>
        </>
      ) : (
        <>
          <TouchableOpacity onPress={goHome} style={styles.brand} accessibilityLabel="Retourner à SPILOVEURE">
            <Image source={logo} style={styles.logo} resizeMode="contain" />
            <View><Text style={styles.brandTitle}>SPILOVEURE</Text><Text style={styles.brandSub}>Chat</Text></View>
          </TouchableOpacity>
          <TouchableOpacity onPress={openSearch} style={styles.headerIcon} testID="messenger-search-toggle" accessibilityLabel="Rechercher"><Ionicons name="search" size={23} color="#fff" /></TouchableOpacity>
          <TouchableOpacity onPress={() => setMenuOpen(true)} style={styles.headerIcon}><Ionicons name="ellipsis-vertical" size={21} color="#fff" /></TouchableOpacity>
        </>
      )}
    </LinearGradient>
    <View style={styles.filters} testID="messenger-filter-row">
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filtersContent}>
        {filters.map(name => {
          const disabledFeature = name === "Groupes" || name === "Canaux";
          const unread = disabledFeature ? 0 : unreadConversationCount(name);
          return <TouchableOpacity key={name} onPress={() => chooseFilter(name)} style={[styles.filter, name === "Messages privés" && styles.filterPrivate, !activeFolderId && filter === name && styles.filterActive]} accessibilityRole="button" accessibilityState={{ selected: !activeFolderId && filter === name }} accessibilityLabel={`${name}${unread ? `, ${unread} conversation${unread > 1 ? "s" : ""} non lue${unread > 1 ? "s" : ""}` : ""}`} testID={`messenger-filter-${name}`}>
            <Text style={[styles.filterText, !activeFolderId && filter === name && styles.filterActiveText, disabledFeature && styles.filterSoon]}>{name}</Text>
            {unread > 0 && <View style={styles.filterBadge} testID={`messenger-filter-unread-${name}`}><Text style={styles.filterBadgeText}>{unread > 99 ? "99+" : unread}</Text></View>}
          </TouchableOpacity>;
        })}
        {chatFolders.map(folder => {
          const selected = activeFolderId === folder.id;
          return (
            <TouchableOpacity
              key={folder.id}
              onPress={() => chooseFolder(folder.id)}
              style={[styles.folderFilter, selected && styles.filterActive]}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={`Dossier ${folder.name}`}
              testID={`messenger-folder-tab-${folder.id}`}
            >
              <Ionicons name="folder-outline" size={13} color={selected ? "#fff" : chatVisual.brand} />
              <Text numberOfLines={1} style={[styles.filterText, selected && styles.filterActiveText]}>{folder.name}</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
    {filter === "Canaux" && capabilities?.public_channels !== false && <TouchableOpacity onPress={() => setPublicChannelsOpen(true)} style={styles.discoverChannels} testID="messenger-channel-discovery" accessibilityLabel="Découvrir les canaux publics"><Ionicons name="compass-outline" size={17} color={blue} /><Text style={styles.discoverText}>Découvrir les canaux publics</Text></TouchableOpacity>}
    {archived && <View style={styles.archiveBanner}><Text style={styles.archiveText}>Conversations archivées</Text><TouchableOpacity onPress={() => setArchived(false)}><Text style={styles.quickText}>Retour</Text></TouchableOpacity></View>}
    {actionError ? <TouchableOpacity onPress={() => setActionError("")} style={styles.errorBanner}><Text style={styles.errorText}>{actionError}  ×</Text></TouchableOpacity> : null}
    {(filter === "Groupes" || filter === "Canaux") ? <View style={styles.featureSoon} testID={`messenger-${filter.toLowerCase()}-coming-soon`}>
      <View style={styles.emptyCircle}><Ionicons name={filter === "Groupes" ? "people-outline" : "megaphone-outline"} size={28} color={blue} /></View>
      <Text style={styles.emptyTitle}>Bientôt disponible</Text>
      <Text style={styles.emptyCopy}>Nous préparons les {filter.toLowerCase()}. Pour le moment, les messages privés sont disponibles.</Text>
      <TouchableOpacity onPress={() => chooseFilter("Messages privés")} style={styles.emptyButton}><Text style={styles.emptyButtonText}>Voir les messages privés</Text></TouchableOpacity>
    </View> : loading ? <View style={styles.loading}><View style={styles.skeleton} /><View style={styles.skeleton} /><View style={styles.skeleton} /></View>
      : error && !items.length ? <TouchableOpacity onPress={refresh} style={styles.emptyState}><Ionicons name="cloud-offline-outline" size={30} color={blue} /><Text style={styles.emptyTitle}>{error}</Text><Text style={styles.emptyLink}>Réessayer</Text></TouchableOpacity>
          : <>{error && <TouchableOpacity onPress={refresh} style={styles.errorBanner}><Text style={styles.errorText}>{error} · Réessayer</Text></TouchableOpacity>}{visible.length ? <FlatList
            ref={conversationListScrollRef}
            data={visible}
            refreshControl={
              <RefreshControl
                refreshing={refreshingConversations}
                onRefresh={() => void refreshConversationList()}
                tintColor={blue}
                colors={[blue]}
                testID="messenger-conversations-refresh"
              />
            }
            renderItem={({ item }) => renderConversation(item)}
            keyExtractor={item => item.id}
            initialNumToRender={12}
            maxToRenderPerBatch={10}
            updateCellsBatchingPeriod={50}
            windowSize={7}
            removeClippedSubviews={Platform.OS === "android"}
            onScroll={saveConversationListScroll}
            onScrollBeginDrag={markConversationListUserScroll}
            onTouchMove={markConversationListUserScroll}
            scrollEventThrottle={120}
            onContentSizeChange={restoreConversationListScroll}
            contentContainerStyle={{ paddingBottom: 220 + bottomInset }}
            style={{ flex: 1 }}
            testID="messenger-conversation-list"
          />
         : <View style={styles.emptyState}><View style={styles.emptyCircle}><Ionicons name="chatbubbles-outline" size={30} color={blue} /></View><Text style={styles.emptyTitle}>{query ? "Aucun échange trouvé" : archived ? "Aucune conversation archivée" : "Aucune conversation pour le moment"}</Text><Text style={styles.emptyCopy}>{query ? "Essayez un autre nom." : "Commencez une conversation avec un membre SPILOVEURE."}</Text><TouchableOpacity onPress={() => openCreate()} style={styles.emptyButton}><Text style={styles.emptyButtonText}>Nouveau message</Text></TouchableOpacity></View>}</>}
    <TouchableOpacity
      style={[styles.fab, { bottom: 160 + bottomInset }]}
      onPress={() => setHomeCameraOpen(true)}
      accessibilityRole="button"
      accessibilityLabel="Ouvrir la caméra"
      testID="messenger-home-camera-fab"
    >
      <MaterialCommunityIcons name="camera-outline" size={22} color="#fff" />
    </TouchableOpacity>
    <TouchableOpacity
      style={[styles.fab, { bottom: 102 + bottomInset }]}
      onPress={() => openCreate()}
      accessibilityRole="button"
      accessibilityLabel="Nouvelle conversation"
      testID="messenger-home-new-conversation-fab"
    >
      <MaterialCommunityIcons name="message-plus-outline" size={22} color="#fff" />
    </TouchableOpacity>
  </View>;

  const navItems: { key: Tab; icon: any; label: string }[] = [
    { key: "Échanges", icon: "chatbubbles", label: "Échanges" }, { key: "Contacts", icon: "people", label: "Contacts" },
    { key: "Actus", icon: "megaphone", label: "Actus" }, { key: "Profil", icon: "person", label: "Profil" },
  ];
  if (!logoutMarkerChecked || explicitlyLoggedOut || chatLoading || !user || accessCodeLoading) return <View style={styles.page}><View style={styles.emptyState}><View style={styles.loading}><View style={styles.skeleton} /><View style={styles.skeleton} /><View style={styles.skeleton} /></View><Text style={styles.emptyCopy}>Connexion sécurisée au Chat…</Text></View></View>;
  if (accessCodeEnabled && chatLocked) return (
    <ChatAccessLockScreen
      userId={user.id}
      onUnlock={() => setChatLocked(false)}
      onReset={async () => {
        try {
          if (await removeChatAccessCode(user.id)) {
            setAccessCodeEnabled(false);
            setChatLocked(false);
            await logout();
            router.replace("/(auth)/login" as any);
          }
        } catch {
          // Keep the lock in place if local code cleanup or sign-out fails.
        }
      }}
    />
  );
  return <View style={[
    styles.page,
    appearance === "dark" && { backgroundColor: "#0b1220" },
    Platform.OS === "web" && webViewport && {
      position: "fixed",
      top: webViewport.top,
      left: 0,
      right: 0,
      width: "100%",
      height: webViewport.height,
      minHeight: 0,
      flex: 0,
      overflow: "hidden",
    } as any,
  ]}>
    <View style={[styles.workspace, selected && styles.workspaceThread, wide && styles.workspaceWide]}>
      {tab === "Échanges" ? <>
        {(!selected || wide) && chatList}
          {selected ? <ConversationThread key={selected.id} conversation={selected} userId={user?.id || ""} focusMessageId={selectedMessageConversationId === selected.id ? selectedMessageId || undefined : undefined} focusComposer={notificationReplyTarget === selected.id} onBack={() => { setSelected(null); setSelectedMessageId(null); setSelectedMessageConversationId(null); }} onChanged={refresh} onMessageSent={handleMessageSent} onDetails={() => setDetailsOpen(true)} onViewPhoto={(uri, label) => setPhotoPreview({ uri, label })} onOpenUsername={openSpvUser} onLookupPhone={openPhoneNumber} hasActiveStatus={selected.kind === "private" && !selected.is_saved && selected.members.some(id => id !== user?.id && statusAuthorIds.has(id))} onOpenStatus={(statusAuthorId, statusId) => { const authorId = statusAuthorId || selected.members.find(id => id !== user?.id && statusAuthorIds.has(id)); if (authorId) openStatusFor(authorId, statusId); }} version={version} typing={typingByConversation[selected.id]} scheduledEnabled={capabilities?.scheduled_messages !== false} readReceipts={readReceipts[selected.id]} /> : null}
        {!selected && wide ? <View style={styles.welcome}><Image source={logo} style={styles.welcomeLogo} resizeMode="contain" /><Text style={styles.welcomeTitle}>SPILOVEURE Chat</Text><Text style={styles.welcomeText}>Vos échanges de communauté, au même endroit.</Text></View> : null}
          </> : tab === "Contacts" ? <ContactsPanel onStart={createPrivate} onSave={saveContactAndConversation} /> : tab === "Actus" ? <FeedPanel userId={user?.id || ""} userPhoto={user?.profile_photo} version={feedVersion} requestedStatusAuthor={requestedStatusAuthor} requestedStatusId={requestedStatusId} onStatusRequestConsumed={() => { setRequestedStatusAuthor(null); setRequestedStatusId(null); }} onStatusViewerClose={closeRequestedStatus} onUnreadCount={setUnreadNewsCount} onStatusReply={replyToStatus} /> : <ProfilePanel user={user} onOpenContacts={() => setTab("Contacts")} onOpenChats={() => setTab("Échanges")} onAppearanceChange={setAppearance} onReduceMotionChange={setReduceMotion} onAccessCodeChange={enabled => { setAccessCodeEnabled(enabled); if (!enabled) setChatLocked(false); }} />}
    </View>
    {!selected && !navTransition.active && <View style={[styles.bottomDock, { bottom: 10 + bottomInset }]} pointerEvents="box-none">
      <View style={styles.bottomBar}>
       {navItems.slice(0, 2).map(item => <TouchableOpacity key={item.key} style={styles.navItem} onPress={() => { setTab(item.key); setSelected(null); }} testID={`messenger-tab-${item.key}`}><Ionicons name={item.icon} size={24} color={tab === item.key ? blue : "#9ca8b8"} /><Text style={[styles.navLabel, tab === item.key && styles.navActive]}>{item.label}</Text></TouchableOpacity>)}
         <TouchableOpacity style={styles.centerLogoWrap} onPress={goHome} accessibilityRole="button" accessibilityLabel="Retour à l’accueil" testID="messenger-home-logo"><View style={styles.centerLogo}><Image source={logo} style={styles.centerLogoImage} resizeMode="contain" /></View><Text style={styles.centerLogoLabel}>Accueil</Text></TouchableOpacity>
       {navItems.slice(2).map(item => <TouchableOpacity key={item.key} style={styles.navItem} onPress={() => { setTab(item.key); setSelected(null); }} testID={`messenger-tab-${item.key}`} accessibilityLabel={item.key === "Actus" && unreadNewsCount ? `Statuts, ${unreadNewsCount} actualités officielles non lues` : item.label}>
         <View style={styles.navIconWrap}><Ionicons name={item.icon} size={23} color={tab === item.key ? blue : "#9ca8b8"} />
           {item.key === "Actus" && unreadNewsCount > 0 && <View style={styles.newsBadge} testID="messenger-official-news-unread"><Text style={styles.newsBadgeText}>{unreadNewsCount > 99 ? "99+" : unreadNewsCount}</Text></View>}
         </View>
         <Text style={[styles.navLabel, tab === item.key && styles.navActive]}>{item.label}</Text>
       </TouchableOpacity>)}
      </View>
    </View>}
    {detailsOpen && selected && <ConversationDetails conversation={selected} userId={user?.id || ""} onClose={() => setDetailsOpen(false)} onChanged={() => { refresh(); messengerApi.conversation(selected.id).then(setSelected).catch(() => setSelected(null)); }} />}
    <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
      <TouchableOpacity style={styles.menuBackdrop} activeOpacity={1} onPress={() => setMenuOpen(false)}><View style={styles.menu}>
        <TouchableOpacity onPress={() => openCreate("private")} style={styles.menuRow}><Ionicons name="chatbubble-outline" size={19} color={blue} /><Text style={styles.menuText}>Nouveau message</Text></TouchableOpacity>
         <TouchableOpacity onPress={() => openCreate("group")} style={styles.menuRow} testID="messenger-create-group"><Ionicons name="people-outline" size={19} color={muted} /><Text style={[styles.menuText, styles.menuSoon]}>Groupes · bientôt disponible</Text></TouchableOpacity>
         <TouchableOpacity onPress={() => openCreate("channel")} style={styles.menuRow}><Ionicons name="megaphone-outline" size={19} color={muted} /><Text style={[styles.menuText, styles.menuSoon]}>Canaux · bientôt disponible</Text></TouchableOpacity>
         <TouchableOpacity onPress={() => { setFilter("Canaux"); setMenuOpen(false); }} style={styles.menuRow} testID="messenger-channel-discovery-menu"><Ionicons name="compass-outline" size={19} color={muted} /><Text style={[styles.menuText, styles.menuSoon]}>Découvrir les canaux · bientôt</Text></TouchableOpacity>
        <TouchableOpacity onPress={() => { setArchived(!archived); setMenuOpen(false); }} style={styles.menuRow}><Ionicons name="archive-outline" size={19} color={blue} /><Text style={styles.menuText}>{archived ? "Conversations actives" : "Archives"}</Text></TouchableOpacity>
        <TouchableOpacity onPress={() => { setBusy(true); messengerApi.createConversation({ kind: "saved" }).then(setSelected).then(refresh).catch((e: any) => setActionError(e?.detail || "Messages enregistrés indisponibles.")).finally(() => setBusy(false)); setMenuOpen(false); }} style={styles.menuRow}><Ionicons name="bookmark-outline" size={19} color={blue} /><Text style={styles.menuText}>Messages enregistrés</Text></TouchableOpacity>
      </View></TouchableOpacity>
    </Modal>
    <Modal visible={creationOpen} transparent animationType="slide" onRequestClose={() => setCreationOpen(false)}>
      <View style={styles.modalBackdrop}><View style={styles.createSheet}><View style={styles.sheetTop}><Text style={styles.sheetTitle}>{kind === "private" ? "Nouveau message" : kind === "group" ? "Créer un groupe" : "Créer un canal"}</Text><TouchableOpacity onPress={() => setCreationOpen(false)}><Ionicons name="close" size={23} color={muted} /></TouchableOpacity></View>
        {kind !== "private" && <TextInput value={title} onChangeText={setTitle} placeholder={kind === "group" ? "Nom du groupe" : "Nom du canal"} style={styles.createInput} />}
        {kind === "channel" && <TouchableOpacity style={styles.publicToggle} onPress={() => setIsPublic(value => !value)} accessibilityRole="checkbox" accessibilityState={{ checked: isPublic }}><Ionicons name={isPublic ? "checkbox" : "square-outline"} size={20} color={isPublic ? blue : muted} /><View style={{ flex: 1 }}><Text style={styles.publicTitle}>Canal public</Text><Text style={styles.publicHelp}>Visible dans la découverte et ouvert aux abonnements</Text></View></TouchableOpacity>}
        <TextInput value={personQuery} onChangeText={setPersonQuery} placeholder="Rechercher des membres" style={styles.createInput} />
        {chosen.length > 0 && <Text style={styles.selectedLine}>Sélectionnés : {chosen.map(p => p.username).join(", ")}</Text>}
        <ScrollView style={{ maxHeight: 320 }}>{people.map(person => {
          const selectedPerson = chosen.some(p => p.id === person.id);
          return <TouchableOpacity key={person.id} onPress={() => kind === "private" ? createPrivate(person) : togglePerson(person)} style={styles.personChoice}><View style={styles.rowAvatar}>{person.avatar ? <Image source={{ uri: person.avatar }} style={styles.rowPhoto} /> : <Text style={styles.rowAvatarLetter}>{person.username.slice(0, 1).toUpperCase()}</Text>}</View><Text style={[styles.choiceName, { flex: 1 }]}>{person.username}</Text>{kind === "private" ? <Ionicons name="chevron-forward" size={18} color={muted} /> : <Ionicons name={selectedPerson ? "checkmark-circle" : "ellipse-outline"} size={21} color={selectedPerson ? blue : muted} />}</TouchableOpacity>;
        })}{personQuery.trim().length >= 2 && !people.length ? <Text style={styles.emptyCopy}>Aucun membre trouvé.</Text> : null}</ScrollView>
        {kind !== "private" && <TouchableOpacity disabled={busy || !title.trim() || (kind === "group" && chosen.length === 0)} onPress={createConversation} style={[styles.createButton, (busy || !title.trim() || (kind === "group" && chosen.length === 0)) && { opacity: .45 }]} testID={kind === "group" ? "messenger-create-group-submit" : "messenger-create-channel-submit"}>{busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.createButtonText}>{kind === "group" ? "Créer le groupe" : "Créer le canal"}</Text>}</TouchableOpacity>}
        {kind === "private" && <Text style={styles.createHint}>Saisissez au moins deux caractères pour rechercher un membre.</Text>}
        {!!actionError && <Text style={styles.errorText}>{actionError}</Text>}
      </View></View>
    </Modal>
    <Modal visible={deleteConfirmOpen} transparent animationType="fade" onRequestClose={() => !deletingSelected && setDeleteConfirmOpen(false)}>
      <View style={styles.confirmBackdrop}>
        <View style={styles.confirmSheet} testID="messenger-delete-confirm-modal">
          <Text style={styles.confirmTitle}>
            {selectedIds.length > 1
              ? `Supprimer ${selectedIds.length} discussions ?`
              : "Supprimer cette discussion ?"}
          </Text>
          <Text style={styles.confirmCopy}>
            {selectedIds.length > 1
              ? "Les discussions sélectionnées et leur historique seront définitivement retirés de votre Chat."
              : "Cette discussion et son historique seront définitivement retirés de votre Chat."}
          </Text>
          <View style={styles.confirmActions}>
            <TouchableOpacity
              style={styles.confirmCancel}
              onPress={() => setDeleteConfirmOpen(false)}
              disabled={deletingSelected}
              testID="messenger-delete-cancel"
            >
              <Text style={styles.confirmCancelText}>Annuler</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.confirmDelete, deletingSelected && { opacity: 0.7 }]}
              onPress={() => void deleteSelectedConversations()}
              disabled={deletingSelected}
              testID="messenger-delete-confirm"
            >
              {deletingSelected
                ? <ActivityIndicator size="small" color="#fff" />
                : <Text style={styles.confirmDeleteText}>Supprimer</Text>}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
    <PublicChannelsModal visible={publicChannelsOpen} onClose={() => setPublicChannelsOpen(false)} onJoined={openJoinedChannel} />
    <ProfilePhotoViewer photo={photoPreview} onClose={() => setPhotoPreview(null)} />
    <ChatCameraModal
      visible={homeCameraOpen}
      onClose={() => setHomeCameraOpen(false)}
      onCapture={file => {
        setHomeCameraOpen(false);
        setHomeCapturedFile(file);
      }}
    />
    <HomeCameraCaptureModal
      userId={user?.id || ""}
      file={homeCapturedFile}
      onClose={() => setHomeCapturedFile(null)}
      onPublishedStatus={() => {
        setTab("Actus");
      }}
    />
    <Modal visible={searchOpen} animationType="slide" onRequestClose={closeSearch}>
      <View style={styles.searchModalPage} testID="messenger-search-modal">
        <View style={styles.searchModalHeader}>
          <TouchableOpacity onPress={closeSearch} style={styles.searchClose} accessibilityLabel="Fermer la recherche">
            <Ionicons name="arrow-back" size={22} color={ink} />
          </TouchableOpacity>
          <View style={styles.searchModalField}>
            <Ionicons name="search" size={18} color={muted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Rechercher un membre ou une discussion"
              autoFocus
              autoCapitalize="none"
              returnKeyType="search"
              style={styles.searchModalInput}
              testID="messenger-global-search"
            />
            {!!query && <TouchableOpacity onPress={() => setQuery("")} accessibilityLabel="Effacer la recherche"><Ionicons name="close-circle" size={19} color={muted} /></TouchableOpacity>}
          </View>
        </View>
        {query.trim().length < 2
          ? <View style={styles.searchModalEmpty}><Ionicons name="search-outline" size={27} color={blue} /><Text style={styles.searchModalHint}>Saisissez au moins deux caractères.</Text></View>
          : <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.searchModalResults}>
            {!!visible.length && <>
              <Text style={styles.memberSearchTitle}>Discussions</Text>
              {visible.slice(0, 20).map(item => renderConversation(item, () => {
                setSelected(item);
                setTab("Échanges");
                closeSearch();
              }))}
            </>}
            <Text style={styles.memberSearchTitle}>Membres SPILOVEURE</Text>
            {searchPeopleLoading ? <ActivityIndicator color={blue} style={{ padding: 14 }} /> : searchPeople.length
              ? searchPeople.slice(0, 10).map(person => <View key={person.id} style={styles.memberSearchRow}>
                <TouchableOpacity onPress={() => { void createPrivate(person); }} style={styles.memberSearchIdentity} accessibilityRole="button" accessibilityLabel={`Ouvrir la discussion avec ${person.username}`} testID={`messenger-search-person-${person.id}`}>
                  <View style={styles.searchAvatar}>{person.avatar ? <Image source={{ uri: person.avatar }} style={styles.searchPhoto} /> : <Text style={styles.searchAvatarText}>{person.username.slice(0, 1).toUpperCase()}</Text>}</View>
                  <Text style={styles.memberSearchName} numberOfLines={1}>{person.username}</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => { void createPrivate(person); }} style={styles.searchAction} accessibilityLabel={`Discuter avec ${person.username}`}><Ionicons name="chatbubble-outline" size={18} color={blue} /></TouchableOpacity>
                <TouchableOpacity onPress={() => { void saveContactAndConversation(person); closeSearch(); }} style={styles.searchAction} accessibilityLabel={`Enregistrer ${person.username} et épingler la discussion`}><Ionicons name="bookmark-outline" size={18} color={blue} /></TouchableOpacity>
              </View>)
              : <Text style={styles.memberSearchEmpty}>{visible.length ? "Aucun autre membre correspondant." : "Aucun membre ni discussion ne correspond."}</Text>}
          </ScrollView>}
      </View>
    </Modal>
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, minHeight: "100%", backgroundColor: chatVisual.canvas },
  workspace: { flex: 1, minHeight: 0, paddingBottom: 0 },
  workspaceThread: { paddingBottom: 0 },
  workspaceWide: { width: "100%", maxWidth: 1280, alignSelf: "center", flexDirection: "row", borderLeftWidth: 1, borderRightWidth: 1, borderColor: chatVisual.border },
  listPanel: { flex: 1, minHeight: 0, backgroundColor: chatVisual.paper, position: "relative" },
  wideList: { flexGrow: 0, flexShrink: 0, flexBasis: 390, width: 390, borderRightWidth: 1, borderColor: chatVisual.border },
  header: { height: 62, flexDirection: "row", alignItems: "center", paddingHorizontal: 16, gap: 9, borderBottomWidth: 1, borderColor: "#1d70ed", overflow: "hidden", position: "relative" },
  goldSwoop: { ...StyleSheet.absoluteFillObject, zIndex: 0, opacity: .95 },
  brand: { flex: 1, flexDirection: "row", alignItems: "center", gap: 9 }, logo: { width: 38, height: 38, borderRadius: 20, backgroundColor: "#0649b5" }, brandTitle: { color: "#fff", fontSize: 15, fontWeight: "900", letterSpacing: .35 }, brandSub: { color: "#f5dfad", fontSize: 12, fontWeight: "700", marginTop: 0, letterSpacing: .2 },
  headerIcon: { width: 38, height: 38, alignItems: "center", justifyContent: "center", borderRadius: 12, backgroundColor: "rgba(255,255,255,.1)" },
  headerDeleteIcon: { backgroundColor: "rgba(239,68,68,.24)" },
  selectionCount: { flex: 1, color: "#fff", fontSize: 16, fontWeight: "800", marginLeft: 4 },
  filters: { flexGrow: 0, flexShrink: 0, minHeight: 46, marginHorizontal: 12, marginTop: 9, marginBottom: 7, paddingVertical: 5, paddingHorizontal: 6, flexDirection: "row", alignItems: "center", borderRadius: 17, backgroundColor: chatVisual.surface, borderWidth: 1, borderColor: chatVisual.border, shadowColor: "#283c59", shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.055, shadowRadius: 9, elevation: 2 },
  filtersContent: { flexDirection: "row", alignItems: "center", gap: 2, paddingRight: 2 },
  searchModalPage: { flex: 1, backgroundColor: chatVisual.canvas },
  searchModalHeader: { minHeight: 68, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, backgroundColor: chatVisual.paper, borderBottomWidth: 1, borderColor: chatVisual.border },
  searchClose: { width: 38, height: 42, alignItems: "center", justifyContent: "center" },
  searchModalField: { flex: 1, minWidth: 0, height: 46, flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 14, borderRadius: 15, backgroundColor: chatVisual.surfaceSoft, borderWidth: 1, borderColor: chatVisual.border },
  searchModalInput: { flex: 1, minWidth: 0, color: ink, fontSize: 14, outlineStyle: "none" as any },
  searchModalEmpty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 24 },
  searchModalHint: { color: muted, fontSize: 13 },
  searchModalResults: { paddingHorizontal: 16, paddingBottom: 30, backgroundColor: chatVisual.paper },
  memberSearchTitle: { color: muted, fontSize: 10, fontWeight: "800", letterSpacing: 1, textTransform: "uppercase", paddingVertical: 10 },
  memberSearchRow: { minHeight: 58, flexDirection: "row", alignItems: "center", gap: 8, borderBottomWidth: 1, borderColor: chatVisual.border },
  memberSearchIdentity: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 9, paddingVertical: 4 },
  searchAvatar: { width: 34, height: 34, borderRadius: 18, backgroundColor: "#e7effd", alignItems: "center", justifyContent: "center" }, searchAvatarText: { color: blue, fontWeight: "900" },
  searchPhoto: { width: 34, height: 34, borderRadius: 18 },
  memberSearchName: { flex: 1, color: ink, fontSize: 13, fontWeight: "800" }, searchAction: { width: 34, height: 34, alignItems: "center", justifyContent: "center", borderRadius: 17, backgroundColor: "#eef4ff" },
  memberSearchEmpty: { color: muted, fontSize: 12, paddingVertical: 10 },
  discoverChannels: { marginHorizontal: 14, marginTop: 10, marginBottom: 5, minHeight: 40, borderRadius: 12, backgroundColor: "#f1f6ff", borderWidth: 1, borderColor: "#e1eafb", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 }, discoverText: { color: blue, fontSize: 12, fontWeight: "800" },
  filter: { flexGrow: 0, flexShrink: 0, minWidth: 54, maxWidth: 138, minHeight: 30, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4, borderRadius: 9, marginHorizontal: 2, paddingHorizontal: 8, paddingVertical: 4, backgroundColor: "#f2f5f9" }, filterPrivate: { minWidth: 105 }, folderFilter: { flexGrow: 0, flexShrink: 0, minWidth: 68, maxWidth: 138, minHeight: 30, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, borderRadius: 9, marginHorizontal: 2, paddingHorizontal: 9, paddingVertical: 4, backgroundColor: "#f2f5f9" }, filterActive: { backgroundColor: blue }, filterText: { flexShrink: 1, textAlign: "center", color: "#34445f", fontSize: 11, fontWeight: "700" }, filterActiveText: { color: "#fff" }, filterSoon: { color: "#8692a6" },
  filterBadge: { flexShrink: 0, minWidth: 17, height: 17, borderRadius: 9, paddingHorizontal: 4, alignItems: "center", justifyContent: "center", backgroundColor: "#e34252" }, filterBadgeText: { color: "#fff", fontSize: 10, fontWeight: "900", lineHeight: 13 },
  conversationRow: { minHeight: 86, minWidth: 0, flexDirection: "row", alignItems: "center", paddingHorizontal: 17, borderBottomWidth: 1, borderColor: chatVisual.border, gap: 13, backgroundColor: chatVisual.paper }, rowSelected: { backgroundColor: "#f1f6ff" }, rowChecked: { backgroundColor: "#e6f0ff" },
  avatarRing: { width: 54, height: 54, alignItems: "center", justifyContent: "center" }, avatarRingUnread: { width: 60, height: 60, borderRadius: 30, padding: 2, borderWidth: 2, borderColor: "#13b981" }, avatarRingSeen: { width: 60, height: 60, borderRadius: 30, padding: 2, borderWidth: 2, borderColor: "#f2a934" },
  rowAvatar: { width: 54, height: 54, borderRadius: 29, backgroundColor: "#e7effd", alignItems: "center", justifyContent: "center", position: "relative" }, rowAvatarInside: { width: 50, height: 50, borderRadius: 25 }, rowPhoto: { width: 54, height: 54, borderRadius: 28 }, rowPhotoInside: { width: 50, height: 50, borderRadius: 25 }, rowAvatarLetter: { color: blue, fontSize: 22, fontWeight: "900" }, onlineDot: { position: "absolute", width: 13, height: 13, borderRadius: 7, backgroundColor: "#1bb779", bottom: -1, right: 0, borderWidth: 2, borderColor: "#fff" }, selectedCheckBadge: { position: "absolute", width: 22, height: 22, borderRadius: 11, backgroundColor: blue, bottom: -2, right: -2, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: "#fff" },
  rowOpenTitle: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 7 }, rowControls: { flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 10 }, rowOpenPreview: { flex: 1, minWidth: 0 },
    rowMain: { flex: 1, minWidth: 0 }, rowTop: { minWidth: 0, flexDirection: "row", alignItems: "center", gap: 7 }, rowTitle: { flex: 1, flexShrink: 1, minWidth: 0, color: ink, fontSize: 15, fontWeight: "800" }, rowTime: { flexShrink: 0, color: muted, fontSize: 10 }, rowBottom: { flexDirection: "row", alignItems: "center", marginTop: 5, gap: 8 }, previewRow: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 4 }, previewIcon: { flexShrink: 0 }, preview: { flex: 1, minWidth: 0, color: muted, fontSize: 12.5 }, draftText: { color: "#4f78b8" }, rowMarkers: { flexDirection: "row", alignItems: "center", gap: 5 }, unread: { minWidth: 21, height: 21, borderRadius: 11, paddingHorizontal: 6, alignItems: "center", justifyContent: "center", backgroundColor: blue }, unreadText: { color: "#fff", fontSize: 10, fontWeight: "800" },
  rowQuickActions: { flexDirection: "row", gap: 12, paddingTop: 5, opacity: .82 }, quickText: { color: blue, fontSize: 10, fontWeight: "700" },
  fab: { position: "absolute", right: 18, bottom: 102, width: 42, height: 42, borderRadius: 14, backgroundColor: blue, alignItems: "center", justifyContent: "center", elevation: 4, shadowColor: "#0d4dac", shadowOffset: { width: 0, height: 3 }, shadowOpacity: .17, shadowRadius: 8 },
  loading: { padding: 18, gap: 14 }, skeleton: { height: 68, borderRadius: 18, backgroundColor: "#edf2f8" }, emptyState: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 28 }, featureSoon: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 28, backgroundColor: chatVisual.paper }, emptyCircle: { width: 62, height: 62, borderRadius: 32, backgroundColor: "#eaf1ff", alignItems: "center", justifyContent: "center" }, emptyTitle: { color: ink, fontSize: 16, fontWeight: "800", textAlign: "center", marginTop: 13 }, emptyCopy: { color: muted, fontSize: 13, lineHeight: 19, textAlign: "center", marginTop: 7, maxWidth: 300 }, emptyLink: { color: blue, fontSize: 13, fontWeight: "800", marginTop: 10 }, emptyButton: { marginTop: 17, backgroundColor: blue, borderRadius: 12, paddingVertical: 11, paddingHorizontal: 17 }, emptyButtonText: { color: "#fff", fontSize: 13, fontWeight: "800" },
  bottomDock: { position: "absolute", left: 14, right: 14, bottom: 10, zIndex: 10, backgroundColor: "transparent" },
  bottomBar: floatingBottomNavStyles.bar,
  navItem: floatingBottomNavStyles.item, navIconWrap: { width: 26, height: 24, alignItems: "center", justifyContent: "center", position: "relative" }, newsBadge: { position: "absolute", right: -9, top: -6, minWidth: 16, height: 16, paddingHorizontal: 4, borderRadius: 9, backgroundColor: "#e3444b", alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "#fff" }, newsBadgeText: { color: "#fff", fontSize: 9, fontWeight: "900" }, navLabel: { color: "#9ca8b8", fontSize: 10.5, fontWeight: "700" }, navActive: { color: blue },
  centerLogoWrap: floatingBottomNavStyles.centerSlot,
  centerLogo: floatingBottomNavStyles.centerButton,
  centerLogoLabel: floatingBottomNavStyles.centerLabel,
  centerLogoImage: { width: 48, height: 48, borderRadius: 24 },
  welcome: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#f3f6fa" }, welcomeLogo: { height: 75, width: 75, borderRadius: 40 }, welcomeTitle: { color: ink, fontSize: 20, fontWeight: "900", marginTop: 12 }, welcomeText: { color: muted, fontSize: 13, marginTop: 6 },
  menuBackdrop: { flex: 1, backgroundColor: "rgba(5,15,34,.16)" }, menu: { position: "absolute", right: 11, top: 74, width: 242, backgroundColor: chatVisual.paper, borderRadius: 16, padding: 7, borderWidth: 1, borderColor: chatVisual.border, shadowColor: "#11243e", shadowOffset: { width: 0, height: 6 }, shadowOpacity: .16, shadowRadius: 16, elevation: 8 }, menuRow: { minHeight: 46, flexDirection: "row", alignItems: "center", gap: 11, paddingHorizontal: 10, borderRadius: 10 }, menuText: { color: ink, fontWeight: "700", fontSize: 13 }, menuSoon: { color: muted, fontSize: 11 },
  publicToggle: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: 9, marginBottom: 8 }, publicTitle: { color: ink, fontSize: 13, fontWeight: "800" }, publicHelp: { color: muted, fontSize: 11, marginTop: 2 },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(13,24,42,.38)", justifyContent: "flex-end" }, createSheet: { backgroundColor: chatVisual.paper, borderTopLeftRadius: 22, borderTopRightRadius: 22, maxHeight: "86%", paddingHorizontal: 20, paddingTop: 18, paddingBottom: 24 }, sheetTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }, sheetTitle: { color: ink, fontSize: 19, fontWeight: "800" }, createInput: { backgroundColor: "#f3f6fa", borderWidth: 1, borderColor: chatVisual.border, borderRadius: 12, paddingHorizontal: 13, height: 46, marginBottom: 10, color: ink, outlineStyle: "none" as any }, selectedLine: { color: blue, fontSize: 12, fontWeight: "700", paddingBottom: 9 }, personChoice: { minHeight: 58, flexDirection: "row", alignItems: "center", gap: 10, borderBottomWidth: 1, borderColor: "#edf0f4" }, choiceName: { color: ink, fontSize: 14, fontWeight: "700" }, createButton: { backgroundColor: blue, borderRadius: 13, height: 46, alignItems: "center", justifyContent: "center", marginTop: 14 }, createButtonText: { color: "#fff", fontSize: 14, fontWeight: "800" }, createHint: { color: muted, textAlign: "center", fontSize: 12, marginTop: 13 }, errorText: { color: "#c33", fontSize: 12, padding: 8 }, archiveBanner: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 14, paddingVertical: 11, backgroundColor: "#eef4ff" }, archiveText: { color: ink, fontWeight: "800", fontSize: 13 }, errorBanner: { backgroundColor: "#fff0ef", padding: 8 },
  confirmBackdrop: { flex: 1, backgroundColor: "rgba(13,24,42,.48)", justifyContent: "center", alignItems: "center", padding: 20 },
  confirmSheet: { width: "100%", maxWidth: 360, backgroundColor: chatVisual.paper, borderRadius: 20, padding: 20, borderWidth: 1, borderColor: chatVisual.border },
  confirmTitle: { color: ink, fontSize: 17, fontWeight: "900" },
  confirmCopy: { color: muted, fontSize: 13, lineHeight: 19, marginTop: 8 },
  confirmActions: { flexDirection: "row", gap: 10, marginTop: 18 },
  confirmCancel: { flex: 1, height: 44, borderRadius: 12, backgroundColor: "#eef2f7", alignItems: "center", justifyContent: "center" },
  confirmCancelText: { color: ink, fontSize: 13, fontWeight: "800" },
  confirmDelete: { flex: 1, height: 44, borderRadius: 12, backgroundColor: "#dc2626", alignItems: "center", justifyContent: "center" },
  confirmDeleteText: { color: "#fff", fontSize: 13, fontWeight: "800" },
});
