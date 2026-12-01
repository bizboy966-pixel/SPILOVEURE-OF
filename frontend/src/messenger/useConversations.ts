import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { api, reportChatUnauthorized } from "@/src/api";
import { messengerApi } from "./api";
import type { Conversation, ReadReceipts } from "./types";
import {
  addPendingRead, getCachedConversations, getPendingReads, removePendingRead, saveCachedConversations,
} from "./offlineCache";

type TypingPresence = { userId?: string; username?: string };
export function useConversations(currentUserId?: string) {
  const [items, setItems] = useState<Conversation[]>([]);
  const [itemsUserId, setItemsUserId] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [archived, setArchived] = useState(false);
  const [version, setVersion] = useState(0);
  const [feedVersion, setFeedVersion] = useState(0);
  const [readReceipts, setReadReceipts] = useState<Record<string, ReadReceipts>>({});
  const [typingByConversation, setTypingByConversation] = useState<Record<string, TypingPresence>>({});
  const typingTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const currentUserIdRef = useRef(currentUserId);
  const archivedRef = useRef(archived);
  const pendingReads = useRef(new Set<string>());
  const pendingReadOwner = useRef(currentUserId);
  currentUserIdRef.current = currentUserId;
  archivedRef.current = archived;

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
    if (!userId) {
      setItems([]);
      setItemsUserId(undefined);
      setError("");
      setLoading(false);
      return;
    }
    try {
      const savedReads = await getPendingReads(userId);
      savedReads.forEach(id => pendingReads.current.add(id));
      await Promise.all([...pendingReads.current].map(id => syncRead(userId, id)));
      const rows = await messengerApi.conversations(archived);
      if (currentUserIdRef.current !== userId || archivedRef.current !== archived) return;
      const visibleRows = rows.map(row => pendingReads.current.has(row.id) ? { ...row, unread: 0 } : row);
      setItems(visibleRows);
      setItemsUserId(userId);
      setError("");
      void saveCachedConversations(userId, visibleRows, archived);
      rows.filter(row => row.unread > 0).forEach(row => {
        void messengerApi.markConversationDelivered(row.id).catch(() => undefined);
      });
    } catch (e: any) {
      if (currentUserIdRef.current === userId) setError(e?.detail || "Impossible de charger les conversations.");
    }
    finally {
      if (currentUserIdRef.current === userId && archivedRef.current === archived) setLoading(false);
    }
  }, [archived, currentUserId, syncRead]);

  const markConversationReadLocal = useCallback((conversationId: string) => {
    const userId = currentUserId;
    if (!userId) return;
    pendingReads.current.add(conversationId);
    const readAt = new Date().toISOString();
    setItems(previous => {
      if (!previous.some(row => row.id === conversationId)) return previous;
      const next = previous.map(row => row.id === conversationId
        ? { ...row, unread: 0, read_at: readAt }
        : row);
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
      pendingReadOwner.current = userId;
    }
    setError("");
    setLoading(true);
    setItemsUserId(undefined);
    setItems([]);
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
        if (cached) {
          setItems(cached.map(row => pendingReads.current.has(row.id) ? { ...row, unread: 0 } : row));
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
    const connect = async () => {
      try {
        const { ticket } = await api.post<{ ticket: string }>("/messenger/socket-ticket");
        if (stopped) return;
        const base = process.env.EXPO_PUBLIC_BACKEND_URL || (typeof window !== "undefined" ? window.location.origin : "");
        if (!base) throw new Error("Adresse du serveur Chat non configurée.");
        const wsBase = base.replace(/^http/, "ws").replace(/\/$/, "");
        socket = new WebSocket(`${wsBase}/api/messenger/ws?ticket=${encodeURIComponent(ticket)}`);
        socket.onopen = () => { attempt = 0; setVersion(v => v + 1); refresh(); };
        socket.onmessage = (event) => {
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
            if (["message", "updated", "delivered"].includes(data.type)) setVersion(v => v + 1);
            if (["message", "updated", "read", "delivered", "presence", "profile"].includes(data.type)) refresh();
            if (data.type === "feed" || data.type === "status" || data.type === "profile") {
              setFeedVersion(v => v + 1);
            }
            if (data.type === "profile") setVersion(v => v + 1);
          } catch { /* ignore malformed event */ }
        };
        socket.onclose = event => {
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
      stopped = true; clearTimeout(timer); socket?.close(); sub.remove();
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
