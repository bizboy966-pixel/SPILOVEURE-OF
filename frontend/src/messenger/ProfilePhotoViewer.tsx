import React from "react";
import { Image, Modal, Platform, StatusBar, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useBackLayer } from "./useBackNavigation";

type Props = {
  photo: { uri: string; label: string } | null;
  onClose: () => void;
};

export default function ProfilePhotoViewer({ photo, onClose }: Props) {
  useBackLayer(!!photo, onClose);
  return (
    <Modal visible={!!photo} animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.screen} testID="messenger-profile-photo-viewer">
        <StatusBar hidden />
        <View style={styles.header}>
          <TouchableOpacity onPress={onClose} style={styles.backButton} accessibilityRole="button" accessibilityLabel="Retour à la discussion" testID="messenger-profile-photo-back">
            <Ionicons name="arrow-back" size={23} color="#fff" />
          </TouchableOpacity>
          <Text style={styles.title} numberOfLines={1}>{photo?.label || "Photo de profil"}</Text>
          <View style={styles.topSpacer} />
        </View>
        {photo?.uri ? <Image source={{ uri: photo.uri }} resizeMode="contain" style={styles.photo} accessibilityLabel={`Photo de profil de ${photo.label}`} /> : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, width: "100%", height: "100%", backgroundColor: "#000", alignItems: "center", justifyContent: "center" },
  header: { position: "absolute", zIndex: 4, top: Platform.OS === "ios" ? 44 : 12, left: 12, right: 12, height: 46, flexDirection: "row", alignItems: "center", gap: 10 },
  backButton: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,.55)", borderWidth: 1, borderColor: "rgba(255,255,255,.18)" },
  topSpacer: { width: 42 },
  title: { color: "#fff", fontSize: 15, fontWeight: "700", flex: 1, textAlign: "center" },
  photo: { width: "100%", height: "100%" },
});
