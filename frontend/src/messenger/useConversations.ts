import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { api, getApiBaseUrl, reportChatUnauthorized } from "@/src/api";
import { messengerApi, messengerErrorMessage } from "./api";
import type { Conversation, ReadReceipts } from "./types";
import {
  addPendingRead, getCachedConversations, getCachedMessages, getMemoryCachedConversations, getMemoryCachedMessages,
  getPendingReads, removePendingRead, saveCachedConversations, saveCachedMessages,
} from "./offlineCache";
import { mergeRecent } from "./historySync";
import { sortConversations } from "./conversationOrder";
import { loadConversationPages, mergeConversationRows } from "./conversationPagination";
import { createRealtimeRefreshScheduler } from "./realtimeRefresh";

const PRELOAD_CONVERSATION_LIMIT = 8;
const PRELOAD_CONCURRENCY = 1;
const PRELOAD_START_DELAY_MS = 350;

type TypingPresence = { userId?: string; username?: string };
export function useConversations(currentUserId?: string) {
  const initialCached = currentUserId ? getMemoryCachedConversations(currentUserId) : null;
  const [items, setItems] = useState<Conversation[]>(() => initialCached || []);
  const [itemsUserId, setItemsUserId] = useState<string | undefined>(() => initialCached ? currentUserId : undefined);
  const [loading, setLoading] = useState(() => !initialCached);
  const [error, setError] = useState("");
  const [archived, setArchived] = useState(false);
  const [version, setVersion] = useState(0);
  const [feedVersion, setFeedVersion] = useState(0);
  const [readReceipts, setReadReceipts] = useState<Record<string, ReadReceipts>>({});
  const [typingByConversation, setTypingByConversation] = useState<Record<string, TypingPresence>>({});
  const itemsRef = useRef<Conversation[]>([]);
  const itemsUserIdRef = useRef<string | undefined>(undefined);
  const refreshRequest = useRef(0);
  const typingTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const currentUserIdRef = useRef(currentUserId);
  const archivedRef = useRef(archived);
  const pendingReads = useRef(new Set<string>());
  const pendingReadOwner = useRef(currentUserId);
  const preloadedSignatures = useRef<Map<string, string>>(new Map());
  const preloadingIds = useRef<Set<string>>(new Set());
  currentUserIdRef.current = currentUserId;
  archivedRef.current = archived;
  itemsRef.current = items;
  itemsUserIdRef.current = itemsUserId;

  const preloadConversations = useCallback((userId: string, rows: Conversation[]) => {
    if (!userId || !rows.length) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const prioritized = [...rows]
      .sort((a, b) => {
        if ((b.unread > 0 ? 1 : 0) !== (a.unread > 0 ? 1 : 0)) return b.unread > 0 ? 1 : -1;
        return Date.parse(b.updated_at || "") - Date.parse(a.updated_at || "");
      })
      .slice(0, PRELOAD_CONVERSATION_LIMIT);
    const queue = prioritized.filter(row => {
      const signature = `${row.last_message?.id || ""}:${row.updated_at || ""}`;
      if (preloadingIds.current.has(row.id)) return false;
      if (preloadedSignatures.current.get(row.id) === signature && getMemoryCachedMessages(userId, row.id)) {
        return false;
      }
      return true;
    });
    if (!queue.length) return;

    let cursor = 0;
    const worker = async () => {
      while (cursor < queue.length && currentUserIdRef.current === userId) {
        const conv = queue[cursor++];
        const signature = `${conv.last_message?.id || ""}:${conv.updated_at || ""}`;
        preloadingIds.current.add(conv.id);
        try {
          const held = getMemoryCachedMessages(userId, conv.id)
            || await getCachedMessages(userId, conv.id).catch(() => null) || [];
          if (currentUserIdRef.current !== userId) return;
          const result = await messengerApi.messages(conv.id);
          if (currentUserIdRef.current !== userId) return;
          // Add the newest page to the history held: never shrink it.
          await saveCachedMessages(userId, conv.id, mergeRecent(held, result.items, result.has_more));
          preloadedSignatures.current.set(conv.id, signature);
        } catch {
          // Background preloading is best-effort and must not surface errors.
        } finally {
          preloadingIds.current.delete(conv.id);
        }
      }
    };

    const workers = Math.min(PRELOAD_CONCURRENCY, queue.length);
    setTimeout(() => {
      if (currentUserIdRef.current !== userId) return;
      for (let i = 0; i < workers; i++) void worker();
    }, PRELOAD_START_DELAY_MS);
  }, []);

  const syncRead = useCallback(async (userId: string, conversationId: string) => {
    if (currentUserIdRef.current !== userId) return;
    try {
      await messengerApi.markConversationRead(conversationId);
      await removePendingRead(userId, conversationId);
      pendingReads.current.delete(conversationId);
    } catch {
      // Keep the local unread override and retry on the next refresh/reconnect.
    }
  }, []);

  const refresh = useCallback(async () => {
    const userId = currentUserId;
    const requestId = ++refreshRequest.current;
    if (!userId) {
      setItems([]);
      itemsRef.current = [];
      setItemsUserId(undefined);
      itemsUserIdRef.current = undefined;
      setError("");
      setLoading(false);
      return;
    }
    const isCurrentRequest = () =>
      refreshRequest.current === requestId
      && currentUserIdRef.current === userId
      && archivedRef.current === archived;
    try {
      const savedReadsPromise = getPendingReads(userId).then(savedReads => {
        savedReads.forEach(id => pendingReads.current.add(id));
        if (pendingReads.current.size) {
          void Promise.all([...pendingReads.current].map(id => syncRead(userId, id)));
        }
      }).catch(() => undefined);
      await savedReadsPromise;
      const rows = await loadConversationPages(
        (cursor, limit) => {
          if (!isCurrentRequest()) return Promise.reject(new Error("Actualisation remplacée."));
          return messengerApi.conversationsPage(archived, cursor, limit);
        },
        async page => {
          if (!isCurrentRequest()) return;
          const pageRows = page.map(row => pendingReads.current.has(row.id) ? { ...row, unread: 0 } : row);
          const currentlyShown = itemsUserIdRef.current === userId ? itemsRef.current : [];
          const visiblePartial = sortConversations(mergeConversationRows(currentlyShown, pageRows));
          itemsRef.current = visiblePartial;
          itemsUserIdRef.current = userId;
          setItems(visiblePartial);
          setItemsUserId(userId);
          setLoading(false);
          setError("");
          await saveCachedConversations(userId, visiblePartial, archived).catch(() => undefined);
        },
      );
      if (!isCurrentRequest()) return;
      const visibleRows = sortConversations(
        rows.map(row => pendingReads.current.has(row.id) ? { ...row, unread: 0 } : row),
      );
      itemsRef.current = visibleRows;
      itemsUserIdRef.current = userId;
      setItems(visibleRows);
      setItemsUserId(userId);
      setError("");
      void saveCachedConversations(userId, visibleRows, archived);
      if (!archived) preloadConversations(userId, visibleRows);
      rows.filter(row => row.unread > 0).forEach(row => {
        void messengerApi.markConversationDelivered(row.id).catch(() => undefined);
      });
    } catch (e: any) {
      if (isCurrentRequest()) setError(messengerErrorMessage(e, "Impossible de charger les conversations."));
    }
    finally {
      if (isCurrentRequest()) setLoading(false);
    }
  }, [archived, currentUserId, preloadConversations, syncRead]);

  const markConversationReadLocal = useCallback((conversationId: string) => {
    const userId = currentUserId;
    if (!userId) return;
    pendingReads.current.add(conversationId);
    const readAt = new Date().toISOString();
    setItems(previous => {
      if (!previous.some(row => row.id === conversationId)) return previous;
      const next = sortConversations(previous.map(row => row.id === conversationId
        ? { ...row, unread: 0, read_at: readAt }
        : row));
      void saveCachedConversations(userId, next, archivedRef.current);
      return next;
    });
    void addPendingRead(userId, conversationId).then(() => syncRead(userId, conversationId));
  }, [currentUserId, syncRead]);

  useEffect(() => {
    let active = true;
    const userId = currentUserId;
    if (pendingReadOwner.current !== userId) {
      pendingReads.current.clear();
      preloadedSignatures.current.clear();
      preloadingIds.current.clear();
      pendingReadOwner.current = userId;
    }
    setError("");
    const memoryCached = userId ? getMemoryCachedConversations(userId, archived) : null;
    if (memoryCached && userId) {
      itemsRef.current = memoryCached;
      itemsUserIdRef.current = userId;
      setItemsUserId(userId);
      setItems(memoryCached);
      setLoading(false);
    } else {
      setLoading(true);
      itemsRef.current = [];
      itemsUserIdRef.current = undefined;
      setItemsUserId(undefined);
      setItems([]);
    }
    if (!userId) {
      setItems([]);
      setItemsUserId(undefined);
      setLoading(false);
      return () => { active = false; };
    }
    void (async () => {
      try {
        const [cached, savedReads] = await Promise.all([
          getCachedConversations(userId, archived),
          getPendingReads(userId),
        ]);
        if (!active || currentUserIdRef.current !== userId) return;
        savedReads.forEach(id => pendingReads.current.add(id));
        setItemsUserId(userId);
        itemsUserIdRef.current = userId;
        if (cached) {
          const visibleCached = sortConversations(cached.map(row => pendingReads.current.has(row.id) ? { ...row, unread: 0 } : row));
          itemsRef.current = visibleCached;
          setItems(visibleCached);
          setLoading(false);
        }
      } catch {
        // A corrupt/unavailable cache must not prevent the network refresh.
      }
      if (active) await refresh();
    })();
    return () => { active = false; };
  }, [currentUserId, archived, refresh]);

  useEffect(() => {
    if (!currentUserId || typeof WebSocket === "undefined") return;
    let stopped = false, socket: WebSocket | null = null, timer: ReturnType<typeof setTimeout>, attempt = 0;
    const realtimeRefresh = createRealtimeRefreshScheduler(
      () => { if (!stopped) void refresh(); },
      () => { if (!stopped) setVersion(v => v + 1); },
    );
    const connect = async () => {
      try {
        const { ticket } = await api.post<{ ticket: string }>("/messenger/socket-ticket");
        if (stopped) return;
        const base = getApiBaseUrl() || (typeof window !== "undefined" ? window.location.origin : "");
        if (!base) throw new Error("Adresse du serveur Chat non configurée.");
        const wsBase = base.replace(/^http/, "ws").replace(/\/$/, "");
        socket = new WebSocket(`${wsBase}/api/messenger/ws?ticket=${encodeURIComponent(ticket)}`);
        socket.onopen = () => { if (stopped) return; attempt = 0; setVersion(v => v + 1); refresh(); };
        socket.onmessage = (event) => {
          if (stopped) return;
          try {
            const data = JSON.parse(event.data);
            if (data.type === "read" && data.conversation_id && data.user_id && data.read_at) {
              setReadReceipts(previous => ({
                ...previous, [data.conversation_id]: {
                  ...previous[data.conversation_id], [data.user_id]: data.read_at,
                },
              }));
            }
            if (data.type === "ping") socket?.send(JSON.stringify({ type: "ping" }));
            if (data.type === "typing" && data.conversation_id) {
              const userId = data.user_id || data.sender_id || data.person?.id;
              if (!userId || userId !== currentUserId) {
                const conversationId = String(data.conversation_id);
                setTypingByConversation(prev => ({
                  ...prev,
                  [conversationId]: { userId, username: data.username || data.sender_name || data.person?.username },
                }));
                clearTimeout(typingTimers.current[conversationId]);
                typingTimers.current[conversationId] = setTimeout(() => {
                  setTypingByConversation(prev => {
                    const next = { ...prev };
                    delete next[conversationId];
                    return next;
                  });
                  delete typingTimers.current[conversationId];
                }, 3000);
              }
              return;
            }
            const updatesThread = ["message", "updated", "delivered", "message_played", "profile"].includes(data.type);
            const updatesInbox = ["message", "updated", "read", "delivered", "message_played", "presence", "profile"].includes(data.type);
            if (updatesInbox) realtimeRefresh.schedule(updatesThread);
            if (data.type === "feed" || data.type === "status" || data.type === "profile") {
              setFeedVersion(v => v + 1);
            }
          } catch { /* ignore malformed event */ }
        };
        socket.onclose = event => {
          if (stopped) return;
          if (event.code === 4401 || event.code === 4403) {
            reportChatUnauthorized();
          }
          if (event.code === 4403) {
            stopped = true;
            setError("L’accès au Chat a été retiré. Reconnectez-vous pour vérifier votre compte.");
            return;
          }
          if (!stopped) timer = setTimeout(connect, Math.min(30_000, 900 * 2 ** attempt++));
        };
        socket.onerror = () => socket?.close();
      } catch {
        if (!stopped) timer = setTimeout(connect, Math.min(30_000, 1200 * 2 ** attempt++));
      }
    };
    connect();
    const sub = AppState.addEventListener("change", (state) => { if (state === "active") { setVersion(v => v + 1); refresh(); } });
    const focus = () => { setVersion(v => v + 1); refresh(); };
    if (Platform.OS === "web" && typeof window !== "undefined") window.addEventListener("focus", focus);
    return () => {
      stopped = true; clearTimeout(timer); realtimeRefresh.cancel(); socket?.close(); sub.remove();
      if (Platform.OS === "web" && typeof window !== "undefined") window.removeEventListener("focus", focus);
      Object.values(typingTimers.current).forEach(clearTimeout);
      typingTimers.current = {};
    };
  }, [refresh, currentUserId]);
  return {
    items: itemsUserId === currentUserId ? items : [],
    setItems, loading: itemsUserId === currentUserId ? loading : true,
    error, refresh, archived, setArchived, version, feedVersion, typingByConversation, readReceipts,
    markConversationReadLocal,
  };
}
