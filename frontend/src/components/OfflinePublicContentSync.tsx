import { useCallback, useEffect } from "react";
import { Platform } from "react-native";

import { useAuth } from "@/src/auth";
import { api } from "@/src/api";
import { preloadAnnouncements } from "@/src/announcements/cache";
import { setPublicCatalog } from "@/src/media/publicCatalogCache";

export function OfflinePublicContentSync() {
  const { user } = useAuth();
  const userId = user?.id;

  const refreshPublicContent = useCallback(() => {
    api.get("/config", { auth: false }).catch(() => {});
    if (!userId) return;
    void preloadAnnouncements(userId).catch(() => {});
    api.get<any[]>("/formations")
      .then((rows) => { if (Array.isArray(rows)) setPublicCatalog(userId, "formations", rows); })
      .catch(() => {});
    api.get<any[]>("/ebooks")
      .then((rows) => { if (Array.isArray(rows)) setPublicCatalog(userId, "ebooks", rows); })
      .catch(() => {});
  }, [userId]);

  useEffect(() => {
    if (Platform.OS !== "web" || process.env.EXPO_PUBLIC_CAPACITOR_NATIVE === "1" ||
        typeof window === "undefined") return;
    refreshPublicContent();
    window.addEventListener("online", refreshPublicContent);
    return () => window.removeEventListener("online", refreshPublicContent);
  }, [refreshPublicContent]);

  return null;
}
