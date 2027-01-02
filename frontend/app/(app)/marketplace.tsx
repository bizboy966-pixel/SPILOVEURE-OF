import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator, Alert, AppState, FlatList, KeyboardAvoidingView, Modal, Platform,
  Pressable, RefreshControl, SafeAreaView, ScrollView, Share, StyleSheet,
  Text, TextInput, TouchableOpacity, View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import { Image } from "expo-image";
import { FeatureGuard } from "@/src/components/FeatureGuard";
import { useActivationGuard } from "@/src/components/ActivationGuard";
import { BottomNav } from "@/src/components/BottomNav";
import { theme } from "../../src/theme";
import { api, resolveMediaUrl } from "../../src/api";
import { useAuth } from "@/src/auth";
import { useChat } from "@/src/chat/ChatContext";
import { clearChatLogoutMarker } from "@/src/chat/chatLaunchState";
import { messengerApi } from "@/src/messenger/api";
import { useI18n } from "@/src/i18n";
import { isAndroidApkWebView } from "@/src/utils/isAndroidApkWebView";
import {
  marketplaceConversationRoute, marketplaceListingUrl, marketplaceReturnRoute,
  marketplaceShareMessage,
} from "@/src/marketplace/marketplaceFlow";
import { createMarketplaceLikeController } from "@/src/marketplace/marketplaceLikes";
import { getPublicCatalog, prefetchMediaUrls, setPublicCatalog } from "@/src/media/publicCatalogCache";
import { floatingBottomNavContentPadding } from "@/src/components/floatingBottomNavStyles";
import { useSafeAreaInsets } from "react-native-safe-area-context";

const MARKETPLACE_HEADER_HEIGHT = 58;

type Review = { id: string; user_id: string; username: string; rating: number; comment: string; at: string };
type ListingComment = {
  id: string; listing_id: string; user_id: string; username: string;
  text: string; created_at: string; parent_comment_id?: string;
  replies?: ListingComment[];
};
type SellerProfile = { username: string; avatar: string; verified: boolean };
type Listing = {
  id: string; seller_id: string; seller_username: string;
  seller_profile?: SellerProfile;
  images: string[]; videos?: string[]; audio?: string | null;
  name: string; category: string; price: number; promo_price: number | null;
  currency: string; city: string; whatsapp: string; description: string;
  views: number; reviews: Review[]; expires_at?: string;
  likes_count?: number; liked_by_me?: boolean; comments_count?: number;
  comments_enabled?: boolean;
};
type ContactState = { contacts: { id: string }[]; sent: string[] };

const firstParam = (value?: string | string[]) => Array.isArray(value) ? value[0] : value;

function MarketplaceScreenInner() {
  const { t } = useI18n();
  const router = useRouter();
  const params = useLocalSearchParams<{
    marketplaceAction?: string | string[]; sellerId?: string | string[];
    listingId?: string | string[]; listing_id?: string | string[];
  }>();
  const isApkWebView = isAndroidApkWebView();
  const ScreenContainer = isApkWebView ? View : SafeAreaView;
  const { user: mainUser } = useAuth();
  const { isPending } = useActivationGuard();
  const insets = useSafeAreaInsets();
  const parentSafeAreaIncludesBottom = Platform.OS === "ios" && !isApkWebView;
  const safeAreaBottomForNav = parentSafeAreaIncludesBottom ? 0 : insets.bottom;
  const userId = mainUser?.id;
  const { user: chatUser, loading: chatLoading, refresh: refreshChat } = useChat();
  const [items, setItems] = useState<Listing[]>(() => getPublicCatalog<Listing>(userId, "marketplace") || []);
  const [loading, setLoading] = useState(() => !getPublicCatalog(userId, "marketplace"));
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [mediaIdx, setMediaIdx] = useState<Record<string, number>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [audioPlaying, setAudioPlaying] = useState<string | null>(null);
  const [audioAutoplayBlocked, setAudioAutoplayBlocked] = useState<string | null>(null);
  const [videoSoundBlocked, setVideoSoundBlocked] = useState<string | null>(null);
  const [doubleTapLikeId, setDoubleTapLikeId] = useState<string | null>(null);
  const [pageHeight, setPageHeight] = useState(620);
  const [mediaWidth, setMediaWidth] = useState(0);
  const [bottomNavHeight, setBottomNavHeight] = useState(() => (mainUser ? floatingBottomNavContentPadding(safeAreaBottomForNav) : 0));
  const [webViewport, setWebViewport] = useState<{ top: number; height: number } | null>(null);
  const [activeListingId, setActiveListingId] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [contactTarget, setContactTarget] = useState<Listing | null>(null);
  const [contactBusy, setContactBusy] = useState(false);
  const [contactError, setContactError] = useState("");
  const [savedContactIds, setSavedContactIds] = useState<Set<string>>(new Set());
  const [commentsTarget, setCommentsTarget] = useState<Listing | null>(null);
  const [comments, setComments] = useState<ListingComment[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentText, setCommentText] = useState("");
  const [replyTarget, setReplyTarget] = useState<ListingComment | null>(null);
  const [commentBusy, setCommentBusy] = useState(false);
  const [deletingCommentId, setDeletingCommentId] = useState<string | null>(null);
  const [socialBusy, setSocialBusy] = useState<Record<string, boolean>>({});
  const likeControllerRef = useRef<ReturnType<typeof createMarketplaceLikeController> | null>(null);
  const audioRefs = useRef<Record<string, HTMLAudioElement | null>>({});
  const audioPlaybackGenerationRef = useRef(0);
  const videoRefs = useRef<Record<string, HTMLVideoElement | null>>({});
  const mediaScrollRefs = useRef<Record<string, ScrollView | null>>({});
  const mediaIdxRef = useRef<Record<string, number>>({});
  const lastMediaTapRef = useRef<{ listingId: string; mediaIndex: number; at: number } | null>(null);
  const doubleTapLikeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listRef = useRef<FlatList<Listing> | null>(null);
  const filteredItemsRef = useRef<Listing[]>([]);
  const handledAction = useRef<string | null>(null);
  const actionParam = firstParam(params.marketplaceAction);
  const actionSellerId = firstParam(params.sellerId);
  const actionListingId = firstParam(params.listingId);
  const listingQuery = firstParam(params.listing_id);

  if (!likeControllerRef.current) {
    likeControllerRef.current = createMarketplaceLikeController({
      request: listingId => api.post<{ liked_by_me: boolean; likes_count: number }>(
        `/marketplace/${encodeURIComponent(listingId)}/like`, {},
      ),
      onChange: (listingId, state) => {
        setItems(previous => previous.map(row => row.id === listingId
          ? { ...row, ...state }
          : row));
      },
      onError: (error: any) => {
        setNotice({
          text: error?.detail || error?.message || "Impossible de mettre à jour le J’aime. Vérifiez votre connexion puis réessayez.",
          error: true,
        });
      },
    });
  }

  const stopAllListingAudio = useCallback(() => {
    audioPlaybackGenerationRef.current += 1;
    Object.values(audioRefs.current).forEach(audio => {
      if (!audio) return;
      audio.pause();
      audio.currentTime = 0;
    });
    setAudioPlaying(null);
  }, []);

  useEffect(() => () => {
    if (doubleTapLikeTimerRef.current) clearTimeout(doubleTapLikeTimerRef.current);
    stopAllListingAudio();
  }, [stopAllListingAudio]);

  useFocusEffect(useCallback(() => () => {
    stopAllListingAudio();
  }, [stopAllListingAudio]));

  useEffect(() => {
    if (Platform.OS === "web") {
      if (typeof document === "undefined" || typeof window === "undefined") return;
      const stopWhenHidden = () => {
        if (document.visibilityState === "hidden") stopAllListingAudio();
      };
      const stopWhenNativeAppBackgrounds = (event: Event) => {
        const isActive = (event as CustomEvent<{ isActive?: boolean }>).detail?.isActive;
        if (isActive === false) stopAllListingAudio();
      };
      document.addEventListener("visibilitychange", stopWhenHidden);
      window.addEventListener("pagehide", stopAllListingAudio);
      if (isApkWebView) {
        window.addEventListener("spv-capacitor-app-state", stopWhenNativeAppBackgrounds);
      }
      return () => {
        document.removeEventListener("visibilitychange", stopWhenHidden);
        window.removeEventListener("pagehide", stopAllListingAudio);
        if (isApkWebView) {
          window.removeEventListener("spv-capacitor-app-state", stopWhenNativeAppBackgrounds);
        }
      };
    }

    const subscription = AppState.addEventListener("change", state => {
      if (state !== "active") stopAllListingAudio();
    });
    return () => subscription.remove();
  }, [isApkWebView, stopAllListingAudio]);

  useEffect(() => {
    if (!mainUser) setBottomNavHeight(0);
    else setBottomNavHeight(previous => previous > 0 ? previous : floatingBottomNavContentPadding(safeAreaBottomForNav));
  }, [mainUser, safeAreaBottomForNav]);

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

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const result = await api.get<{ items: Listing[] }>("/marketplace");
      const rows = result.items || [];
      const reconciledRows = likeControllerRef.current?.sync(rows) || rows;
      setPublicCatalog(userId, "marketplace", reconciledRows);
      setItems(reconciledRows);
      api.post("/marketplace/mark-seen").catch(() => {});
    } catch (error: any) {
      if (!getPublicCatalog(userId, "marketplace")?.length) {
        setLoadError(error?.detail || "Impossible de charger les annonces. Vérifiez votre connexion puis réessayez.");
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [userId]);
  useEffect(() => { void load(); }, [load]);

  const markedSeenRef = useRef<Set<string>>(new Set());
  const markListingSeen = useCallback(async (id: string) => {
    if (markedSeenRef.current.has(id)) return;
    markedSeenRef.current.add(id);
    try { await api.post(`/marketplace/${encodeURIComponent(id)}/mark-seen`, {}); }
    catch { markedSeenRef.current.delete(id); }
  }, []);
  const onViewableItemsChanged = useRef(({ viewableItems }: any) => {
    const active = (viewableItems || []).find((visible: any) => visible?.isViewable && visible?.item?.id);
    if (!active) {
      setActiveListingId(null);
      return;
    }
    const listing: Listing = active.item;
    setActiveListingId(listing.id);
    markListingSeen(listing.id);

    const currentIndex = Math.max(0, Number(active.index) || 0);
    const currentMediaIndex = mediaIdxRef.current[listing.id] || 0;
    const currentMedia = [
      ...(listing.images || []).map(url => ({ kind: "image" as const, url })),
      ...(listing.videos || []).map(url => ({ kind: "video" as const, url })),
    ];
    const nextListing = filteredItemsRef.current[currentIndex + 1];
    const warmImages = [
      currentMedia[currentMediaIndex]?.kind === "image" ? currentMedia[currentMediaIndex].url : null,
      currentMedia[currentMediaIndex + 1]?.kind === "image" ? currentMedia[currentMediaIndex + 1].url : null,
      nextListing?.images?.[0],
    ];
    prefetchMediaUrls(warmImages);
  }).current;
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 80, minimumViewTime: 100 }).current;

  const fetchContacts = useCallback(async () => {
    const response = await api.get<ContactState>("/messenger/contacts");
    const next = new Set([
      ...(response.contacts || []).map(person => person.id),
      ...(response.sent || []),
    ]);
    setSavedContactIds(next);
    return next;
  }, []);

  useEffect(() => {
    if (!chatUser || (mainUser && chatUser.id !== mainUser.id)) {
      setSavedContactIds(new Set());
      return;
    }
    void fetchContacts().catch(() => {});
  }, [chatUser, mainUser, fetchContacts]);

  const ensureChatSession = useCallback(async (returnTo: string) => {
    const verifyRoute = `/verify-email?source=chat&returnTo=${encodeURIComponent(returnTo)}`;
    if (chatLoading) {
      setNotice({ text: "Vérification de votre session Chat…", error: true });
      return false;
    }
    if (chatUser && (!mainUser || chatUser.id === mainUser.id)) {
      await clearChatLogoutMarker();
      return true;
    }
    if (chatUser && mainUser && chatUser.id !== mainUser.id) {
      setNotice({ text: "La session SPILOVEURE Chat appartient à un autre compte. Déconnectez-la avant de continuer.", error: true });
      return false;
    }
    try {
      const identity = await api.get<{
        user?: { id: string };
        email_verified?: boolean;
        chat_access_allowed?: boolean;
        main_authenticated?: boolean;
        chat_authenticated?: boolean;
      }>("/identity/state", { credentials: "include" });
      const existing = await api.get<{ user: { id: string } }>(
        "/identity/chat/session", { auth: false, credentials: "include" },
      ).catch(() => null);
      if (existing && identity.user?.id && existing.user?.id !== identity.user.id) {
        setNotice({ text: "La session SPILOVEURE Chat appartient à un autre compte. Déconnectez-la avant de continuer.", error: true });
        return false;
      }
      if (!(identity.chat_access_allowed ?? identity.email_verified)
        || !(identity.main_authenticated || identity.chat_authenticated)) {
        router.push(verifyRoute as any);
        return false;
      }
      if (!existing) await api.post("/identity/chat/open", undefined, { credentials: "include" });
      const opened = await refreshChat();
      if (!opened || (identity.user?.id && opened.id !== identity.user.id)) {
        throw new Error("La session Chat ne correspond pas au compte actif.");
      }
      await clearChatLogoutMarker();
      return true;
    } catch (error: any) {
      if (error?.status === 401) {
        router.push(verifyRoute as any);
      } else {
        setNotice({ text: error?.detail || error?.message || "Impossible d’ouvrir votre session Chat.", error: true });
      }
      return false;
    }
  }, [chatLoading, chatUser, mainUser, refreshChat, router]);

  const openContactModal = (listing: Listing) => {
    setContactTarget(listing);
    setContactError("");
  };

  const saveContact = useCallback(async (listing: Listing) => {
    setContactBusy(true);
    setContactError("");
    const returnTo = marketplaceReturnRoute("save", listing.seller_id, listing.id);
    try {
      if (!await ensureChatSession(returnTo)) return;
      const currentContacts = await fetchContacts();
      if (currentContacts.has(listing.seller_id)) {
        setContactTarget(null);
        setNotice({ text: `${listing.seller_profile?.username || listing.seller_username} figure déjà dans vos contacts.` });
        return;
      }
      await api.post(`/messenger/contacts/${encodeURIComponent(listing.seller_id)}`);
      setSavedContactIds(previous => new Set(previous).add(listing.seller_id));
      setContactTarget(null);
      setNotice({ text: "Le vendeur a été enregistré dans vos contacts SPILOVEURE." });
    } catch (error: any) {
      setContactError(error?.detail || "Impossible d’enregistrer ce contact. Vérifiez votre connexion puis réessayez.");
    } finally {
      setContactBusy(false);
    }
  }, [ensureChatSession, fetchContacts]);

  const openChat = useCallback(async (listing: Listing) => {
    setNotice(null);
    const returnTo = marketplaceReturnRoute("chat", listing.seller_id, listing.id);
    if (!await ensureChatSession(returnTo)) return;
    try {
      const currentContacts = await fetchContacts();
      if (!currentContacts.has(listing.seller_id)) {
        setContactTarget(listing);
        setNotice({ text: "Enregistrez d’abord ce vendeur dans vos contacts pour lui écrire.", error: true });
        return;
      }
      setSocialBusy(previous => ({ ...previous, [`chat:${listing.id}`]: true }));
      const conversation = await messengerApi.createConversation({
        kind: "private", member_ids: [listing.seller_id],
      });
      router.push(marketplaceConversationRoute(conversation.id, listing.id) as any);
    } catch (error: any) {
      setNotice({ text: error?.detail || "Ce vendeur est indisponible ou ne peut pas recevoir de messages.", error: true });
    } finally {
      setSocialBusy(previous => ({ ...previous, [`chat:${listing.id}`]: false }));
    }
  }, [ensureChatSession, fetchContacts, router]);

  useEffect(() => {
    if (loading || !actionParam || !actionSellerId || !actionListingId) {
      if (!actionParam) handledAction.current = null;
      return;
    }
    const key = `${actionParam}:${actionSellerId}:${actionListingId}`;
    if (handledAction.current === key) return;
    handledAction.current = key;
    const listing = items.find(row => row.id === actionListingId && row.seller_id === actionSellerId);
    router.setParams({ marketplaceAction: "", sellerId: "", listingId: "" } as any);
    if (!listing) {
      setNotice({ text: "Cette annonce ou ce vendeur n’est plus disponible.", error: true });
      return;
    }
    if (actionParam === "save") void saveContact(listing);
    else if (actionParam === "chat") void openChat(listing);
  }, [actionParam, actionSellerId, actionListingId, items, loading, openChat, router, saveContact]);

  useEffect(() => {
    if (!listingQuery || !items.length) return;
    const index = items.findIndex(row => row.id === listingQuery);
    if (index < 0) return;
    requestAnimationFrame(() => listRef.current?.scrollToIndex({ index, animated: false }));
  }, [items, listingQuery]);

  const openWhatsapp = (number: string) => {
    const clean = number.replace(/[^0-9+]/g, "").replace(/^\+/, "");
    if (!clean || typeof window === "undefined") return;
    window.open(`https://wa.me/${clean}`, "_blank");
  };

  const toggleLike = (listing: Listing, onlyLike = false) => {
    void likeControllerRef.current?.toggle(listing, onlyLike);
  };

  const handleMediaTap = (listing: Listing, mediaIndex: number) => {
    const now = Date.now();
    const previousTap = lastMediaTapRef.current;
    if (
      previousTap
      && previousTap.listingId === listing.id
      && previousTap.mediaIndex === mediaIndex
      && now - previousTap.at <= 320
    ) {
      lastMediaTapRef.current = null;
      setDoubleTapLikeId(listing.id);
      if (doubleTapLikeTimerRef.current) clearTimeout(doubleTapLikeTimerRef.current);
      doubleTapLikeTimerRef.current = setTimeout(() => {
        setDoubleTapLikeId(current => current === listing.id ? null : current);
        doubleTapLikeTimerRef.current = null;
      }, 650);
      toggleLike(listing, true);
      return;
    }
    lastMediaTapRef.current = { listingId: listing.id, mediaIndex, at: now };
  };

  const openComments = async (listing: Listing) => {
    setCommentsTarget(listing);
    setComments([]);
    setCommentText("");
    setReplyTarget(null);
    setCommentsLoading(true);
    try {
      const result = await api.get<ListingComment[]>(
        `/marketplace/${encodeURIComponent(listing.id)}/comments`,
      );
      setComments(result);
    } catch (error: any) {
      setNotice({ text: error?.detail || "Impossible de charger les commentaires.", error: true });
    } finally {
      setCommentsLoading(false);
    }
  };

  const toggleListingComments = async () => {
    if (!commentsTarget || commentsTarget.seller_id !== mainUser?.id) return;
    const listingId = commentsTarget.id;
    const commentsEnabled = commentsTarget.comments_enabled === false;
    setSocialBusy(previous => ({ ...previous, [`comments:${listingId}`]: true }));
    try {
      const result = await api.put<{ comments_enabled: boolean }>(
        `/marketplace/${encodeURIComponent(listingId)}/comments-settings`,
        { comments_enabled: commentsEnabled },
      );
      setCommentsTarget(previous => previous?.id === listingId
        ? { ...previous, comments_enabled: result.comments_enabled }
        : previous);
      setItems(previous => previous.map(row => row.id === listingId
        ? { ...row, comments_enabled: result.comments_enabled }
        : row));
      if (!result.comments_enabled) {
        setReplyTarget(null);
        setCommentText("");
      }
    } catch (error: any) {
      setNotice({ text: error?.detail || "Impossible de modifier les commentaires de cette annonce.", error: true });
    } finally {
      setSocialBusy(previous => ({ ...previous, [`comments:${listingId}`]: false }));
    }
  };

  const submitComment = async () => {
    if (!commentsTarget || commentsTarget.comments_enabled === false || !commentText.trim() || commentBusy) return;
    const parentCommentId = replyTarget?.id;
    setCommentBusy(true);
    try {
      const created = await api.post<ListingComment>(
        `/marketplace/${encodeURIComponent(commentsTarget.id)}/comments`,
        {
          text: commentText.trim(),
          ...(parentCommentId ? { parent_comment_id: parentCommentId } : {}),
        },
      );
      if (parentCommentId) {
        setComments(previous => previous.map(comment => comment.id === parentCommentId
          ? { ...comment, replies: [...(comment.replies || []), created] }
          : comment));
      } else {
        setComments(previous => [...previous, { ...created, replies: [] }]);
      }
      setItems(previous => previous.map(row => row.id === commentsTarget.id
        ? { ...row, comments_count: (row.comments_count || 0) + 1 }
        : row));
      setCommentText("");
      setReplyTarget(null);
    } catch (error: any) {
      setNotice({ text: error?.detail || "Impossible de publier le commentaire.", error: true });
    } finally {
      setCommentBusy(false);
    }
  };

  const deleteComment = async (comment: ListingComment) => {
    if (!commentsTarget || deletingCommentId) return;
    setDeletingCommentId(comment.id);
    try {
      const result = await api.delete<{ deleted_count?: number }>(
        `/marketplace/${encodeURIComponent(commentsTarget.id)}/comments/${encodeURIComponent(comment.id)}`,
      );
      const deletedCount = Math.max(1, Number(result?.deleted_count) || 1);
      setComments(previous => previous
        .filter(root => root.id !== comment.id)
        .map(root => ({
          ...root,
          replies: root.replies?.filter(reply => reply.id !== comment.id),
        })));
      if (replyTarget?.id === comment.id) {
        setReplyTarget(null);
        setCommentText("");
      }
      setItems(previous => previous.map(row => row.id === commentsTarget.id
        ? { ...row, comments_count: Math.max(0, (row.comments_count || 0) - deletedCount) }
        : row));
    } catch (error: any) {
      setNotice({ text: error?.detail || "Impossible de supprimer ce commentaire.", error: true });
    } finally {
      setDeletingCommentId(null);
    }
  };

  const confirmDeleteComment = (comment: ListingComment) => {
    const message = !comment.parent_comment_id && comment.replies?.length
      ? "Les réponses associées seront également supprimées."
      : "Cette action est définitive.";
    const confirm = () => { void deleteComment(comment); };
    if (Platform.OS === "web" && typeof window !== "undefined") {
      if (window.confirm(`Supprimer ce commentaire ?\n\n${message}`)) confirm();
      return;
    }
    Alert.alert("Supprimer ce commentaire ?", message, [
      { text: "Annuler", style: "cancel" },
      { text: "Supprimer", style: "destructive", onPress: confirm },
    ]);
  };

  const canDeleteComment = (comment: ListingComment) => Boolean(
    mainUser && (
      mainUser.role === "admin"
      || commentsTarget?.seller_id === mainUser.id
      || comment.user_id === mainUser.id
    ),
  );

  const shareListing = async (listing: Listing) => {
    try {
      const origin = typeof window !== "undefined" ? window.location.origin : "https://spiloveure.org";
      const url = marketplaceListingUrl(listing.id, origin);
      await Share.share({
        title: listing.name,
        message: marketplaceShareMessage(
          listing.name, listing.promo_price ?? listing.price, listing.currency, url,
        ),
      });
    } catch (error: any) {
      setNotice({ text: error?.message || "Le partage n’a pas pu être ouvert.", error: true });
    }
  };

  const rate = async (id: string) => {
    const raw = typeof window !== "undefined" ? window.prompt(t("marketplace.review_prompt")) : "";
    if (!raw) return;
    const [ratingText, ...rest] = raw.split("|");
    const rating = parseInt(ratingText.trim(), 10);
    if (isNaN(rating) || rating < 1 || rating > 5) {
      if (typeof window !== "undefined") window.alert(t("marketplace.rating_invalid"));
      return;
    }
    try {
      await api.post(`/marketplace/${id}/review`, { rating, comment: rest.join("|").trim() });
      if (typeof window !== "undefined") window.alert(t("marketplace.review_published"));
      await load();
    } catch (error: any) {
      if (typeof window !== "undefined") window.alert(`❌ ${error?.detail || t("marketplace.failed")}`);
    }
  };

  const toggleAudio = (listing: Listing) => {
    if (Platform.OS !== "web" || !listing.audio) return;
    const element = audioRefs.current[listing.id];
    if (!element) return;
    if (audioPlaying === listing.id) {
      audioPlaybackGenerationRef.current += 1;
      element.pause();
      setAudioPlaying(null);
    } else {
      Object.entries(audioRefs.current).forEach(([id, audio]) => {
        if (id !== listing.id && audio) audio.pause();
      });
      element.currentTime = 0;
      const generation = ++audioPlaybackGenerationRef.current;
      element.play().then(() => {
        if (generation !== audioPlaybackGenerationRef.current || element.paused) return;
        setAudioPlaying(listing.id);
        setAudioAutoplayBlocked(null);
      }).catch(() => {
        if (generation !== audioPlaybackGenerationRef.current) return;
        setAudioPlaying(null);
        setAudioAutoplayBlocked(listing.id);
      });
    }
  };

  const enableVideoSound = (listingId: string) => {
    const video = videoRefs.current[listingId];
    if (!video) return;
    video.muted = false;
    video.play().then(() => setVideoSoundBlocked(null)).catch(() => {
      video.muted = true;
      setVideoSoundBlocked(listingId);
    });
  };

  const filteredItems = searchText.trim()
    ? items.filter(row => `${row.name} ${row.description} ${row.category} ${row.city} ${row.seller_username}`
      .toLocaleLowerCase().includes(searchText.trim().toLocaleLowerCase()))
    : items;
  filteredItemsRef.current = filteredItems;
  useEffect(() => {
    if (!filteredItems.length) {
      if (activeListingId !== null) setActiveListingId(null);
      return;
    }
    if (!activeListingId || !filteredItems.some(row => row.id === activeListingId)) {
      setActiveListingId(filteredItems[0].id);
    }
  }, [activeListingId, filteredItems]);
  const activeListingIndex = filteredItems.findIndex(row => row.id === activeListingId);
  const activeListing = activeListingIndex >= 0 ? filteredItems[activeListingIndex] : null;
  const activeMedia = activeListing ? [
    ...(activeListing.images || []).map(url => ({ kind: "image" as const, url })),
    ...(activeListing.videos || []).map(url => ({ kind: "video" as const, url })),
  ][mediaIdxRef.current[activeListing.id] || 0] : null;
  const activeMediaKind = activeMedia?.kind || null;
  const activePlaybackKey = activeMedia?.kind === "video" ? activeMedia.url : activeMedia?.kind;

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const activeId = activeListing?.id || null;
    const activeKind = activeMediaKind;
    const generation = ++audioPlaybackGenerationRef.current;

    Object.entries(audioRefs.current).forEach(([id, audio]) => {
      if (audio && (id !== activeId || activeKind !== "image")) {
        audio.pause();
        audio.currentTime = 0;
      }
    });
    Object.entries(videoRefs.current).forEach(([id, video]) => {
      if (video && (id !== activeId || activeKind !== "video")) video.pause();
    });
    setAudioPlaying(previous => previous === activeId && activeKind === "image" ? previous : null);

    if (!activeId || !activeKind) return;
    if (activeKind === "video") {
      const audio = audioRefs.current[activeId];
      if (audio) {
        audio.pause();
        audio.currentTime = 0;
      }
      setAudioAutoplayBlocked(null);
      const video = videoRefs.current[activeId];
      if (!video) return;
      video.muted = false;
      video.play().then(() => setVideoSoundBlocked(null)).catch(() => {
        video.muted = true;
        setVideoSoundBlocked(activeId);
      });
      return;
    }

    setVideoSoundBlocked(null);
    if (activeListing?.audio) {
      const audio = audioRefs.current[activeId];
      if (!audio) return;
      audio.currentTime = 0;
      audio.play().then(() => {
        if (generation !== audioPlaybackGenerationRef.current || audio.paused) return;
        setAudioPlaying(activeId);
        setAudioAutoplayBlocked(null);
      }).catch(() => {
        if (generation !== audioPlaybackGenerationRef.current) return;
        setAudioPlaying(null);
        setAudioAutoplayBlocked(activeId);
      });
    }
  }, [activeListing?.id, activeListing?.audio, activeMediaKind, activePlaybackKey]);

  const renderItem = ({ item }: { item: Listing }) => {
    const media = [
      ...(item.images || []).map(url => ({ kind: "image" as const, url })),
      ...(item.videos || []).map(url => ({ kind: "video" as const, url })),
    ];
    const index = Math.min(mediaIdx[item.id] || 0, Math.max(media.length - 1, 0));
    const itemPosition = filteredItems.findIndex(row => row.id === item.id);
    const isActiveListing = item.id === activeListingId;
    const shouldPrepareListing = activeListingIndex >= 0
      && itemPosition >= activeListingIndex
      && itemPosition <= activeListingIndex + 1;
    const seller = item.seller_profile;
    const username = seller?.username || item.seller_username || "Vendeur";
    const avatar = seller?.avatar || "";
    const liked = Boolean(item.liked_by_me);
    const saved = savedContactIds.has(item.seller_id);
    const isPlaying = audioPlaying === item.id;
    const average = item.reviews?.length
      ? (item.reviews.reduce((sum, review) => sum + review.rating, 0) / item.reviews.length).toFixed(1)
      : null;
    const detailsExpanded = Boolean(expanded[item.id]);
    const compactActions = pageHeight < 500;

    return (
      <View
        style={[
          styles.feedPage,
          { height: pageHeight },
          Platform.OS === "web" ? ({ scrollSnapAlign: "start", scrollSnapStop: "always" } as any) : null,
        ]}
        testID={`mk-card-${item.id}`}
      >
        <View
          style={styles.mediaStage}
          onLayout={event => {
            const width = Math.round(event.nativeEvent.layout.width);
            if (width > 0 && width !== mediaWidth) setMediaWidth(width);
            if (width > 0 && index > 0) {
              mediaScrollRefs.current[item.id]?.scrollTo({ x: width * index, animated: false });
            }
          }}
          testID={`mk-media-stage-${item.id}`}
        >
          <ScrollView
            ref={ref => { mediaScrollRefs.current[item.id] = ref; }}
            horizontal
            pagingEnabled
            nestedScrollEnabled
            directionalLockEnabled
            alwaysBounceVertical={false}
            showsHorizontalScrollIndicator={false}
            style={StyleSheet.absoluteFill}
            onScroll={event => {
              const width = mediaWidth || event.nativeEvent.layoutMeasurement.width;
              if (!width || media.length < 2) return;
              const nextIndex = Math.max(0, Math.min(media.length - 1, Math.round(event.nativeEvent.contentOffset.x / width)));
              if (mediaIdxRef.current[item.id] !== nextIndex) {
                mediaIdxRef.current[item.id] = nextIndex;
                setMediaIdx(previous => previous[item.id] === nextIndex
                  ? previous
                  : { ...previous, [item.id]: nextIndex });
              }
            }}
            onMomentumScrollEnd={event => {
              const width = mediaWidth || event.nativeEvent.layoutMeasurement.width;
              if (!width) return;
              const nextIndex = Math.max(0, Math.min(media.length - 1, Math.round(event.nativeEvent.contentOffset.x / width)));
              mediaIdxRef.current[item.id] = nextIndex;
              setMediaIdx(previous => previous[item.id] === nextIndex ? previous : { ...previous, [item.id]: nextIndex });
            }}
            testID={`mk-media-carousel-${item.id}`}
          >
            {media.length ? media.map((entry, mediaIndex) => (
              <View
                key={`${entry.kind}-${entry.url}-${mediaIndex}`}
                style={[styles.mediaSlide, { width: mediaWidth || "100%" }]}
              >
                {entry.kind === "video" && Platform.OS === "web" && mediaIndex === index && shouldPrepareListing ? (
                  // @ts-ignore raw HTML video is supported by the Android WebView build.
                  <video
                    ref={(element: HTMLVideoElement | null) => { videoRefs.current[item.id] = element; }}
                    src={resolveMediaUrl(entry.url)}
                    autoPlay={isActiveListing}
                    muted={!isActiveListing}
                    loop
                    playsInline
                    preload={isActiveListing || itemPosition === activeListingIndex + 1 ? "auto" : "metadata"}
                    style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain", objectPosition: "center", backgroundColor: "#000" }}
                    data-testid={`mk-video-${item.id}`}
                  />
                ) : entry.kind === "image" ? (
                  shouldPrepareListing && Math.abs(mediaIndex - index) <= 1 ? <>
                    <Image
                      source={{ uri: resolveMediaUrl(entry.url) }}
                      contentFit="contain"
                      contentPosition="center"
                      cachePolicy="memory-disk"
                      transition={120}
                      recyclingKey={`${item.id}-${mediaIndex}`}
                      style={StyleSheet.absoluteFill}
                      testID={`mk-image-${item.id}-${mediaIndex}`}
                    />
                  </> : <View style={StyleSheet.absoluteFill} />
                ) : (
                  <View style={styles.noMedia}>
                    <Ionicons name="image-outline" size={48} color="rgba(255,255,255,0.65)" />
                    <Text style={styles.noMediaText}>Média indisponible</Text>
                  </View>
                )}
                {shouldPrepareListing && isActiveListing && mediaIndex === index
                  && (entry.kind === "image" || entry.kind === "video") && (
                    <Pressable
                      style={StyleSheet.absoluteFill}
                      onPress={() => handleMediaTap(item, mediaIndex)}
                      accessible={false}
                      testID={`mk-media-tap-${item.id}-${mediaIndex}`}
                    />
                  )}
                {doubleTapLikeId === item.id && isActiveListing && mediaIndex === index && (
                  <View pointerEvents="none" style={styles.doubleTapHeart}>
                    <Ionicons name="heart" size={76} color={theme.colors.danger} />
                  </View>
                )}
              </View>
            )) : (
              <View style={[styles.mediaSlide, { width: mediaWidth || "100%" }]}>
                <View style={styles.noMedia}>
                  <Ionicons name="image-outline" size={48} color="rgba(255,255,255,0.65)" />
                  <Text style={styles.noMediaText}>Média indisponible</Text>
                </View>
              </View>
            )}
          </ScrollView>
          <LinearGradient
            colors={["rgba(5,14,34,0.24)", "transparent", "rgba(5,14,34,0.35)"]}
            locations={[0, 0.55, 1]}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          />
          <View style={styles.topOverlay} pointerEvents="box-none">
            {!!item.audio && Platform.OS === "web" && (
              <>
                {isActiveListing && media[index]?.kind === "image" && <TouchableOpacity style={styles.audioButton} onPress={() => toggleAudio(item)} testID={`mk-audio-toggle-${item.id}`}>
                  <Ionicons name={isPlaying ? "pause" : "musical-notes"} size={15} color="#fff" />
                  <Text style={styles.audioText}>{isPlaying ? "Pause" : audioAutoplayBlocked === item.id ? "Activer musique" : "Musique"}</Text>
                </TouchableOpacity>}
                {/* @ts-ignore RN Web audio element */}
                <audio
                  ref={(element: HTMLAudioElement | null) => { audioRefs.current[item.id] = element; }}
                  src={resolveMediaUrl(item.audio || "")}
                  loop
                  preload={isActiveListing ? "auto" : "none"}
                  onEnded={() => setAudioPlaying(previous => previous === item.id ? null : previous)}
                  style={{ display: "none" }}
                />
              </>
            )}
            {videoSoundBlocked === item.id && isActiveListing && media[index]?.kind === "video" && (
              <TouchableOpacity style={styles.audioButton} onPress={() => enableVideoSound(item.id)} testID={`mk-video-sound-${item.id}`}>
                <Text style={styles.audioText}>Activer le son</Text>
              </TouchableOpacity>
            )}
            {media.length > 1 && (
              <View style={styles.mediaCount}>
                <Text style={styles.mediaCountText}>{index + 1}/{media.length}</Text>
              </View>
            )}
          </View>
        </View>

        <View style={styles.listingDetails} testID={`mk-details-${item.id}`}>
          <View style={styles.listingSummary}>
            <View style={styles.sellerLine}>
              <Text style={styles.sellerName} numberOfLines={1}>{username}</Text>
              {seller?.verified && <Ionicons name="checkmark-circle" size={17} color="#68b4ff" />}
              <View style={styles.categoryPill}><Text style={styles.categoryText}>{item.category}</Text></View>
            </View>
            <Text style={styles.productName} numberOfLines={detailsExpanded ? 2 : 1}>{item.name}</Text>
            <View style={styles.priceLine}>
              <Text style={styles.price}>
                {item.promo_price ?? item.price} {item.currency}
              </Text>
              {item.promo_price != null && (
                <Text style={styles.oldPrice}>{item.price} {item.currency}</Text>
              )}
            </View>
          </View>
          <View style={styles.detailActions}>
            <TouchableOpacity
              onPress={() => setExpanded(previous => ({ ...previous, [item.id]: !previous[item.id] }))}
              testID={`mk-desc-toggle-${item.id}`}
              accessibilityRole="button"
              accessibilityLabel={detailsExpanded ? "Voir moins de détails" : "Voir plus de détails"}
            >
              <Text style={styles.detailLink}>{detailsExpanded ? "Voir moins" : "Voir plus"}</Text>
            </TouchableOpacity>
            {detailsExpanded && (
              <>
                <TouchableOpacity onPress={() => rate(item.id)} style={styles.whatsappAction} testID={`mk-rate-${item.id}`}>
                  <Ionicons name="star-outline" size={15} color="#fff" />
                  <Text style={styles.detailLink}>Avis</Text>
                </TouchableOpacity>
                {!!item.whatsapp && (
                  <TouchableOpacity onPress={() => openWhatsapp(item.whatsapp)} style={styles.whatsappAction} testID={`mk-whatsapp-${item.id}`}>
                    <Ionicons name="logo-whatsapp" size={15} color="#fff" />
                    <Text style={styles.detailLink}>WhatsApp</Text>
                  </TouchableOpacity>
                )}
              </>
            )}
          </View>
          {!!item.description && (
            <Text
              style={styles.description}
              numberOfLines={detailsExpanded ? 5 : 2}
              testID={`mk-desc-${item.id}`}
            >
              {item.description}
            </Text>
          )}
          {detailsExpanded && (
            <View style={styles.productMeta}>
              <Text style={styles.metaText}>📍 {item.city}</Text>
              {average && <Text style={styles.metaText}>⭐ {average}</Text>}
              {media.length > 1 && <Text style={styles.metaText}>• {media.length} médias</Text>}
            </View>
          )}
        </View>

        <View style={[styles.actionRail, compactActions && styles.actionRailCompact]}>
          <View style={styles.sellerAvatarWrap}>
            <TouchableOpacity
              style={styles.avatarButton}
              onPress={() => openContactModal(item)}
              testID={`mk-contact-${item.id}`}
              accessibilityLabel={saved ? `${username}, contact enregistré` : `Ajouter ${username} aux contacts`}
            >
              {avatar
                ? <Image source={{ uri: resolveMediaUrl(avatar) }} style={styles.sellerAvatar} />
                : <View style={styles.avatarFallback}><Text style={styles.avatarLetter}>{username.slice(0, 1).toUpperCase()}</Text></View>}
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.addContactBadge, saved && styles.savedContactBadge]}
              onPress={() => openContactModal(item)}
              testID={`mk-contact-add-${item.id}`}
              accessibilityLabel={saved ? "Contact déjà enregistré" : "Enregistrer le contact"}
            >
              <Ionicons name={saved ? "checkmark" : "add"} size={17} color="#fff" />
            </TouchableOpacity>
          </View>
          <ActionButton
            icon={liked ? "heart" : "heart-outline"}
            color={liked ? "#ff3f65" : "#fff"}
            label={`${item.likes_count || 0}`}
            testID={`mk-like-${item.id}`}
            onPress={() => void toggleLike(item)}
            compact={compactActions}
          />
          <ActionButton
            icon="chatbubble-ellipses"
            label={`${item.comments_count || 0}`}
            testID={`mk-comments-${item.id}`}
            onPress={() => void openComments(item)}
            compact={compactActions}
          />
          <ActionButton
            icon="chatbubbles"
            label="Chat"
            testID={`mk-chat-${item.id}`}
            onPress={() => void openChat(item)}
            busy={socialBusy[`chat:${item.id}`]}
            compact={compactActions}
          />
          <ActionButton
            icon="arrow-redo"
            label="Partager"
            testID={`mk-share-${item.id}`}
            onPress={() => void shareListing(item)}
            compact={compactActions}
            lifted
          />
        </View>
      </View>
    );
  };

  return (
    <View style={[
      styles.viewportRoot,
      Platform.OS === "web" && webViewport ? {
        position: "fixed",
        top: webViewport.top,
        left: 0,
        right: 0,
        width: "100%",
        height: webViewport.height,
        minHeight: 0,
        flex: 0,
        overflow: "hidden",
      } as any : null,
    ]}>
    <View pointerEvents="none" style={styles.bottomBlueBand} />
    <ScreenContainer style={{ flex: 1, backgroundColor: "transparent" }}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.headerButton} testID="mk-back" accessibilityLabel="Retour">
          <Ionicons name="arrow-back" size={22} color="#fff" />
        </TouchableOpacity>
        {searchOpen ? (
          <TextInput
            value={searchText}
            onChangeText={setSearchText}
            placeholder="Rechercher un produit"
            placeholderTextColor="rgba(255,255,255,0.72)"
            autoFocus
            style={styles.searchInput}
            returnKeyType="search"
            testID="mk-search-input"
          />
        ) : (
          <Text style={styles.headerTitle}>{t("marketplace.title")}</Text>
        )}
        <TouchableOpacity
          onPress={() => {
            if (searchOpen) { setSearchText(""); setSearchOpen(false); }
            else setSearchOpen(true);
          }}
          style={styles.headerButton}
          testID="mk-search"
          accessibilityLabel={searchOpen ? "Fermer la recherche" : "Rechercher"}
        >
          <Ionicons name={searchOpen ? "close" : "search"} size={22} color="#fff" />
        </TouchableOpacity>
        {!isPending ? (
          <TouchableOpacity onPress={() => router.push("/(app)/marketplace-create" as any)} style={styles.createButton} testID="mk-create" accessibilityLabel="Publier une annonce">
            <Ionicons name="add" size={25} color="#fff" />
          </TouchableOpacity>
        ) : null}
      </View>
      {notice && (
        <View style={[styles.notice, notice.error && styles.noticeError]} testID="mk-notice">
          <Text style={styles.noticeText}>{notice.text}</Text>
          <TouchableOpacity onPress={() => setNotice(null)} accessibilityLabel="Fermer le message">
            <Ionicons name="close" size={18} color="#fff" />
          </TouchableOpacity>
        </View>
      )}
      {loading ? (
        <View style={styles.loadingState}><ActivityIndicator size="large" color={theme.colors.primary} /><Text style={styles.loadingText}>Chargement des annonces…</Text></View>
      ) : loadError ? (
        <View style={styles.emptyState}>
          <Ionicons name="cloud-offline-outline" size={42} color={theme.colors.primary} />
          <Text style={styles.emptyTitle}>Marketplace indisponible</Text>
          <Text style={styles.emptyText}>{loadError}</Text>
          <TouchableOpacity onPress={() => { setLoading(true); void load(); }} style={styles.retryButton} testID="mk-retry">
            <Text style={styles.retryText}>Réessayer</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={[styles.feedArea, { marginBottom: bottomNavHeight }, styles.feedAreaClip]} onLayout={event => {
          const height = Math.round(event.nativeEvent.layout.height);
          if (height > 0 && height !== pageHeight) setPageHeight(height);
        }}>
          <FlatList
            ref={listRef}
            data={filteredItems}
            style={Platform.OS === "web" ? ({ height: "100%", scrollSnapType: "y mandatory", overscrollBehaviorY: "contain", WebkitOverflowScrolling: "touch" } as any) : undefined}
            contentContainerStyle={{ flexGrow: 1, backgroundColor: "#000" }}
            keyExtractor={row => row.id}
            renderItem={renderItem}
            scrollEnabled={filteredItems.length > 0}
            getItemLayout={(_, index) => ({ length: pageHeight, offset: pageHeight * index, index })}
            onScrollToIndexFailed={({ index, averageItemLength }) => {
              listRef.current?.scrollToOffset({ offset: averageItemLength * index, animated: false });
            }}
            onScroll={Platform.OS === "web" ? event => {
              if (!pageHeight || !filteredItemsRef.current.length) return;
              const nextIndex = Math.max(
                0,
                Math.min(filteredItemsRef.current.length - 1, Math.round(event.nativeEvent.contentOffset.y / pageHeight)),
              );
              const nextListing = filteredItemsRef.current[nextIndex];
              if (nextListing && nextListing.id !== activeListingId) {
                setActiveListingId(nextListing.id);
                markListingSeen(nextListing.id);
              }
            } : undefined}
            scrollEventThrottle={Platform.OS === "web" ? 120 : 16}
            pagingEnabled
            snapToInterval={pageHeight}
            snapToAlignment="start"
            decelerationRate="fast"
            disableIntervalMomentum
            showsVerticalScrollIndicator={false}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={theme.colors.primary} />}
            onViewableItemsChanged={onViewableItemsChanged}
            viewabilityConfig={viewabilityConfig}
            ListEmptyComponent={
              <View style={[styles.emptyState, { height: pageHeight }]}>
                <Ionicons name="cart-outline" size={48} color={theme.colors.primary} />
                <Text style={styles.emptyTitle}>{searchText ? "Aucune annonce trouvée" : t("marketplace.empty_title")}</Text>
                <Text style={styles.emptyText}>{searchText ? "Essayez un autre nom ou une autre catégorie." : t("marketplace.empty_hint")}</Text>
              </View>
            }
            testID="mk-feed"
          />
        </View>
      )}
      <Modal visible={!!contactTarget} transparent animationType="fade" onRequestClose={() => setContactTarget(null)}>
        <Pressable style={styles.modalBackdrop} onPress={() => !contactBusy && setContactTarget(null)} testID="mk-contact-backdrop">
          <Pressable onPress={event => event.stopPropagation()} style={styles.contactModal}>
            <TouchableOpacity
              style={styles.modalClose}
              onPress={() => setContactTarget(null)}
              disabled={contactBusy}
              accessibilityLabel="Fermer"
              testID="mk-contact-close"
            >
              <Ionicons name="close" size={21} color={theme.colors.textPrimary} />
            </TouchableOpacity>
            <View style={styles.contactIcon}><Ionicons name="person-add" size={28} color={theme.colors.primary} /></View>
            <Text style={styles.modalTitle}>Enregistrer le contact</Text>
            <Text style={styles.modalCopy}>Pour discuter avec ce vendeur, veuillez d’abord enregistrer son contact dans vos contacts.</Text>
            {contactTarget && (
              <View style={styles.sellerCard}>
                {contactTarget.seller_profile?.avatar
                  ? <Image source={{ uri: resolveMediaUrl(contactTarget.seller_profile.avatar) }} style={styles.modalAvatar} />
                  : <View style={[styles.modalAvatar, styles.modalAvatarFallback]}><Text style={styles.modalAvatarLetter}>{(contactTarget.seller_profile?.username || contactTarget.seller_username || "V").slice(0, 1).toUpperCase()}</Text></View>}
                <View style={styles.sellerCardText}>
                  <View style={styles.modalSellerNameLine}>
                    <Text style={styles.modalSellerName} numberOfLines={1}>{contactTarget.seller_profile?.username || contactTarget.seller_username || "Vendeur"}</Text>
                    {contactTarget.seller_profile?.verified && <Ionicons name="checkmark-circle" size={16} color={theme.colors.primary} />}
                  </View>
                  <Text style={styles.phoneText}>{contactTarget.whatsapp || "Numéro non communiqué"}</Text>
                </View>
                {savedContactIds.has(contactTarget.seller_id) && <Ionicons name="checkmark-circle" size={22} color={theme.colors.success} />}
              </View>
            )}
            {!!contactError && <Text style={styles.modalError} testID="mk-contact-error">{contactError}</Text>}
            <View style={styles.modalButtons}>
              <TouchableOpacity
                style={styles.cancelButton}
                onPress={() => { setContactTarget(null); setContactError(""); }}
                disabled={contactBusy}
                testID="mk-contact-cancel"
              >
                <Text style={styles.cancelButtonText}>Annuler</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.saveButton, contactBusy && { opacity: 0.75 }]}
                onPress={() => contactTarget && void saveContact(contactTarget)}
                disabled={contactBusy || !contactTarget}
                testID="mk-contact-save"
              >
                {contactBusy
                  ? <ActivityIndicator size="small" color="#fff" />
                  : <Ionicons name={contactTarget && savedContactIds.has(contactTarget.seller_id) ? "checkmark" : "person-add"} size={17} color="#fff" />}
                <Text style={styles.saveButtonText}>
                  {contactBusy ? "Enregistrement…" : contactTarget && savedContactIds.has(contactTarget.seller_id) ? "Contact enregistré" : "Enregistrer le contact"}
                </Text>
              </TouchableOpacity>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      <Modal visible={!!commentsTarget} transparent animationType="slide" onRequestClose={() => setCommentsTarget(null)}>
        <View style={styles.commentsBackdrop}>
          <KeyboardAvoidingView
            behavior="padding"
            style={styles.commentsSheet}
            keyboardVerticalOffset={isApkWebView ? 0 : 12}
          >
            <View style={styles.commentsHeader}>
              <View>
                <Text style={styles.commentsTitle}>Commentaires</Text>
                <Text style={styles.commentsSubtitle} numberOfLines={1}>{commentsTarget?.name}</Text>
              </View>
              <View style={styles.commentsHeaderActions}>
                {commentsTarget && mainUser?.id === commentsTarget.seller_id && (
                  <TouchableOpacity
                    style={[styles.commentsToggle, commentsTarget.comments_enabled === false && styles.commentsToggleClosed]}
                    onPress={() => void toggleListingComments()}
                    disabled={!!socialBusy[`comments:${commentsTarget.id}`]}
                    accessibilityRole="button"
                    accessibilityLabel={commentsTarget.comments_enabled === false ? "Activer les commentaires" : "Fermer les commentaires"}
                    testID="mk-comments-toggle"
                  >
                    {socialBusy[`comments:${commentsTarget.id}`]
                      ? <ActivityIndicator size="small" color={theme.colors.primary} />
                      : <Ionicons name={commentsTarget.comments_enabled === false ? "lock-open-outline" : "lock-closed-outline"} size={14} color={theme.colors.primary} />}
                    <Text style={styles.commentsToggleText}>
                      {commentsTarget.comments_enabled === false ? "Activer" : "Fermer"}
                    </Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity onPress={() => setCommentsTarget(null)} accessibilityLabel="Fermer les commentaires" testID="mk-comments-close">
                  <Ionicons name="close" size={23} color={theme.colors.textPrimary} />
                </TouchableOpacity>
              </View>
            </View>
            {commentsTarget?.comments_enabled === false && (
              <View style={styles.commentsClosedNotice} testID="mk-comments-closed">
                <Ionicons name="lock-closed-outline" size={15} color={theme.colors.textSecondary} />
                <Text style={styles.commentsClosedText}>Le vendeur a fermé les commentaires. Les messages publiés restent visibles.</Text>
              </View>
            )}
            {commentsLoading ? <ActivityIndicator color={theme.colors.primary} style={{ padding: 22 }} /> : (
              <ScrollView style={styles.commentsList} contentContainerStyle={{ paddingBottom: 12 }} keyboardShouldPersistTaps="handled">
                {comments.length ? comments.map(comment => (
                  <View key={comment.id} style={styles.commentThread} testID={`mk-comment-thread-${comment.id}`}>
                    <View style={styles.commentRow}>
                      <View style={styles.commentAvatar}><Text style={styles.commentAvatarText}>{comment.username.slice(0, 1).toUpperCase()}</Text></View>
                      <View style={styles.commentBody}>
                        <Text style={styles.commentName}>{comment.username}</Text>
                        <Text style={styles.commentText}>{comment.text}</Text>
                      </View>
                      {canDeleteComment(comment) && (
                        <TouchableOpacity
                          onPress={() => confirmDeleteComment(comment)}
                          disabled={!!deletingCommentId}
                          style={styles.deleteCommentButton}
                          accessibilityRole="button"
                          accessibilityLabel={`Supprimer le commentaire de ${comment.username}`}
                          testID={`mk-comment-delete-${comment.id}`}
                        >
                          {deletingCommentId === comment.id
                            ? <ActivityIndicator size="small" color={theme.colors.danger} />
                            : <Ionicons name="trash-outline" size={17} color={theme.colors.danger} />}
                        </TouchableOpacity>
                      )}
                    </View>
                    {commentsTarget?.comments_enabled !== false && (
                      <TouchableOpacity
                        onPress={() => { setReplyTarget(comment); setCommentText(""); }}
                        style={styles.replyButton}
                        accessibilityRole="button"
                        accessibilityLabel={`Répondre à ${comment.username}`}
                        testID={`mk-comment-reply-${comment.id}`}
                      >
                        <Text style={styles.replyButtonText}>Répondre</Text>
                        {!!comment.replies?.length && (
                          <Text style={styles.replyCount}>
                            {comment.replies.length} {comment.replies.length > 1 ? "réponses" : "réponse"}
                          </Text>
                        )}
                      </TouchableOpacity>
                    )}
                    {!!comment.replies?.length && (
                      <View style={styles.replyThread}>
                        {comment.replies.map(reply => (
                          <View key={reply.id} style={styles.replyRow} testID={`mk-comment-reply-row-${reply.id}`}>
                            <View style={styles.replyAvatar}>
                              <Text style={styles.replyAvatarText}>{reply.username.slice(0, 1).toUpperCase()}</Text>
                            </View>
                            <View style={styles.commentBody}>
                              <Text style={styles.commentName}>{reply.username}</Text>
                              <Text style={styles.commentText}>{reply.text}</Text>
                            </View>
                            {canDeleteComment(reply) && (
                              <TouchableOpacity
                                onPress={() => confirmDeleteComment(reply)}
                                disabled={!!deletingCommentId}
                                style={styles.deleteCommentButton}
                                accessibilityRole="button"
                                accessibilityLabel={`Supprimer la réponse de ${reply.username}`}
                                testID={`mk-comment-delete-${reply.id}`}
                              >
                                {deletingCommentId === reply.id
                                  ? <ActivityIndicator size="small" color={theme.colors.danger} />
                                  : <Ionicons name="trash-outline" size={16} color={theme.colors.danger} />}
                              </TouchableOpacity>
                            )}
                          </View>
                        ))}
                      </View>
                    )}
                  </View>
                )) : (
                  <View style={styles.noComments}><Ionicons name="chatbubble-ellipses-outline" size={30} color={theme.colors.textMuted} /><Text style={styles.noCommentsText}>Soyez le premier à commenter.</Text></View>
                )}
              </ScrollView>
            )}
            {replyTarget && commentsTarget?.comments_enabled !== false && (
              <View style={styles.replyingTo} testID="mk-replying-to">
                <Text style={styles.replyingToText}>Réponse à {replyTarget.username}</Text>
                <TouchableOpacity
                  onPress={() => { setReplyTarget(null); setCommentText(""); }}
                  accessibilityLabel="Annuler la réponse"
                  testID="mk-reply-cancel"
                >
                  <Ionicons name="close" size={17} color={theme.colors.textSecondary} />
                </TouchableOpacity>
              </View>
            )}
            {commentsTarget?.comments_enabled === false ? (
              <View style={styles.commentComposerClosed} testID="mk-comment-composer-closed">
                <Ionicons name="lock-closed-outline" size={17} color={theme.colors.textSecondary} />
                <Text style={styles.commentComposerClosedText}>La saisie est désactivée pour cette annonce.</Text>
              </View>
            ) : <View style={styles.commentComposer}>
              <TextInput
                value={commentText}
                onChangeText={setCommentText}
                placeholder={replyTarget ? `Répondre à ${replyTarget.username}…` : "Écrire un commentaire…"}
                placeholderTextColor={theme.colors.textMuted}
                style={styles.commentInput}
                maxLength={1000}
                multiline
                returnKeyType="send"
                onSubmitEditing={() => void submitComment()}
                testID={replyTarget ? "mk-reply-input" : "mk-comment-input"}
              />
              <TouchableOpacity
                onPress={() => void submitComment()}
                disabled={!commentText.trim() || commentBusy}
                style={[styles.commentSend, (!commentText.trim() || commentBusy) && { opacity: 0.45 }]}
                accessibilityLabel={replyTarget ? "Publier la réponse" : "Publier le commentaire"}
                testID={replyTarget ? "mk-reply-send" : "mk-comment-send"}
              >
                {commentBusy ? <ActivityIndicator size="small" color="#fff" /> : <Ionicons name="send" size={17} color="#fff" />}
              </TouchableOpacity>
            </View>}
          </KeyboardAvoidingView>
        </View>
      </Modal>
      {mainUser ? <BottomNav bottomInsetOverride={parentSafeAreaIncludesBottom ? 0 : undefined} onHeightChange={height => {
        const clearance = height > 0 ? height : 0;
        setBottomNavHeight(previous => previous === clearance ? previous : clearance);
      }} /> : null}
    </ScreenContainer>
    </View>
  );
}

function ActionButton({
  icon, label, color = "#fff", onPress, testID, busy = false, compact = false, lifted = false,
}: {
  icon: React.ComponentProps<typeof Ionicons>["name"];
  label: string; color?: string; onPress: () => void; testID: string; busy?: boolean; compact?: boolean; lifted?: boolean;
}) {
  return (
    <TouchableOpacity style={[styles.actionButton, compact && styles.actionButtonCompact, lifted && styles.actionButtonLifted]} onPress={onPress} testID={testID} accessibilityRole="button" accessibilityLabel={`${label}`}>
      <View style={[styles.actionIcon, compact && styles.actionIconCompact]}>
        {busy ? <ActivityIndicator size="small" color={color} /> : <Ionicons name={icon} size={compact ? 21 : 25} color={color} />}
      </View>
      <Text style={[styles.actionLabel, compact && styles.actionLabelCompact]}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  header: { height: MARKETPLACE_HEADER_HEIGHT, backgroundColor: theme.colors.primary, flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 10, zIndex: 2 },
  headerButton: { width: 38, height: 38, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.16)", alignItems: "center", justifyContent: "center" },
  headerTitle: { flex: 1, color: "#fff", fontWeight: "900", fontSize: 19 },
  searchInput: { flex: 1, height: 42, color: "#fff", fontSize: 15, outlineStyle: "none" as any },
  createButton: { width: 40, height: 40, borderRadius: 22, backgroundColor: "#10B981", alignItems: "center", justifyContent: "center" },
  notice: { zIndex: 3, flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "#10845f", paddingHorizontal: 14, paddingVertical: 9 },
  noticeError: { backgroundColor: "#a62e3d" },
  noticeText: { flex: 1, color: "#fff", fontSize: 12, fontWeight: "700", lineHeight: 17 },
  viewportRoot: { flex: 1, minHeight: 0, backgroundColor: "#000" },
  bottomBlueBand: { position: "absolute", left: 0, right: 0, bottom: 0, height: MARKETPLACE_HEADER_HEIGHT, backgroundColor: theme.colors.primary, zIndex: 0 },
  feedArea: { flex: 1, backgroundColor: "#000", borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.primary },
  feedAreaClip: { minHeight: 0, overflow: "hidden" },
  feedPage: { width: "100%", maxWidth: 680, alignSelf: "center", overflow: "hidden", backgroundColor: "#000", position: "relative" },
  mediaStage: { flex: 1, minHeight: 220, position: "relative", overflow: "hidden", backgroundColor: "#000" },
  mediaSlide: { height: "100%", position: "relative", overflow: "hidden", backgroundColor: "#000", alignItems: "center", justifyContent: "center" },
  doubleTapHeart: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", zIndex: 2 },
  noMedia: { ...StyleSheet.absoluteFillObject, justifyContent: "center", alignItems: "center", backgroundColor: "#111" },
  noMediaText: { color: "rgba(255,255,255,0.75)", marginTop: 8, fontWeight: "700" },
  topOverlay: { position: "absolute", top: 12, left: 12, right: 12, zIndex: 2, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  audioButton: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 18, backgroundColor: "rgba(0,0,0,0.45)" },
  audioText: { color: "#fff", fontSize: 11, fontWeight: "800" },
  mediaCount: { marginLeft: "auto", marginTop: 12, backgroundColor: "rgba(0,0,0,0.48)", borderRadius: 15, paddingHorizontal: 10, paddingVertical: 5 },
  mediaCountText: { color: "#fff", fontWeight: "800", fontSize: 11 },
  actionRail: { position: "absolute", right: 8, bottom: 18, width: 56, flexDirection: "column", alignItems: "center", justifyContent: "flex-end", gap: 10, zIndex: 3 },
  actionRailCompact: { bottom: 18, gap: 4 },
  sellerAvatarWrap: { width: 42, height: 46, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  avatarButton: { width: 38, height: 38, borderRadius: 20, borderWidth: 2, borderColor: "#fff", overflow: "hidden", backgroundColor: "#dbeafe" },
  sellerAvatar: { width: "100%", height: "100%" },
  avatarFallback: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.primary },
  avatarLetter: { color: "#fff", fontWeight: "900", fontSize: 17 },
  addContactBadge: { position: "absolute", bottom: -1, width: 19, height: 19, borderRadius: 10, backgroundColor: "#ee3d65", alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: "#fff" },
  savedContactBadge: { backgroundColor: "#10B981" },
  actionButton: { width: 54, minHeight: 45, alignItems: "center", justifyContent: "center", gap: 1 },
  actionIcon: { width: 36, height: 36, borderRadius: 19, backgroundColor: "rgba(255,255,255,0.09)", alignItems: "center", justifyContent: "center" },
  actionIconCompact: { width: 32, height: 32 },
  actionButtonCompact: { minHeight: 0 },
  actionButtonLifted: { transform: [{ translateY: -10 }] },
  actionLabel: { color: "#fff", textAlign: "center", fontSize: 9, fontWeight: "800", maxWidth: "100%" },
  actionLabelCompact: { fontSize: 8 },
  listingDetails: { position: "absolute", left: 0, right: 72, bottom: 18, paddingHorizontal: 16, paddingTop: 7, paddingBottom: 5, gap: 4, zIndex: 2 },
  listingSummary: { gap: 2 },
  sellerLine: { flexDirection: "row", alignItems: "center", gap: 5 },
  sellerName: { color: "#fff", fontSize: 15, fontWeight: "900", maxWidth: "72%", textShadowColor: "rgba(0,0,0,.65)", textShadowRadius: 5 },
  categoryPill: { marginLeft: "auto", backgroundColor: "rgba(255,255,255,0.2)", paddingHorizontal: 8, paddingVertical: 4, borderRadius: 12 },
  categoryText: { color: "#fff", fontSize: 9, fontWeight: "800" },
  productName: { color: "#fff", fontSize: 15, fontWeight: "900", lineHeight: 20, textShadowColor: "rgba(0,0,0,.8)", textShadowRadius: 5 },
  description: { color: "rgba(255,255,255,0.96)", fontSize: 12, lineHeight: 17, textShadowColor: "rgba(0,0,0,.85)", textShadowRadius: 4 },
  productMeta: { flexDirection: "row", alignItems: "center", gap: 9, marginTop: 1 },
  metaText: { color: "rgba(255,255,255,0.92)", fontSize: 10, fontWeight: "700", textShadowColor: "rgba(0,0,0,.8)", textShadowRadius: 4 },
  priceLine: { flexDirection: "row", alignItems: "baseline", gap: 8, marginTop: 0 },
  price: { color: "#fff", fontSize: 16, fontWeight: "900", textShadowColor: "rgba(0,0,0,.9)", textShadowRadius: 5 },
  oldPrice: { color: "rgba(255,255,255,0.72)", fontSize: 12, textDecorationLine: "line-through" },
  detailActions: { flexDirection: "row", alignItems: "center", gap: 14, marginTop: 1, minHeight: 18 },
  detailLink: { color: "#fff", fontSize: 11, fontWeight: "800", textShadowColor: "rgba(0,0,0,.9)", textShadowRadius: 4 },
  whatsappAction: { flexDirection: "row", alignItems: "center", gap: 4 },
  loadingState: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#fff", gap: 12 },
  loadingText: { color: theme.colors.textPrimary, fontSize: 13, fontWeight: "700" },
  emptyState: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#fff", paddingHorizontal: 28, gap: 9 },
  emptyTitle: { color: theme.colors.textPrimary, fontSize: 17, fontWeight: "900", textAlign: "center", marginTop: 6 },
  emptyText: { color: theme.colors.textSecondary, textAlign: "center", fontSize: 13, lineHeight: 19 },
  retryButton: { marginTop: 8, paddingHorizontal: 22, paddingVertical: 11, backgroundColor: theme.colors.primary, borderRadius: 13 },
  retryText: { color: "#fff", fontWeight: "900" },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(5,15,35,0.64)", justifyContent: "center", alignItems: "center", padding: 18 },
  contactModal: { width: "100%", maxWidth: 410, borderRadius: 24, backgroundColor: "#fff", padding: 22, alignItems: "center", ...theme.shadow.lifted },
  modalClose: { position: "absolute", right: 12, top: 12, width: 34, height: 34, borderRadius: 18, backgroundColor: "#F1F5F9", alignItems: "center", justifyContent: "center" },
  contactIcon: { width: 58, height: 58, borderRadius: 18, backgroundColor: theme.colors.primaryBg, alignItems: "center", justifyContent: "center", marginTop: 4, marginBottom: 10 },
  modalTitle: { color: theme.colors.textPrimary, fontSize: 20, fontWeight: "900", textAlign: "center" },
  modalCopy: { color: theme.colors.textSecondary, fontSize: 13, lineHeight: 19, textAlign: "center", marginTop: 7, marginBottom: 17 },
  sellerCard: { width: "100%", minHeight: 70, flexDirection: "row", alignItems: "center", gap: 10, padding: 10, borderRadius: 15, backgroundColor: "#F8FAFC", borderWidth: 1, borderColor: theme.colors.border },
  modalAvatar: { width: 48, height: 48, borderRadius: 25 },
  modalAvatarFallback: { backgroundColor: theme.colors.primaryBg, alignItems: "center", justifyContent: "center" },
  modalAvatarLetter: { color: theme.colors.primary, fontWeight: "900", fontSize: 19 },
  sellerCardText: { flex: 1, minWidth: 0 },
  modalSellerNameLine: { flexDirection: "row", alignItems: "center", gap: 5 },
  modalSellerName: { color: theme.colors.textPrimary, fontSize: 14, fontWeight: "900", flexShrink: 1 },
  phoneText: { color: theme.colors.textSecondary, fontSize: 12, marginTop: 4 },
  modalError: { width: "100%", color: "#b42335", fontSize: 12, lineHeight: 17, backgroundColor: "#fff0f1", padding: 9, borderRadius: 10, marginTop: 10 },
  modalButtons: { width: "100%", flexDirection: "row", gap: 9, marginTop: 16 },
  cancelButton: { minHeight: 48, minWidth: 90, flex: 0.8, paddingHorizontal: 12, borderRadius: 14, backgroundColor: "#EEF2F7", alignItems: "center", justifyContent: "center" },
  cancelButtonText: { color: theme.colors.textPrimary, fontWeight: "900", fontSize: 13 },
  saveButton: { minHeight: 48, flex: 1.4, paddingHorizontal: 12, borderRadius: 14, backgroundColor: theme.colors.primary, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 7 },
  saveButtonText: { color: "#fff", fontWeight: "900", fontSize: 12, textAlign: "center" },
  commentsBackdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(5,15,35,0.58)" },
  commentsSheet: { maxHeight: "82%", minHeight: "48%", backgroundColor: "#fff", borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 18, paddingTop: 17, paddingBottom: Platform.OS === "web" ? 14 : 24 },
  commentsHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  commentsHeaderActions: { flexDirection: "row", alignItems: "center", gap: 12 },
  commentsToggle: { minHeight: 34, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, paddingHorizontal: 10, borderRadius: 17, backgroundColor: theme.colors.primaryBg },
  commentsToggleClosed: { backgroundColor: "#EEF2F7" },
  commentsToggleText: { color: theme.colors.primary, fontSize: 11, fontWeight: "800" },
  commentsClosedNotice: { flexDirection: "row", alignItems: "center", gap: 7, marginTop: 10, paddingHorizontal: 10, paddingVertical: 9, borderRadius: 10, backgroundColor: "#F1F5F9" },
  commentsClosedText: { flex: 1, color: theme.colors.textSecondary, fontSize: 11, lineHeight: 15 },
  commentsTitle: { color: theme.colors.textPrimary, fontSize: 17, fontWeight: "900" },
  commentsSubtitle: { color: theme.colors.textSecondary, fontSize: 11, marginTop: 2, maxWidth: 280 },
  commentsList: { flexGrow: 1, flexShrink: 1, marginTop: 6 },
  commentRow: { flexDirection: "row", alignItems: "flex-start", gap: 9, paddingVertical: 10 },
  commentAvatar: { width: 32, height: 32, borderRadius: 17, backgroundColor: theme.colors.primaryBg, alignItems: "center", justifyContent: "center" },
  commentAvatarText: { color: theme.colors.primary, fontSize: 13, fontWeight: "900" },
  deleteCommentButton: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.dangerBg, marginLeft: 4 },
  commentThread: { paddingVertical: 4 },
  commentBody: { flex: 1 },
  commentName: { color: theme.colors.textPrimary, fontSize: 12, fontWeight: "900", marginBottom: 2 },
  commentText: { color: theme.colors.textPrimary, fontSize: 13, lineHeight: 18 },
  replyButton: { flexDirection: "row", alignItems: "center", gap: 12, marginLeft: 41, paddingVertical: 6, alignSelf: "flex-start" },
  replyButtonText: { color: theme.colors.primary, fontSize: 11, fontWeight: "800" },
  replyCount: { color: theme.colors.textMuted, fontSize: 10, fontWeight: "600" },
  replyThread: { marginLeft: 18, paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: theme.colors.border, marginBottom: 8 },
  replyRow: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 8 },
  replyAvatar: { width: 26, height: 26, borderRadius: 14, backgroundColor: theme.colors.primaryBg, alignItems: "center", justifyContent: "center" },
  replyAvatarText: { color: theme.colors.primary, fontSize: 11, fontWeight: "900" },
  replyingTo: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingVertical: 7, borderTopWidth: 1, borderTopColor: theme.colors.border, backgroundColor: theme.colors.primaryBg },
  replyingToText: { color: theme.colors.primary, fontSize: 11, fontWeight: "800" },
  noComments: { alignItems: "center", justifyContent: "center", paddingVertical: 34, gap: 8 },
  noCommentsText: { color: theme.colors.textSecondary, fontSize: 13 },
  commentComposer: { flexDirection: "row", alignItems: "flex-end", gap: 9, paddingTop: 10, borderTopWidth: 1, borderTopColor: theme.colors.border },
  commentComposerClosed: { flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 13, borderTopWidth: 1, borderTopColor: theme.colors.border },
  commentComposerClosedText: { color: theme.colors.textSecondary, fontSize: 12, fontWeight: "700" },
  commentInput: { flex: 1, minHeight: 44, maxHeight: 100, borderRadius: 15, backgroundColor: "#F1F5F9", paddingHorizontal: 13, paddingVertical: 10, color: theme.colors.textPrimary, fontSize: 13, outlineStyle: "none" as any },
  commentSend: { width: 42, height: 42, borderRadius: 22, backgroundColor: theme.colors.primary, alignItems: "center", justifyContent: "center" },
});

export default function MarketplaceScreen() {
  const { t } = useI18n();
  return (
    <FeatureGuard featureKey="marketplace" title={t("marketplace.disabled")}>
      <MarketplaceScreenInner />
    </FeatureGuard>
  );
}
