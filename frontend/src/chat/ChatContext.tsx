import React, { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api, setChatUnauthorizedHandler } from "@/src/api";
import { markChatLoggedOut, wasChatExplicitlyLoggedOut } from "./chatLaunchState";
import { clearChatSnapshot, loadChatSnapshot, saveChatSnapshot } from "@/src/sessionSnapshot";
import { activateChatOfflineCache, clearChatOfflineCache, clearLastChatOfflineCache } from "@/src/messenger/offlineCache";
import { setActiveDataStorageUserId } from "@/src/messenger/dataStorage";

export type ChatUser = {
  id: string;
  username: string;
  account_username?: string;
  chat_username?: string;
  email?: string;
  phone?: string;
  country?: string;
  full_name?: string;
  profile_name?: string;
  profile_first_name?: string;
  bio?: string;
  profile_photo?: string;
};
type ChatContextType = {
  user: ChatUser | null;
  loading: boolean;
  sessionExpired: boolean;
  refresh: () => Promise<ChatUser | null>;
  activateAccount: (sessionId: string) => Promise<ChatUser | null>;
  removeAccount: (sessionId: string, userId: string) => Promise<ChatUser | null>;
  logout: () => Promise<void>;
};
const ChatContext = createContext<ChatContextType | null>(null);

export function ChatProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<ChatUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const userRef = useRef<ChatUser | null>(null);
  const refreshSequence = useRef(0);
  userRef.current = user;
  const refresh = useCallback(async () => {
    const sequence = ++refreshSequence.current;
    try {
      const state = await api.get<{ user: ChatUser }>("/identity/chat/session", { auth: false, credentials: "include" });
      if (sequence !== refreshSequence.current) return userRef.current;
      const chatUser = {
        ...state.user,
        account_username: state.user.username,
        username: state.user.chat_username || state.user.username,
      };
      await activateChatOfflineCache(chatUser.id);
      setActiveDataStorageUserId(chatUser.id);
      setUser(chatUser);
      setSessionExpired(false);
      void saveChatSnapshot(chatUser);
      return chatUser;
    } catch (error: any) {
      if (sequence !== refreshSequence.current) return userRef.current;
      if (error?.status === 401) {
        const previousUserId = userRef.current?.id;
        setActiveDataStorageUserId("");
        if (previousUserId) await clearChatOfflineCache(previousUserId);
        else await clearLastChatOfflineCache();
        await clearChatSnapshot();
        setUser(null);
        setSessionExpired(true);
        return null;
      }
      // A network/server failure is not proof that the cookie was revoked.
      return userRef.current;
    }
  }, []);
  const mutateAccount = useCallback(async (operation: () => Promise<unknown>) => {
    refreshSequence.current += 1;
    setActiveDataStorageUserId("");
    setUser(null);
    setLoading(true);
    setSessionExpired(false);
    try {
      await clearChatSnapshot();
      await operation();
      return await refresh();
    } catch (error) {
      await refresh();
      throw error;
    } finally {
      setLoading(false);
    }
  }, [refresh]);
  const activateAccount = useCallback(
    (sessionId: string) => mutateAccount(() => api.post(
      `/identity/chat/accounts/${encodeURIComponent(sessionId)}/activate`,
      undefined,
      { auth: false, credentials: "include" },
    )),
    [mutateAccount],
  );
  const removeAccount = useCallback(
    (sessionId: string, userId: string) => mutateAccount(async () => {
      await api.delete(
        `/identity/chat/accounts/${encodeURIComponent(sessionId)}`,
        { auth: false, credentials: "include" },
      );
      await clearChatOfflineCache(userId);
    }),
    [mutateAccount],
  );
  useEffect(() => {
    let active = true;
    const sequence = refreshSequence.current;
    void (async () => {
      // Open with the Chat account already known on this device, then verify.
      const known = await loadChatSnapshot();
      if (known && !(await wasChatExplicitlyLoggedOut())) {
        await activateChatOfflineCache(known.id);
        if (active && sequence === refreshSequence.current && !userRef.current) {
          setActiveDataStorageUserId(known.id);
          userRef.current = known;
          setUser(known);
          setLoading(false);
        }
      }
      await refresh();
      if (active) setLoading(false);
    })();
    return () => { active = false; };
  }, [refresh]);
  useEffect(() => {
    setChatUnauthorizedHandler(() => { void refresh(); });
    return () => setChatUnauthorizedHandler(null);
  }, [refresh]);
  const logout = useCallback(async () => {
    refreshSequence.current += 1;
    setActiveDataStorageUserId("");
    try {
      await clearChatSnapshot();
      await api.post("/identity/chat/logout", undefined, { auth: false, credentials: "include" });
    }
    finally {
      if (userRef.current?.id) await clearChatOfflineCache(userRef.current.id);
      else await clearLastChatOfflineCache();
      await markChatLoggedOut();
      setUser(null);
      setSessionExpired(false);
    }
  }, []);
  return <ChatContext.Provider value={{ user, loading, sessionExpired, refresh, activateAccount, removeAccount, logout }}>{children}</ChatContext.Provider>;
}
export function useChat() {
  const context = useContext(ChatContext);
  if (!context) throw new Error("useChat must be inside ChatProvider");
  return context;
}
