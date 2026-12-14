import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { api } from "@/src/api";
import { messengerApi, messengerErrorMessage } from "./api";
import { chatVisual } from "./chatVisualTokens";

type Props = {
  userId: string;
  file: File | null;
  onClose: () => void;
  onPublishedStatus?: () => void;
};

const blue = chatVisual.brand;

export default function HomeCameraCaptureModal({ userId, file, onClose, onPublishedStatus }: Props) {
  const [objectUrl, setObjectUrl] = useState("");
  const [caption, setCaption] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const videoHostRef = useRef<View | null>(null);

  const isVideo = Boolean(file?.type.startsWith("video/"));

  useEffect(() => {
    if (!file || Platform.OS !== "web") {
      setObjectUrl("");
      return;
    }
    const url = URL.createObjectURL(file);
    setObjectUrl(url);
    setCaption("");
    setNotice("");
    setError("");
    setPublishing(false);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    const host = videoHostRef.current as unknown as HTMLElement | null;
    if (!file || !isVideo || !objectUrl || Platform.OS !== "web" || !host) return;
    const video = document.createElement("video");
    video.src = objectUrl;
    video.controls = true;
    video.autoplay = true;
    video.playsInline = true;
    video.style.width = "100%";
    video.style.height = "100%";
    video.style.objectFit = "contain";
    host.replaceChildren(video);
    return () => {
      video.pause();
      video.removeAttribute("src");
      host.replaceChildren();
    };
  }, [file, isVideo, objectUrl]);

  const handleSave = () => {
    if (!file || Platform.OS !== "web" || typeof document === "undefined") return;
    const url = objectUrl || URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name || (isVideo ? "spiloveure-video.mp4" : "spiloveure-photo.jpg");
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    if (!objectUrl) window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
    setNotice("Enregistrement démarré sur votre appareil.");
    setError("");
  };

  const handleAddToStatus = async () => {
    if (!file || publishing) return;
    if (file.size > 20 * 1024 * 1024) {
      setError("Le fichier dépasse 20 Mo.");
      return;
    }
    setPublishing(true);
    setError("");
    setNotice("");
    try {
      const uploaded = await messengerApi.feedFile(file, "stories", userId);
      await api.post("/messenger/statuses", {
        text: caption.trim(),
        attachments: [uploaded],
      });
      onPublishedStatus?.();
      onClose();
    } catch (e: any) {
      setError(messengerErrorMessage(e, "Impossible d’ajouter au statut."));
      setPublishing(false);
    }
  };

  return (
    <Modal visible={Boolean(file)} transparent animationType="none" onRequestClose={onClose}>
      <View style={styles.root} testID="messenger-home-camera-preview">
        <View style={styles.topBar}>
          <TouchableOpacity
            onPress={onClose}
            disabled={publishing}
            style={styles.closeBtn}
            accessibilityRole="button"
            accessibilityLabel="Fermer l’aperçu"
            testID="messenger-home-camera-preview-close"
          >
            <Ionicons name="close" size={24} color="#fff" />
          </TouchableOpacity>
          <Text style={styles.title}>{isVideo ? "Vidéo capturée" : "Photo capturée"}</Text>
          <View style={styles.topSpacer} />
        </View>

        <View style={styles.stage}>
          {isVideo ? (
            <View ref={videoHostRef} style={styles.videoHost} />
          ) : objectUrl ? (
            <Image source={{ uri: objectUrl }} resizeMode="contain" style={styles.previewImage} />
          ) : null}
        </View>

        {!!notice && <Text style={styles.notice}>{notice}</Text>}
        {!!error && <Text style={styles.error} accessibilityRole="alert">{error}</Text>}

        <View style={styles.bottomPanel}>
          <TextInput
            value={caption}
            onChangeText={setCaption}
            placeholder="Ajouter une légende pour le statut…"
            placeholderTextColor="#8f9caf"
            maxLength={500}
            style={styles.captionInput}
            testID="messenger-home-camera-caption"
          />
          <View style={styles.actionsRow}>
            <TouchableOpacity
              onPress={handleSave}
              disabled={publishing}
              style={styles.saveBtn}
              accessibilityRole="button"
              accessibilityLabel="Enregistrer"
              testID="messenger-home-camera-save"
            >
              <Ionicons name="download-outline" size={19} color="#fff" />
              <Text style={styles.saveBtnText}>Enregistrer</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => { void handleAddToStatus(); }}
              disabled={publishing}
              style={[styles.statusBtn, publishing && styles.disabled]}
              accessibilityRole="button"
              accessibilityLabel="Ajouter au statut"
              testID="messenger-home-camera-status"
            >
              {publishing ? (
                <ActivityIndicator color="#fff" size="small" />
              ) : (
                <>
                  <Ionicons name="sparkles-outline" size={19} color="#fff" />
                  <Text style={styles.statusBtnText}>Ajouter au statut</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#05080f", paddingTop: 12, paddingBottom: 16, paddingHorizontal: 14 },
  topBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 10 },
  closeBtn: { width: 42, height: 42, borderRadius: 21, backgroundColor: "rgba(255,255,255,.1)", alignItems: "center", justifyContent: "center" },
  title: { color: "#fff", fontSize: 15, fontWeight: "800" },
  topSpacer: { width: 42 },
  stage: { flex: 1, minHeight: 0, borderRadius: 16, overflow: "hidden", backgroundColor: "#0b111c", alignItems: "center", justifyContent: "center" },
  previewImage: { width: "100%", height: "100%" },
  videoHost: { width: "100%", height: "100%" },
  notice: { color: "#8dd6a8", fontSize: 12, textAlign: "center", paddingTop: 8, fontWeight: "700" },
  error: { color: "#ff9e99", fontSize: 12, textAlign: "center", paddingTop: 8, fontWeight: "700" },
  bottomPanel: { paddingTop: 12, gap: 10 },
  captionInput: { minHeight: 46, borderRadius: 23, backgroundColor: "#1b2635", borderWidth: 1, borderColor: "#344153", color: "#fff", paddingHorizontal: 16, fontSize: 14, outlineStyle: "none" as any },
  actionsRow: { flexDirection: "row", gap: 10 },
  saveBtn: { flex: 1, height: 48, borderRadius: 24, backgroundColor: "#263346", borderWidth: 1, borderColor: "#3a4b63", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  saveBtnText: { color: "#fff", fontSize: 14, fontWeight: "800" },
  statusBtn: { flex: 1.25, height: 48, borderRadius: 24, backgroundColor: blue, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  statusBtnText: { color: "#fff", fontSize: 14, fontWeight: "800" },
  disabled: { opacity: 0.6 },
});
