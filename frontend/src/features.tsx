import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api } from "./api";

/**
 * Central store for feature flags. Fetches the public snapshot from
 * `GET /api/features` at mount and refreshes every 60 s so that a change in
 * the admin panel propagates without requiring users to reload.
 *
 * Any component can read the current state via `useFeature("<key>")` or the
 * full map via `useFeatures()`.
 */
export type FeatureKey =
  | "wallet_deposit"
  | "wallet_send"
  | "landing_page"
  | "crypto_auto"
  | "auto_withdrawal"
  | "ads"
  | "ads_create_video"
  | "ads_create_poster"
  | "special_tasks"
  | "marketplace"
  | "marketplace_publish"
  | "service_request"
  | "paid_tasks";

type FeaturesMap = Record<FeatureKey, boolean>;

const DEFAULT: FeaturesMap = {
  wallet_deposit: true,
  wallet_send: true,
  landing_page: false,
  crypto_auto: false,
  auto_withdrawal: false,
  ads: false,
  ads_create_video: false,
  ads_create_poster: false,
  special_tasks: false,
  marketplace: false,
  marketplace_publish: false,
  service_request: false,
  paid_tasks: false,
};

type Ctx = {
  features: FeaturesMap;
  loading: boolean;
  refresh: () => Promise<void>;
};

const FeaturesContext = createContext<Ctx>({
  features: DEFAULT,
  loading: true,
  refresh: async () => {},
});

export function FeaturesProvider({ children }: { children: React.ReactNode }) {
  const [features, setFeatures] = useState<FeaturesMap>(DEFAULT);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const r = await api.get<{ features: FeaturesMap }>("/features", { auth: false });
      // Merge over defaults to avoid undefined feature checks while loading.
      // Deposit/send defaults match the backend seed; server-side guards remain
      // authoritative for every wallet operation.
      const next = { ...DEFAULT, ...(r?.features || {}) };
      setFeatures(next);
    } catch {
      // On error keep last-known state — do not "open the gates".
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      if (mounted) await refresh();
    })();
    const id = setInterval(refresh, 60_000);
    const onOnline = () => { refresh(); };
    if (typeof window !== "undefined") window.addEventListener("online", onOnline);
    return () => {
      mounted = false;
      clearInterval(id);
      if (typeof window !== "undefined") window.removeEventListener("online", onOnline);
    };
  }, [refresh]);

  const value = useMemo(() => ({ features, loading, refresh }), [features, loading, refresh]);
  return <FeaturesContext.Provider value={value}>{children}</FeaturesContext.Provider>;
}

export function useFeatures(): Ctx {
  return useContext(FeaturesContext);
}

export function useFeature(key: FeatureKey): boolean {
  return useContext(FeaturesContext).features[key];
}
