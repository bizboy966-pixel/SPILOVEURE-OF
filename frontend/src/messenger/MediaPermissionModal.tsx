import React from "react";
import { Modal, Platform, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { chatVisual } from "./chatVisualTokens";

export type MediaPermissionKind = "gallery" | "camera";

const STORAGE_KEYS: Record<MediaPermissionKind, string> = {
  gallery: "spv_media_permission_gallery_v1",
  camera: "spv_media_permission_camera_v1",
};

const memoryPermissions: Record<MediaPermissionKind, boolean> = {
  gallery: false,
  camera: false,
};

export function hasMediaPermission(kind: MediaPermissionKind): boolean {
  if (memoryPermissions[kind]) return true;
  if (Platform.OS === "web" && typeof window !== "undefined") {
    try {
      const granted = window.localStorage.getItem(STORAGE_KEYS[kind]) === "granted";
      if (granted) memoryPermissions[kind] = true;
      return granted;
    } catch {
      return memoryPermissions[kind];
    }
  }
  return memoryPermissions[kind];
}

export function grantMediaPermission(kind: MediaPermissionKind): void {
  memoryPermissions[kind] = true;
  if (Platform.OS === "web" && typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEYS[kind], "granted");
    } catch {
      // Ignore storage quota / private mode restrictions.
    }
  }
}

type Props = {
  visible: boolean;
  kind: MediaPermissionKind | null;
  onAllow: () => void;
  onDeny: () => void;
};

export default function MediaPermissionModal({ visible, kind, onAllow, onDeny }: Props) {
  if (!visible || !kind) return null;
  const isCamera = kind === "camera";

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onDeny}>
      <View style={styles.backdrop}>
        <View style={styles.card} testID={`media-permission-modal-${kind}`}>
          <View style={styles.iconCircle}>
            <Ionicons
              name={isCamera ? "camera-outline" : "images-outline"}
              size={28}
              color="#fff"
            />
          </View>
          <Text style={styles.title}>
            {isCamera ? "Autoriser l’accès à la caméra" : "Autoriser l’accès aux photos et fichiers"}
          </Text>
          <Text style={styles.body}>
            {isCamera
              ? "SPILOVEURE a besoin d’accéder à la caméra de votre appareil pour prendre des photos et vidéos à partager."
              : "SPILOVEURE a besoin d’accéder aux photos, vidéos et fichiers de votre appareil pour les afficher et les envoyer."}
          </Text>
          <View style={styles.actions}>
            <TouchableOpacity
              onPress={onDeny}
              style={styles.secondaryBtn}
              accessibilityRole="button"
              testID="media-permission-deny"
            >
              <Text style={styles.secondaryText}>Refuser</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => {
                grantMediaPermission(kind);
                onAllow();
              }}
              style={styles.primaryBtn}
              accessibilityRole="button"
              testID="media-permission-allow"
            >
              <Text style={styles.primaryText}>Autoriser</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(5,10,18,.68)",
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  card: {
    width: "100%",
    maxWidth: 360,
    backgroundColor: "#151e29",
    borderRadius: 22,
    padding: 22,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,.1)",
  },
  iconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: chatVisual.brand,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  title: {
    color: "#fff",
    fontSize: 17,
    fontWeight: "800",
    textAlign: "center",
    marginBottom: 8,
  },
  body: {
    color: "#b7c4d6",
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: "center",
    marginBottom: 20,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    width: "100%",
  },
  secondaryBtn: {
    flex: 1,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#233040",
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryText: {
    color: "#dce6f5",
    fontSize: 14,
    fontWeight: "700",
  },
  primaryBtn: {
    flex: 1,
    height: 44,
    borderRadius: 22,
    backgroundColor: chatVisual.brand,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryText: {
    color: "#fff",
    fontSize: 14,
    fontWeight: "800",
  },
});
