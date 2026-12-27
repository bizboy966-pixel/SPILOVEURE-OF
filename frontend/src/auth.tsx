import React, { createContext, useContext, useEffect, useState, useCallback, ReactNode } from "react";
import { storage } from "@/src/utils/storage";
import { api, getAuthToken, setAdminStepUpToken, setAuthToken, setUnauthorizedHandler } from "@/src/api";
import { clearMainSnapshot, loadMainSnapshot, saveMainSnapshot } from "@/src/sessionSnapshot";
import { getSharedToken, isSharedSignedOut, markSharedSignedOut, setSharedToken } from "@/src/sharedSession";
import { clearOfflineCatalogOwner, rememberOfflineCatalogOwner } from "@/src/media/publicCatalogCache";

export type User = {
  id: string;
  username: string;
  email: string;
  avatar_url?: string | null;
  profile_photo?: string | null;
  phone: string;
  country: string;
  role: "user" | "admin";
  status: "pending" | "active" | "blocked" | "banned";
  max_level: number;
  sponsor_id: string | null;
  sponsor_username: string | null;
  balance_profit: number;
  balance_upgrade: number;
  commission_direct: number;
  commission_spillover: number;
  total_earned: number;
  total_withdrawn: number;
  withdrawals_disabled?: boolean;
  preferred_language?: "fr" | "en";
  created_at: string;
  auth_flow_version?: number;
  email_verified?: boolean;
  main_password_created?: boolean;
  session_scope?: "main" | "onboarding" | string;
};

type Ctx = {
  user: User | null;
  loading: boolean;
  authSuccessId: number;
  signIn: (identifier: string, password: string) => Promise<void | "redirecting">;
  signUp: (payload: any) => Promise<void>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
  adoptSession: (accessToken: string, user: User) => Promise<void>;
};

const AuthContext = createContext<Ctx | null>(null);

// An expired token signs out every address, but never overrides a newer
// sign-in made on another one.
async function dropRejectedSharedToken() {
  const stored = await storage.secureGet("auth_token", "");
  if (stored && stored === getSharedToken()) markSharedSignedOut();
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [authSuccessId, setAuthSuccessId] = useState(0);

  const refresh = useCallback(async () => {
    // The app can already be open while this runs: an answer that arrives after
    // signing out, or after another account signed in, is ignored.
    const checkedToken = getAuthToken();
    const superseded = () => !!checkedToken && getAuthToken() !== checkedToken;
    try {
      // Cache-bust `/auth/me` with a timestamp so no proxy/CDN/browser
      // layer serves us stale user data (max_level/status). This is
      // critical right after an activation — the layout guard reads
      // this value and redirects to /pay when it looks pending.
      const me = await api.get<User>(`/auth/me?_t=${Date.now()}`);
      if (superseded()) return;
      setUser(me);
      rememberOfflineCatalogOwner(me.id);
    } catch (e: any) {
      if (getAuthToken() && superseded()) return;
      // v27aa (2026-03-04) — CRITICAL fix : previous version wiped the
      // user + token on ANY error, which meant a single aborted fetch
      // (rapid page navigation cancels in-flight requests on web) or a
      // transient 502 was enough to log the user out mid-session. Now
      // we ONLY wipe on a genuine 401 JWT failure — the api.ts 401
      // handler already routes those to signOut anyway, so this catch
      // becomes a soft no-op for real auth expiry and a NO-OP for every
      // other transient error.
      const status = e?.status;
      const isAbort =
        e?.name === "AbortError" ||
        e?.message === "The user aborted a request." ||
        e?.message === "Failed to fetch";
      if (status === 401 || (status === 403 && e?.detail === "Compte banni.")) {
        await clearMainSnapshot();
        await dropRejectedSharedToken();
        setUser(null);
        setAuthToken(null);
        await storage.secureRemove("auth_token");
        await clearOfflineCatalogOwner();
      } else if (isAbort) {
        // silent — component unmount / navigation cancelled our request
      } else {
        // keep the existing user in state ; log for observability
        // eslint-disable-next-line no-console
        console.warn("[auth.refresh] transient error, keeping session:", e?.detail || e?.message || e);
      }
    }
  }, []);

  useEffect(() => {
    (async () => {
      let tok = (await storage.secureGet("auth_token", "")) as string;
      const shared = getSharedToken();
      if (isSharedSignedOut()) {
        tok = "";
        await storage.secureRemove("auth_token");
      } else if (shared) {
        tok = shared;
        await storage.secureSet("auth_token", shared);
      } else if (tok) {
        setSharedToken(tok as string); // sign-in made before sharing existed
      }
      if (tok) {
        setAuthToken(tok as string); // hydrate sync cache BEFORE first /auth/me
        const known = await loadMainSnapshot(tok as string);
        if (known) {
          // Open at once with the account already known; verify behind it.
          setUser(known);
          setLoading(false);
          void refresh();
          return;
        }
        await refresh();
      }
      setLoading(false);
    })();
  }, [refresh]);

  useEffect(() => {
    if (user) void saveMainSnapshot(getAuthToken(), user);
  }, [user]);

  // ── Global sign-out on JWT expiry ────────────────────────────────
  // Once mounted, register a hook so any API 401 that matches a JWT
  // failure (Session expirée / Token invalide / Token manquant / ...)
  // clears the local session and forces a fresh login. Prior to this,
  // pages with expired tokens produced an endless stream of
  // "Session expirée" alerts on every action (Challenge Performance
  // being the most visible offender).
  useEffect(() => {
    setUnauthorizedHandler((message) => {
      setUser(null);
      setAuthToken(null);
      void clearMainSnapshot();
      // fire-and-forget — no need to block on storage flush
      dropRejectedSharedToken().then(() => storage.secureRemove("auth_token")).catch(() => {});
      clearOfflineCatalogOwner().catch(() => {});
      if (typeof window !== "undefined") {
        const pathname = window.location.pathname;
        const isRecoveryRoute = /\/(account-access|verify-email|messenger)(\/|$)/.test(pathname);
        const isPayRoute = /\/pay(?:\/|$)/.test(pathname);
        if (isRecoveryRoute || isPayRoute) return;
        // Alert once, then let the auth guard redirect the user.
        // Use a small delay so React finishes the current render.
        setTimeout(() => {
          try { window.alert(`⚠️ ${message} Veuillez vous reconnecter.`); } catch {}
          try { window.location.assign("/(auth)/login"); } catch {}
        }, 50);
      }
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const signIn = async (identifier: string, password: string) => {
    setAdminStepUpToken(null);
    const r = await api.post<{ access_token: string; user: User; admin_redirect?: string }>(
      "/auth/login",
      { identifier, password },
      { auth: false }
    );
    // An administrator signing in on the main site gets no session here: the
    // console takes over with a single-use cookie set by the server.
    if (r.admin_redirect && typeof window !== "undefined") {
      window.location.assign(r.admin_redirect);
      return "redirecting" as const;
    }
    setAuthToken(r.access_token); // sync update BEFORE any subsequent request
    await storage.secureSet("auth_token", r.access_token);
    setSharedToken(r.access_token);
    setUser(r.user);
    setAuthSuccessId((current) => current + 1);
    rememberOfflineCatalogOwner(r.user.id);
  };

  const signUp = async (payload: any) => {
    setAdminStepUpToken(null);
    const r = await api.post<{ access_token: string; user: User }>(
      "/auth/register",
      payload,
      { auth: false }
    );
    setAuthToken(r.access_token);
    await storage.secureSet("auth_token", r.access_token);
    setSharedToken(r.access_token);
    setUser(r.user);
    setAuthSuccessId((current) => current + 1);
    rememberOfflineCatalogOwner(r.user.id);
  };

  const signOut = async () => {
    setAdminStepUpToken(null);
    setAuthToken(null);
    markSharedSignedOut();
    await clearMainSnapshot();
    await storage.secureRemove("auth_token");
    await clearOfflineCatalogOwner();
    setUser(null);
  };

  const adoptSession = useCallback(async (accessToken: string, nextUser: User) => {
    setAdminStepUpToken(null);
    setAuthToken(accessToken);
    await storage.secureSet("auth_token", accessToken);
    setSharedToken(accessToken);
    setUser(nextUser);
    setAuthSuccessId((current) => current + 1);
    rememberOfflineCatalogOwner(nextUser.id);
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, authSuccessId, signIn, signUp, signOut, refresh, adoptSession }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const c = useContext(AuthContext);
  if (!c) throw new Error("useAuth must be inside AuthProvider");
  return c;
}
