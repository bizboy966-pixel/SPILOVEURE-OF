import { storage } from "@/src/utils/storage";
import { assertIsolatedTestRequest } from "@/src/testBuildSafety";
import { Platform } from "react-native";
import { isAdminConsoleHost } from "@/src/adminConsoleHost";
import { getUserSubdomainDestination } from "@/src/siteSubdomainRouting";
import { sendMultipartUpload } from "./multipartUpload";

const CONFIGURED_BASE = process.env.EXPO_PUBLIC_BACKEND_URL || "";

export function getApiBaseUrl(): string {
  if (Platform.OS === "web" && typeof window !== "undefined") {
    const hostname = window.location.hostname;
    if (isAdminConsoleHost(hostname) || getUserSubdomainDestination(hostname)) {
      return window.location.origin;
    }
  }
  return CONFIGURED_BASE;
}

// In-memory token cache — set synchronously by signIn/signUp/AuthProvider on boot.
// Eliminates the race condition where AsyncStorage (IndexedDB on web) hasn't
// flushed the new token by the time the next request reads it.
let _authToken: string | null = null;
let _adminStepUpToken: string | null = null;
let _adminStepUpExpiresAt = 0;
type AdminStepUpRequiredHandler = () => void;
let _onAdminStepUpRequired: AdminStepUpRequiredHandler | null = null;
type AdminOperationTotpPrompt = (message: string) => Promise<string | null>;
let _adminOperationTotpPrompt: AdminOperationTotpPrompt | null = null;

export function setAdminStepUpToken(token: string | null, expiresInSeconds = 0) {
  _adminStepUpToken = token;
  _adminStepUpExpiresAt = token ? Date.now() + Math.max(0, expiresInSeconds) * 1000 : 0;
}

export function getAdminStepUpToken(): string | null {
  if (_adminStepUpToken && Date.now() >= _adminStepUpExpiresAt) {
    setAdminStepUpToken(null);
  }
  return _adminStepUpToken;
}

export function setAdminStepUpRequiredHandler(handler: AdminStepUpRequiredHandler | null) {
  _onAdminStepUpRequired = handler;
}

export function setAdminOperationTotpPrompt(handler: AdminOperationTotpPrompt | null) {
  _adminOperationTotpPrompt = handler;
}

async function promptForAdminOperationTotp(message: string): Promise<string | null> {
  if (!_adminOperationTotpPrompt) return null;
  return _adminOperationTotpPrompt(message);
}

export function requestAdminOperationTotp(message: string): Promise<string | null> {
  return promptForAdminOperationTotp(message);
}

function isAdminRequest(path: string): boolean {
  return path === "/admin" || path.startsWith("/admin/");
}

let clientDeviceNamePromise: Promise<string | null> | null = null;

function normalizeClientDeviceName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80);
  return name || null;
}

function getClientDeviceName(): Promise<string | null> {
  if (!clientDeviceNamePromise) {
    clientDeviceNamePromise = (async () => {
      if (Platform.OS === "android") {
        return normalizeClientDeviceName(Platform.constants.Model);
      }
      if (Platform.OS === "web" && typeof navigator !== "undefined") {
        const userAgentData = (navigator as any).userAgentData;
        if (typeof userAgentData?.getHighEntropyValues === "function") {
          try {
            const details = await userAgentData.getHighEntropyValues(["model"]);
            return normalizeClientDeviceName(details?.model);
          } catch {
            return normalizeClientDeviceName(userAgentData.model);
          }
        }
        return normalizeClientDeviceName(userAgentData?.model);
      }
      return null;
    })();
  }
  return clientDeviceNamePromise;
}

// Last GET responses, kept in memory only (never written to the device) so a
// screen visited again can paint at once while it reloads.
const _snapshots = new Map<string, unknown>();

export function peek<T = any>(path: string): T | null {
  return (_snapshots.get(path) as T | undefined) ?? null;
}

// After an action, reload what screens have already shown so that the next one
// opens with up-to-date figures instead of waiting.
const _publicSnapshots = new Set<string>();
let _revalidateTimer: ReturnType<typeof setTimeout> | undefined;

// Listed screen data only: some other GET routes query payment providers.
const REVALIDATE_PATHS = [
  "/dashboard", "/wallet", "/withdrawals/mine?refresh_provider=false", "/transactions",
  "/team/levels", "/me/notifications?limit=100",
];

function revalidateSnapshots() {
  clearTimeout(_revalidateTimer);
  _revalidateTimer = setTimeout(() => {
    for (const path of REVALIDATE_PATHS) {
      if (!_snapshots.has(path)) continue;
      request(path, { method: "GET", auth: !_publicSnapshots.has(path) }).catch(() => {});
    }
  }, 50);
}

export function setAuthToken(token: string | null) {
  if (token !== _authToken) _snapshots.clear();
  _authToken = token;
  if (!token) setAdminStepUpToken(null);
}

export function getAuthToken(): string | null {
  return _authToken;
}

export type ApiError = { detail?: string; status?: number };

// ─── Global 401 handler ─────────────────────────────────────────
// AuthProvider registers a callback here on mount so that any request
// hitting an expired / invalid JWT triggers a global sign-out + redirect
// to the login screen. Prior to this, individual screens would show a
// stale "Session expirée" alert on every action while the user stayed
// on the page with a broken token.
type UnauthorizedHandler = (message: string) => void;
let _onUnauthorized: UnauthorizedHandler | null = null;
export function setUnauthorizedHandler(cb: UnauthorizedHandler | null) {
  _onUnauthorized = cb;
}
type ChatUnauthorizedHandler = () => void;
let _onChatUnauthorized: ChatUnauthorizedHandler | null = null;
export function setChatUnauthorizedHandler(cb: ChatUnauthorizedHandler | null) {
  _onChatUnauthorized = cb;
}
export function reportChatUnauthorized() {
  try { _onChatUnauthorized?.(); } catch { /* ignore callback failures */ }
}

// ─── Global 403 ACTIVATION_REQUIRED handler (v23) ───────────────
// Any protected-action endpoint on the backend returns 403 with detail
// "ACTIVATION_REQUIRED" for pending users. ActivationProvider registers
// a callback here so we open the activation modal automatically instead
// of surfacing a generic error to the user.
type ActivationRequiredHandler = () => void;
let _onActivationRequired: ActivationRequiredHandler | null = null;
export function setActivationRequiredHandler(cb: ActivationRequiredHandler | null) {
  _onActivationRequired = cb;
}

// Detail strings the backend uses for JWT-related failures (auth.py).
const AUTH_ERROR_STRINGS = new Set([
  "Session expirée.",
  "Token manquant.",
  "Token invalide.",
  "Token expiré.",
  "Type de token invalide.",
  "Utilisateur introuvable.",
]);

const OFFLINE_PUBLIC_ENDPOINTS: Record<string, string> = {
  "/config": "spiloveure.offline.api.config.v1",
  "/features": "spiloveure.offline.api.features.v1",
};
const MAX_PUBLIC_RESPONSE_CHARS = 250_000;
const PUBLIC_RESPONSE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

async function readOfflinePublicResponse(key: string): Promise<unknown | null> {
  try {
    const raw = await storage.getItem(key, "");
    if (typeof raw !== "string" || raw.length > MAX_PUBLIC_RESPONSE_CHARS) return null;
    const record = JSON.parse(raw);
    if (record?.version !== 1 || typeof record.savedAt !== "number" ||
        Date.now() - record.savedAt > PUBLIC_RESPONSE_TTL_MS || !("data" in record)) return null;
    return record.data;
  } catch {
    return null;
  }
}

async function request<T = any>(
  path: string,
  opts: RequestInit & {
    auth?: boolean;
    pwdConfirm?: string;
    adminOperationTotp?: string;
    adminOperationRetried?: boolean;
  } = {}
): Promise<T> {
  if (process.env.EXPO_PUBLIC_TEST_BUILD === "1") {
    assertIsolatedTestRequest(getApiBaseUrl(), path, opts.method || "GET");
  }
  const isChat = path.startsWith("/messenger/");
  const isIdentity = path.startsWith("/identity/");
  const {
    auth = !isChat, pwdConfirm, headers, adminOperationTotp,
    adminOperationRetried, ...rest
  } = opts;
  const offlinePublicKey = Platform.OS === "web" &&
    (rest.method || "GET").toUpperCase() === "GET" &&
    !auth &&
    rest.credentials !== "include"
      ? OFFLINE_PUBLIC_ENDPOINTS[path.split("?")[0]]
      : undefined;
  const h: Record<string, string> = {
    "Content-Type": "application/json",
    ...(headers as any),
  };
  if (adminOperationTotp) h["X-Admin-Operation-TOTP"] = adminOperationTotp;
  if (Platform.OS === "android" || Platform.OS === "ios") {
    h["X-SPV-App-Platform"] = Platform.OS;
  }
  const identityPath = path.split("?")[0];
  const sendsDeviceMetadata = identityPath === "/identity/email/verify" ||
    identityPath === "/identity/chat/open" ||
    identityPath === "/identity/preview/chat/open" ||
    identityPath.startsWith("/identity/chat/");
  if (sendsDeviceMetadata) {
    const deviceName = await getClientDeviceName();
    if (deviceName) h["X-SPV-Device-Name"] = deviceName;
  }
  if (auth) {
    // Prefer in-memory cache (set synchronously after login). Fall back to
    // persistent storage on cold boot before AuthProvider has loaded.
    let token = _authToken;
    if (!token) {
      const stored = await storage.secureGet("auth_token", "");
      if (stored) {
        token = stored as string;
        _authToken = token; // hydrate cache
      }
    }
    if (token) h["Authorization"] = `Bearer ${token}`;
  }
  const adminStepUpToken = isAdminRequest(path) ? getAdminStepUpToken() : null;
  if (adminStepUpToken) h["X-Admin-Step-Up"] = adminStepUpToken;
  if (pwdConfirm) h["X-Password-Confirm"] = pwdConfirm;
  const authAtStart = _authToken;
  let res: Response;
  try {
    res = await fetch(`${getApiBaseUrl()}/api${path}`, {
      ...rest,
      credentials: isChat || rest.credentials ? "include" : undefined,
      headers: h,
      // Never let the browser or an intermediate CDN serve a cached
      // response for authenticated calls; only the explicit public allowlist
      // below has an application-managed offline fallback.
      cache: "no-store",
    });
  } catch (error) {
    if (offlinePublicKey) {
      const cached = await readOfflinePublicResponse(offlinePublicKey);
      if (cached !== null) return cached as T;
    }
    throw error;
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (
    res.status === 403 &&
    data?.detail === "ADMIN_OPERATION_TOTP_REQUIRED" &&
    !adminOperationRetried
  ) {
    const code = await promptForAdminOperationTotp(
      "Cette action sensible nécessite un nouveau code de votre application Authenticator."
    );
    if (!code) throw { detail: "La vérification TOTP a été annulée.", status: 403 };
    return request<T>(path, {
      ...opts,
      adminOperationTotp: code,
      adminOperationRetried: true,
    });
  }
  if (!res.ok) {
    let message: string = "Erreur serveur";
    const d = data?.detail ?? data?.message;
    if (typeof d === "string") {
      message = d;
    } else if (Array.isArray(d)) {
      // FastAPI/Pydantic ValidationError → array of {loc, msg, type, ...}
      message = d
        .map((item: any) => {
          if (typeof item === "string") return item;
          const loc = Array.isArray(item?.loc)
            ? item.loc.filter((p: any) => p !== "body").join(".")
            : "";
          const rawMsg = item?.msg || "champ invalide";
          // Translate common Pydantic English messages to French
          const fr = translatePydanticMsg(rawMsg, item?.ctx);
          const frLoc = translateField(loc);
          return frLoc ? `${frLoc} : ${fr}` : fr;
        })
        .join(" • ");
    } else if (d && typeof d === "object") {
      message = d.msg || JSON.stringify(d);
    }
    // Global auth-expiry hook: any 401 that matches a known JWT failure
    // string should force a clean sign-out + redirect. Prevents the "user
    // stays on a page whose every action fails with 'Session expirée'"
    // dead-end that Challenge Performance was hitting.
    if (!isChat && !isIdentity && res.status === 401 && AUTH_ERROR_STRINGS.has(message)) {
      _authToken = null;
      _snapshots.clear();
      if (_onUnauthorized) {
        try { _onUnauthorized(message); } catch { /* ignore handler bugs */ }
      }
    }
    if (isChat && res.status === 401) {
      reportChatUnauthorized();
    }
    // v23 — global ACTIVATION_REQUIRED hook. Any protected-action backend
    // guard sends `403 { detail: "ACTIVATION_REQUIRED" }` for pending
    // users. Route it to the activation modal instead of a generic toast.
    if (!isChat && !isIdentity && res.status === 403 && message === "ACTIVATION_REQUIRED") {
      if (_onActivationRequired) {
        try { _onActivationRequired(); } catch { /* ignore handler bugs */ }
      }
    }
    if (res.status === 403 && (message === "ADMIN_2FA_REQUIRED" || message === "ADMIN_2FA_SETUP_REQUIRED")) {
      setAdminStepUpToken(null);
      try { _onAdminStepUpRequired?.(); } catch { /* ignore handler failures */ }
    }
    const err: ApiError = { detail: message, status: res.status };
    throw err;
  }
  const method = (rest.method || "GET").toUpperCase();
  if (method === "GET") {
    if (!isChat && !isIdentity && !isAdminRequest(path) && authAtStart === _authToken) {
      _snapshots.set(path, data);
      if (!auth) _publicSnapshots.add(path);
    }
  } else if (!isChat && path !== "/ads/mark-seen") {
    // A stored provider result would hide the action: drop it, reload the rest.
    _snapshots.delete("/withdrawals/mine");
    revalidateSnapshots();
  }
  if (offlinePublicKey) {
    const serialized = JSON.stringify({ version: 1, savedAt: Date.now(), data });
    if (serialized.length <= MAX_PUBLIC_RESPONSE_CHARS) {
      await storage.setItem(offlinePublicKey, serialized);
    }
  }
  return data as T;
}

async function uploadChunkRequest<T>(
  path: string,
  chunk: Blob,
  onProgress?: (loaded: number, total: number) => void,
): Promise<T> {
  if (process.env.EXPO_PUBLIC_TEST_BUILD === "1") {
    assertIsolatedTestRequest(getApiBaseUrl(), path, "PUT");
  }
  let token = _authToken;
  if (!token) {
    const stored = await storage.secureGet("auth_token", "");
    if (stored) {
      token = stored as string;
      _authToken = token;
    }
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/octet-stream",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (Platform.OS === "android" || Platform.OS === "ios") {
    headers["X-SPV-App-Platform"] = Platform.OS;
  }
  const adminStepUpToken = isAdminRequest(path) ? getAdminStepUpToken() : null;
  if (adminStepUpToken) headers["X-Admin-Step-Up"] = adminStepUpToken;

  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `${getApiBaseUrl()}/api${path}`);
    xhr.timeout = 180_000;
    Object.entries(headers).forEach(([name, value]) => xhr.setRequestHeader(name, value));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(event.loaded, event.total);
    };
    xhr.onerror = () => reject(new Error("Connexion interrompue pendant le transfert."));
    xhr.ontimeout = () => reject(new Error("Le transfert a expiré. Réessayez pour le reprendre."));
    xhr.onabort = () => reject(new Error("Transfert interrompu."));
    xhr.onload = () => {
      let data: any = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = xhr.responseText;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        const message = typeof data?.detail === "string"
          ? data.detail
          : typeof data?.message === "string" ? data.message : "Erreur serveur";
        if (xhr.status === 401 && AUTH_ERROR_STRINGS.has(message)) {
          _authToken = null;
          try { _onUnauthorized?.(message); } catch { /* ignore handler bugs */ }
        }
        if (xhr.status === 403 && message === "ACTIVATION_REQUIRED") {
          try { _onActivationRequired?.(); } catch { /* ignore handler bugs */ }
        }
        if (xhr.status === 403 && (message === "ADMIN_2FA_REQUIRED" || message === "ADMIN_2FA_SETUP_REQUIRED")) {
          setAdminStepUpToken(null);
          try { _onAdminStepUpRequired?.(); } catch { /* ignore handler failures */ }
        }
        reject({ detail: message, status: xhr.status });
        return;
      }
      resolve(data as T);
    };
    xhr.send(chunk);
  });
}

export const api = {
  get: <T = any>(p: string, opts: any = {}) => request<T>(p, { method: "GET", ...opts }),
  post: <T = any>(p: string, body?: any, opts: any = {}) =>
    request<T>(p, { method: "POST", body: body ? JSON.stringify(body) : undefined, ...opts }),
  put: <T = any>(p: string, body?: any, opts: any = {}) =>
    request<T>(p, { method: "PUT", body: body ? JSON.stringify(body) : undefined, ...opts }),
  patch: <T = any>(p: string, body?: any, opts: any = {}) =>
    request<T>(p, { method: "PATCH", body: body ? JSON.stringify(body) : undefined, ...opts }),
  delete: <T = any>(p: string, opts: any = {}) => request<T>(p, { method: "DELETE", ...opts }),
  /** Upload a single file via multipart/form-data. */
  upload: async <T = any>(
    p: string,
    file: File | Blob,
    fieldName: string = "file",
    fields: Record<string, string | number> = {},
    onProgress?: (loaded: number, total: number) => void,
  ): Promise<T> => {
    if (process.env.EXPO_PUBLIC_TEST_BUILD === "1") {
      assertIsolatedTestRequest(getApiBaseUrl(), p, "POST");
    }
    const fd = new FormData();
    // @ts-ignore — File on web also has .name
    fd.append(fieldName, file, (file as any).name || "upload");
    for (const [key, value] of Object.entries(fields)) fd.append(key, String(value));
    const isChat = p.startsWith("/messenger/");
    let token = isChat ? null : _authToken;
    if (!isChat && !token) {
      const stored = await storage.secureGet("auth_token", "");
      if (stored) { token = stored as string; _authToken = token; }
    }
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const adminStepUpToken = isAdminRequest(p) ? getAdminStepUpToken() : null;
    if (adminStepUpToken) headers["X-Admin-Step-Up"] = adminStepUpToken;
    if (onProgress) {
      try {
        return await sendMultipartUpload<T>(`${getApiBaseUrl()}/api${p}`, fd, headers, isChat, onProgress);
      } catch (error: any) {
        const message = error?.detail || error?.message;
        if (isChat && error?.status === 401) reportChatUnauthorized();
        if (error?.status === 403 && (message === "ADMIN_2FA_REQUIRED" || message === "ADMIN_2FA_SETUP_REQUIRED")) {
          setAdminStepUpToken(null);
          try { _onAdminStepUpRequired?.(); } catch { /* ignore handler failures */ }
        }
        throw error;
      }
    }
    const res = await fetch(`${getApiBaseUrl()}/api${p}`, { method: "POST", headers, body: fd as any, ...(isChat ? { credentials: "include" as RequestCredentials } : {}) });
    const text = await res.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) {
      if (isChat && res.status === 401) {
        reportChatUnauthorized();
      }
      const message = (data && (data.detail || data.msg)) || `Upload failed (${res.status})`;
      if (res.status === 403 && (message === "ADMIN_2FA_REQUIRED" || message === "ADMIN_2FA_SETUP_REQUIRED")) {
        setAdminStepUpToken(null);
        try { _onAdminStepUpRequired?.(); } catch { /* ignore handler failures */ }
      }
      const err: ApiError = { detail: message, status: res.status };
      throw err;
    }
    return data as T;
  },
  uploadChunk: <T = any>(
    p: string,
    chunk: Blob,
    onProgress?: (loaded: number, total: number) => void,
  ) => uploadChunkRequest<T>(p, chunk, onProgress),
};

/** Resolve a server URL: relative /api/uploads/... → absolute; absolute → unchanged. */
export function resolveMediaUrl(url: string | undefined | null): string {
  if (!url) return "";
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith("/api/")) return `${getApiBaseUrl()}${url}`;
  return url;
}

function translateField(loc: string): string {
  const map: Record<string, string> = {
    username: "Nom d'utilisateur",
    email: "E-mail",
    password: "Mot de passe",
    password_confirm: "Confirmation du mot de passe",
    phone: "Téléphone",
    country: "Pays",
    sponsor_username: "Vendeur",
    accept_terms: "Conditions",
    amount: "Montant",
    full_name: "Nom complet",
    operator: "Opérateur",
    level: "Niveau",
    note: "Note",
    title: "Titre",
    message: "Message",
    url: "URL",
    platform: "Plateforme",
    payment_method: "Mode de paiement",
  };
  return map[loc] || loc;
}

function translatePydanticMsg(msg: string, ctx?: any): string {
  if (!msg) return "champ invalide";
  const min = ctx?.min_length;
  const max = ctx?.max_length;
  if (/at least \d+ character/i.test(msg) || /string_too_short/i.test(msg)) {
    return `doit contenir au moins ${min ?? "?"} caractères`;
  }
  if (/at most \d+ character/i.test(msg) || /string_too_long/i.test(msg)) {
    return `doit contenir au plus ${max ?? "?"} caractères`;
  }
  if (/valid email/i.test(msg)) return "adresse e-mail invalide";
  if (/field required/i.test(msg) || /missing/i.test(msg)) return "champ obligatoire";
  if (/string does not match/i.test(msg) || /string_pattern_mismatch/i.test(msg)) {
    return "format invalide (lettres, chiffres et _ uniquement)";
  }
  if (/value is not a valid integer/i.test(msg) || /int_parsing/i.test(msg)) {
    return "doit être un nombre entier";
  }
  if (/greater than/i.test(msg)) return "valeur trop petite";
  if (/less than/i.test(msg)) return "valeur trop grande";
  if (/bool_parsing/i.test(msg)) return "doit être vrai ou faux";
  return msg;
}
