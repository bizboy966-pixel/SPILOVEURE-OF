import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";
import {
  DEFAULT_DATA_STORAGE_PREFERENCES,
  getNetworkStatus,
  loadDataStoragePreferences,
  setActiveDataStorageUserId,
  shouldAutoDownload as allowsAutomaticDownload,
  subscribeDataStoragePreferences,
  type DataStoragePreferences,
  type NetworkKind,
} from "./dataStorage";

export function useDataStoragePolicy(userId: string) {
  const [preferences, setPreferences] = useState<DataStoragePreferences>(DEFAULT_DATA_STORAGE_PREFERENCES);
  const [networkKind, setNetworkKind] = useState<NetworkKind>("unknown");
  const [online, setOnline] = useState(true);

  useEffect(() => {
    setActiveDataStorageUserId(userId);
    setPreferences(DEFAULT_DATA_STORAGE_PREFERENCES);
    setNetworkKind("unknown");
    setOnline(true);
    let active = true;
    void loadDataStoragePreferences(userId).then(value => {
      if (active) setPreferences(value);
    });
    const refreshNetwork = () => {
      void getNetworkStatus().then(status => {
        if (active) {
          setNetworkKind(status.kind);
          setOnline(status.online);
        }
      });
    };
    refreshNetwork();
    const unsubscribe = subscribeDataStoragePreferences(userId, setPreferences);
    const onOnline = () => refreshNetwork();
    const onOffline = () => {
      if (active) setOnline(false);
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

  const shouldAutoDownload = useCallback((mime: string, sizeBytes: number) => (
    allowsAutomaticDownload(preferences, networkKind, mime, sizeBytes, online)
  ), [preferences, networkKind, online]);

  return { preferences, networkKind, online, shouldAutoDownload };
}
