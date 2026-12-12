import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useBackLayer } from "./useBackNavigation";

type Props = {
  visible: boolean;
  onClose: () => void;
  onCapture: (file: File) => void;
};

type CameraMode = "photo" | "video";
type Facing = "environment" | "user";

function pickVideoMimeType(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  const candidates = [
    "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];
  return candidates.find(type => {
    try { return MediaRecorder.isTypeSupported(type); }
    catch { return false; }
  }) || "";
}

function formatTimer(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export default function ChatCameraModal({ visible, onClose, onCapture }: Props) {
  const [mode, setMode] = useState<CameraMode>("photo");
  const [facing, setFacing] = useState<Facing>("environment");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [capturing, setCapturing] = useState(false);

  const videoHostRef = useRef<View | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const openGeneration = useRef(0);

  const stopRecorder = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const rec = recorderRef.current;
    recorderRef.current = null;
    if (rec && rec.state !== "inactive") {
      try { rec.stop(); } catch { /* ignore */ }
    }
    setRecording(false);
    setSeconds(0);
  };

  const stopStream = () => {
    stopRecorder();
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      stream.getTracks().forEach(track => {
        try { track.stop(); } catch { /* ignore */ }
      });
    }
    if (videoElRef.current) {
      try {
        videoElRef.current.pause();
        videoElRef.current.srcObject = null;
        videoElRef.current.remove();
      } catch { /* ignore */ }
      videoElRef.current = null;
    }
  };

  const handleClose = () => {
    openGeneration.current += 1;
    stopStream();
    setError("");
    setCapturing(false);
    onClose();
  };

  useBackLayer(visible, handleClose);

  const openSystemCameraFallback = (captureMode: CameraMode = mode) => {
    if (typeof document === "undefined") return;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = captureMode === "video" ? "video/*" : "image/*";
    input.setAttribute("capture", facing === "user" ? "user" : "environment");
    input.onchange = () => {
      const selected = input.files?.[0];
      if (!selected) return;
      handleClose();
      onCapture(selected);
    };
    input.click();
  };

  useEffect(() => {
    if (!visible) {
      openGeneration.current += 1;
      stopStream();
      setError("");
      setCapturing(false);
      return;
    }
    if (Platform.OS !== "web" || typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setError("La caméra directe n’est pas disponible dans ce navigateur. Utilisez la caméra du téléphone ci-dessous.");
      return;
    }

    const gen = ++openGeneration.current;
    let active = true;
    stopStream();
    setStarting(true);
    setError("");

    const startCamera = async () => {
      try {
        const constraints: MediaStreamConstraints = {
          video: {
            facingMode: { ideal: facing },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: mode === "video",
        };
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia(constraints);
        } catch {
          // Retry with minimal constraints if ideal facingMode/audio fails.
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: mode === "video" });
        }
        if (!active || gen !== openGeneration.current) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        streamRef.current = stream;

        const host = videoHostRef.current as unknown as HTMLElement | null;
        if (host && typeof document !== "undefined") {
          const video = document.createElement("video");
          video.autoplay = true;
          video.playsInline = true;
          video.muted = true;
          video.srcObject = stream;
          video.style.width = "100%";
          video.style.height = "100%";
          video.style.objectFit = "cover";
          video.style.transform = facing === "user" ? "scaleX(-1)" : "none";
          host.innerHTML = "";
          host.appendChild(video);
          videoElRef.current = video;
          await video.play().catch(() => undefined);
        }
      } catch (err: any) {
        if (!active || gen !== openGeneration.current) return;
        const name = String(err?.name || "");
        if (name === "NotAllowedError" || name === "PermissionDeniedError") {
          setError("Autorisez l’accès à la caméra dans votre navigateur ou téléphone, ou utilisez la caméra système ci-dessous.");
        } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
          setError("Aucune caméra détectée sur cet appareil.");
        } else {
          setError("Impossible d’ouvrir la caméra directe. Essayez la caméra du téléphone ci-dessous.");
        }
      } finally {
        if (active && gen === openGeneration.current) setStarting(false);
      }
    };

    void startCamera();
    return () => {
      active = false;
      stopStream();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, facing, mode]);

  const capturePhoto = () => {
    const video = videoElRef.current;
    if (!video || !video.videoWidth || !video.videoHeight || capturing) return;
    setCapturing(true);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas indisponible");
      if (facing === "user") {
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(blob => {
        setCapturing(false);
        if (!blob) {
          setError("Impossible de capturer cette photo.");
          return;
        }
        const file = new File([blob], `spv-photo-${Date.now()}.jpg`, { type: "image/jpeg" });
        handleClose();
        onCapture(file);
      }, "image/jpeg", 0.92);
    } catch {
      setCapturing(false);
      setError("Impossible de capturer cette photo.");
    }
  };

  const toggleVideoRecording = () => {
    if (recording) {
      stopRecorder();
      return;
    }
    const stream = streamRef.current;
    if (!stream || typeof MediaRecorder === "undefined") {
      setError("L’enregistrement vidéo direct n’est pas pris en charge ici. Utilisez la caméra du téléphone ci-dessous.");
      return;
    }
    try {
      const mimeType = pickVideoMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = event => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        const chunks = chunksRef.current;
        chunksRef.current = [];
        if (!chunks.length) return;
        const resolvedType = recorder.mimeType || mimeType || "video/webm";
        const ext = resolvedType.includes("mp4") ? "mp4" : "webm";
        const blob = new Blob(chunks, { type: resolvedType });
        if (!blob.size) return;
        const file = new File([blob], `spv-video-${Date.now()}.${ext}`, { type: resolvedType });
        handleClose();
        onCapture(file);
      };
      recorderRef.current = recorder;
      recorder.start(250);
      setRecording(true);
      setSeconds(0);
      timerRef.current = setInterval(() => {
        setSeconds(prev => prev + 1);
      }, 1000);
    } catch {
      setError("Impossible de démarrer la vidéo. Utilisez la caméra du téléphone ci-dessous.");
    }
  };

  const handleShutter = () => {
    if (mode === "photo") capturePhoto();
    else toggleVideoRecording();
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={handleClose}>
      <View style={styles.root} testID="messenger-camera-modal">
        <View ref={videoHostRef} style={styles.viewfinder} />

        <View style={styles.topBar}>
          <TouchableOpacity
            onPress={handleClose}
            style={styles.topBtn}
            accessibilityRole="button"
            accessibilityLabel="Fermer la caméra"
            testID="messenger-camera-close"
          >
            <Ionicons name="close" size={24} color="#fff" />
          </TouchableOpacity>
          {recording && (
            <View style={styles.recPill} testID="messenger-camera-timer">
              <View style={styles.recDot} />
              <Text style={styles.recText}>{formatTimer(seconds)}</Text>
            </View>
          )}
          <TouchableOpacity
            onPress={() => { if (!recording) setFacing(prev => prev === "environment" ? "user" : "environment"); }}
            disabled={recording}
            style={[styles.topBtn, recording && styles.disabled]}
            accessibilityRole="button"
            accessibilityLabel="Changer de caméra"
            testID="messenger-camera-flip"
          >
            <Ionicons name="camera-reverse-outline" size={23} color="#fff" />
          </TouchableOpacity>
        </View>

        {starting && !error && (
          <View style={styles.centerOverlay}>
            <ActivityIndicator size="large" color="#fff" />
            <Text style={styles.overlayText}>Ouverture de la caméra…</Text>
          </View>
        )}

        {!!error && (
          <View style={styles.centerOverlay}>
            <Ionicons name="camera-outline" size={40} color="#fff" />
            <Text style={styles.errorText} testID="messenger-camera-error">{error}</Text>
            <TouchableOpacity
              onPress={() => openSystemCameraFallback(mode)}
              style={styles.fallbackBtn}
              testID="messenger-camera-fallback"
            >
              <Ionicons name="phone-portrait-outline" size={18} color="#102042" />
              <Text style={styles.fallbackText}>Ouvrir la caméra du téléphone</Text>
            </TouchableOpacity>
          </View>
        )}

        <View style={styles.bottomBar}>
          <View style={styles.modeSwitch}>
            <TouchableOpacity
              onPress={() => { if (!recording) setMode("photo"); }}
              disabled={recording}
              style={[styles.modePill, mode === "photo" && styles.modePillActive]}
              testID="messenger-camera-mode-photo"
            >
              <Text style={[styles.modeText, mode === "photo" && styles.modeTextActive]}>Photo</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => { if (!recording) setMode("video"); }}
              disabled={recording}
              style={[styles.modePill, mode === "video" && styles.modePillActive]}
              testID="messenger-camera-mode-video"
            >
              <Text style={[styles.modeText, mode === "video" && styles.modeTextActive]}>Vidéo</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.controlsRow}>
            <TouchableOpacity
              onPress={() => openSystemCameraFallback(mode)}
              style={styles.sideBtn}
              accessibilityRole="button"
              accessibilityLabel="Utiliser la caméra système"
            >
              <Ionicons name="aperture-outline" size={22} color="#fff" />
            </TouchableOpacity>

            <TouchableOpacity
              onPress={handleShutter}
              disabled={starting || !!error || capturing}
              style={[styles.shutterOuter, (starting || !!error) && styles.disabled]}
              accessibilityRole="button"
              accessibilityLabel={mode === "photo" ? "Prendre la photo" : recording ? "Arrêter la vidéo" : "Démarrer la vidéo"}
              testID="messenger-camera-shutter"
            >
              <View
                style={[
                  styles.shutterInner,
                  mode === "video" && styles.shutterVideo,
                  recording && styles.shutterRecording,
                ]}
              />
            </TouchableOpacity>

            <View style={styles.sideSpacer} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#000", position: "relative" },
  viewfinder: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "#070b14" },
  topBar: {
    position: "absolute", top: 18, left: 16, right: 16,
    flexDirection: "row", alignItems: "center", justifyContent: "space-between", zIndex: 10,
  },
  topBtn: {
    width: 44, height: 44, borderRadius: 22, backgroundColor: "rgba(0,0,0,0.48)",
    alignItems: "center", justifyContent: "center",
  },
  recPill: {
    flexDirection: "row", alignItems: "center", gap: 7,
    backgroundColor: "rgba(214,69,69,0.92)", paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999,
  },
  recDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: "#fff" },
  recText: { color: "#fff", fontSize: 13, fontWeight: "800" },
  centerOverlay: {
    position: "absolute", top: 0, left: 24, right: 24, bottom: 0,
    alignItems: "center", justifyContent: "center", gap: 14, zIndex: 5,
  },
  overlayText: { color: "#fff", fontSize: 14, fontWeight: "600" },
  errorText: { color: "#fff", fontSize: 14, textAlign: "center", lineHeight: 20, maxWidth: 320 },
  fallbackBtn: {
    flexDirection: "row", alignItems: "center", gap: 8,
    backgroundColor: "#fff", paddingHorizontal: 16, paddingVertical: 11, borderRadius: 999,
  },
  fallbackText: { color: "#102042", fontSize: 13, fontWeight: "800" },
  bottomBar: {
    position: "absolute", left: 0, right: 0, bottom: 0,
    paddingTop: 14, paddingBottom: 28, paddingHorizontal: 24,
    backgroundColor: "rgba(0,0,0,0.45)", alignItems: "center", gap: 16, zIndex: 10,
  },
  modeSwitch: { flexDirection: "row", gap: 10 },
  modePill: { paddingHorizontal: 16, paddingVertical: 6, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.14)" },
  modePillActive: { backgroundColor: "#fff" },
  modeText: { color: "#fff", fontSize: 13, fontWeight: "700" },
  modeTextActive: { color: "#102042" },
  controlsRow: { width: "100%", flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sideBtn: {
    width: 44, height: 44, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.16)",
    alignItems: "center", justifyContent: "center",
  },
  sideSpacer: { width: 44, height: 44 },
  shutterOuter: {
    width: 74, height: 74, borderRadius: 37, borderWidth: 4, borderColor: "#fff",
    alignItems: "center", justifyContent: "center",
  },
  shutterInner: { width: 58, height: 58, borderRadius: 29, backgroundColor: "#fff" },
  shutterVideo: { backgroundColor: "#ef4444" },
  shutterRecording: { width: 28, height: 28, borderRadius: 7, backgroundColor: "#ef4444" },
  disabled: { opacity: 0.45 },
});
