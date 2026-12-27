import React, { useEffect, useState } from "react";
import { useRouter } from "expo-router";
import { connectionNotice, NOTICE_MS, type Link, type Notice } from "@/src/connectionNotice";
import { getOfflineCatalogOwner } from "@/src/media/publicCatalogCache";
import { Platform, StyleSheet, Text, TouchableOpacity, View } from "react-native";

// Chrome and Android report the measured link quality; elsewhere it is unknown.
function readLink(): Link {
  if (!window.navigator.onLine) return "offline";
  const connection = (window.navigator as any).connection;
  // The estimate can stay at "2g" on a usable mobile link, so the measured
  // speed is trusted first when the browser gives it.
  const speed = Number(connection?.downlink);
  const slowType = connection?.effectiveType === "slow-2g" || connection?.effectiveType === "2g";
  return slowType && !(speed >= 0.5) ? "weak" : "online";
}

const LABELS = { offline: "Aucune connexion Internet", weak: "Connexion faible", restored: "Bonne connexion" };

export function OfflineStatus() {
  const router = useRouter();
  const [notice, setNotice] = useState<Notice>(null);
  const [hasOfflineCatalogOwner, setHasOfflineCatalogOwner] = useState(false);
  const native = process.env.EXPO_PUBLIC_CAPACITOR_NATIVE === "1";

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const connection = (window.navigator as any).connection;
    let link: Link = "online";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = async () => {
      const now = readLink();
      const next = connectionNotice(link, now);
      const changed = now !== link;
      link = now;
      if (changed) {
        clearTimeout(timer);
        setNotice(next);
        // Only a full cut stays on screen, for as long as it lasts.
        if (next && next !== "offline") timer = setTimeout(() => setNotice(null), NOTICE_MS);
      }
      if (!native) setHasOfflineCatalogOwner(!!(await getOfflineCatalogOwner()));
    };
    void update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    connection?.addEventListener?.("change", update);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
      connection?.removeEventListener?.("change", update);
    };
  }, [native]);

  if (!notice) return null;
  const offline = notice === "offline";
  return (
    <View
      accessibilityRole="alert"
      style={[styles.banner, notice === "weak" && styles.weak, notice === "restored" && styles.restored]}
      pointerEvents="box-none"
      testID={`connection-${notice}`}
    >
      <Text style={styles.text}>{LABELS[notice]}</Text>
      {offline && hasOfflineCatalogOwner ? (
        <TouchableOpacity accessibilityRole="button" onPress={() => router.push("/offline-library" as any)}>
          <Text style={styles.link}>Ouvrir les contenus enregistrés</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    position: "absolute",
    top: 4,
    alignSelf: "center",
    zIndex: 10000,
    elevation: 20,
    backgroundColor: "#7C2D12",
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 5,
  },
  weak: { backgroundColor: "#92400E" },
  restored: { backgroundColor: "#047857" },
  text: { color: "#fff", fontSize: 12, fontWeight: "700", textAlign: "center" },
  link: { color: "#fff", fontSize: 12, fontWeight: "800", textAlign: "center", textDecorationLine: "underline", marginTop: 3 },
});
