import React, { useEffect, useState } from "react";
import { useRouter } from "expo-router";
import { getOfflineCatalogOwner } from "@/src/media/publicCatalogCache";
import { Platform, StyleSheet, Text, TouchableOpacity, View } from "react-native";

// Chrome and Android report the measured link quality; elsewhere it is unknown.
function isWeakConnection(): boolean {
  const type = (window.navigator as any).connection?.effectiveType;
  return type === "slow-2g" || type === "2g";
}

export function OfflineStatus() {
  const router = useRouter();
  const [state, setState] = useState<"online" | "weak" | "offline">("online");
  const [hasOfflineCatalogOwner, setHasOfflineCatalogOwner] = useState(false);
  const native = process.env.EXPO_PUBLIC_CAPACITOR_NATIVE === "1";

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const connection = (window.navigator as any).connection;
    const update = async () => {
      setState(!window.navigator.onLine ? "offline" : isWeakConnection() ? "weak" : "online");
      if (!native) setHasOfflineCatalogOwner(!!(await getOfflineCatalogOwner()));
    };
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    connection?.addEventListener?.("change", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
      connection?.removeEventListener?.("change", update);
    };
  }, [native]);

  if (state === "online") return null;
  const offline = state === "offline";
  return (
    <View accessibilityRole="alert" style={[styles.banner, !offline && styles.weak]} pointerEvents="box-none">
      <Text style={styles.text}>{offline ? "Aucune connexion Internet" : "Connexion faible"}</Text>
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
  text: { color: "#fff", fontSize: 12, fontWeight: "700", textAlign: "center" },
  link: { color: "#fff", fontSize: 12, fontWeight: "800", textAlign: "center", textDecorationLine: "underline", marginTop: 3 },
});
