import React, { useEffect, useState } from "react";
import { useRouter } from "expo-router";
import { getOfflineCatalogOwner } from "@/src/media/publicCatalogCache";
import { Platform, StyleSheet, Text, TouchableOpacity, View } from "react-native";

export function OfflineStatus() {
  const router = useRouter();
  const [offline, setOffline] = useState(false);
  const [hasOfflineCatalogOwner, setHasOfflineCatalogOwner] = useState(false);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined" ||
        process.env.EXPO_PUBLIC_CAPACITOR_NATIVE === "1") return;
    const update = async () => {
      setOffline(!window.navigator.onLine);
      setHasOfflineCatalogOwner(!!(await getOfflineCatalogOwner()));
    };
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  if (!offline) return null;
  return (
    <View accessibilityRole="alert" style={styles.banner}>
      <Text style={styles.text}>Hors connexion — seuls les contenus déjà chargés sont disponibles.</Text>
      {hasOfflineCatalogOwner ? (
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
    left: 12,
    right: 12,
    zIndex: 10000,
    elevation: 20,
    backgroundColor: "#7C2D12",
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  text: { color: "#fff", fontSize: 12, fontWeight: "700", textAlign: "center" },
  link: { color: "#fff", fontSize: 12, fontWeight: "800", textAlign: "center", textDecorationLine: "underline", marginTop: 3 },
});
