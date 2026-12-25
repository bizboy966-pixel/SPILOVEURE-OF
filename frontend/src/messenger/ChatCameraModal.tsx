import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Modal,
  PanResponder,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useBackLayer } from "./useBackNavigation";
import {
  defaultCameraVideoConstraints,
  getCameraZoomRange,
  openCameraForFacing,
  resetCameraZoom,
  setCameraZoom,
  type CameraZoomRange,
} from "./cameraDevices";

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
  const [switchingCamera, setSwitchingCamera] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [capturing, setCapturing] = useState(false);
  const [audioStarting, setAudioStarting] = useState(false);
  const [notice, setNotice] = useState("");
  const [zoomLevel, setZoomLevel] = useState(1);

  const videoHostRef = useRef<View | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordingCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasStreamRef = useRef<MediaStream | null>(null);
  const canvasFrameRef = useRef<number | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const openGeneration = useRef(0);
  const discardRecordingRef = useRef(false);
  const audioRequestIdRef = useRef(0);
  const modeRef = useRef<CameraMode>("photo");
  const facingRef = useRef<Facing>("environment");
  const zoomRangeRef = useRef<CameraZoomRange | null>(null);
  const zoomLevelRef = useRef(1);
  const pinchStartRef = useRef<{ distance: number; zoom: number } | null>(null);

  const applyVideoTransform = (streamFacing: Facing, zoom: number) => {
    const video = videoElRef.current;
    if (!video) return;
    const digitalScale = zoomRangeRef.current ? 1 : zoom;
    const parts: string[] = [];
    if (streamFacing === "user") parts.push("scaleX(-1)");
    if (digitalScale > 1.001) parts.push(`scale(${digitalScale.toFixed(3)})`);
    video.style.transform = parts.length ? parts.join(" ") : "none";
  };

  const applyZoom = (requestedZoom: number) => {
    const range = zoomRangeRef.current;
    const min = range ? Math.min(range.min, 1) : 1;
    const max = range ? Math.max(range.max, 1) : 4;
    const clamped = Math.max(min, Math.min(max, requestedZoom));
    const rounded = Math.round(clamped * 10) / 10;
    zoomLevelRef.current = clamped;
    setZoomLevel(rounded);
    if (range && streamRef.current) {
      void setCameraZoom(streamRef.current, clamped);
    } else {
      applyVideoTransform(facingRef.current, clamped);
    }
  };

  const pinchResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: event => (event.nativeEvent.touches?.length || 0) >= 2,
    onMoveShouldSetPanResponder: event => (event.nativeEvent.touches?.length || 0) >= 2,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: event => {
      const touches = event.nativeEvent.touches;
      if (!touches || touches.length < 2) return;
      const dist = Math.hypot(
        touches[1].pageX - touches[0].pageX,
        touches[1].pageY - touches[0].pageY,
      );
      if (dist > 0) {
        pinchStartRef.current = { distance: dist, zoom: zoomLevelRef.current };
      }
    },
    onPanResponderMove: event => {
      const touches = event.nativeEvent.touches;
      const start = pinchStartRef.current;
      if (!touches || touches.length < 2 || !start) return;
      const dist = Math.hypot(
        touches[1].pageX - touches[0].pageX,
        touches[1].pageY - touches[0].pageY,
      );
      if (dist > 0) {
        applyZoom(start.zoom * (dist / start.distance));
      }
    },
    onPanResponderRelease: () => { pinchStartRef.current = null; },
    onPanResponderTerminate: () => { pinchStartRef.current = null; },
  }), []);

  const stopRecordingCanvas = () => {
    if (canvasFrameRef.current !== null && typeof cancelAnimationFrame !== "undefined") {
      cancelAnimationFrame(canvasFrameRef.current);
      canvasFrameRef.current = null;
    }
    const stream = canvasStreamRef.current;
    canvasStreamRef.current = null;
    stream?.getTracks().forEach(track => {
      try { track.stop(); } catch { /* ignore */ }
    });
    recordingCanvasRef.current = null;
  };

  const createRecordingVideoStream = (): MediaStream => {
    const video = videoElRef.current;
    if (!video || !video.videoWidth || !video.videoHeight || typeof document === "undefined") {
      throw new Error("La caméra n’est pas encore prête.");
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const stream = canvas.captureStream(30);
    canvasStreamRef.current = stream;
    recordingCanvasRef.current = canvas;

    const drawFrame = () => {
      const currentVideo = videoElRef.current;
      const currentCanvas = recordingCanvasRef.current;
      const context = currentCanvas?.getContext("2d");
      if (currentVideo && currentCanvas && context && currentVideo.videoWidth && currentVideo.videoHeight) {
        if (currentCanvas.width !== currentVideo.videoWidth || currentCanvas.height !== currentVideo.videoHeight) {
          currentCanvas.width = currentVideo.videoWidth;
          currentCanvas.height = currentVideo.videoHeight;
        }
        context.save();
        context.clearRect(0, 0, currentCanvas.width, currentCanvas.height);
        if (facingRef.current === "user") {
          context.translate(currentCanvas.width, 0);
          context.scale(-1, 1);
        }
        const digitalScale = zoomRangeRef.current ? 1 : Math.max(1, zoomLevelRef.current);
        const srcW = currentVideo.videoWidth / digitalScale;
        const srcH = currentVideo.videoHeight / digitalScale;
        const srcX = (currentVideo.videoWidth - srcW) / 2;
        const srcY = (currentVideo.videoHeight - srcH) / 2;
        context.drawImage(currentVideo, srcX, srcY, srcW, srcH, 0, 0, currentCanvas.width, currentCanvas.height);
        context.restore();
      }
      if (recordingCanvasRef.current && typeof requestAnimationFrame !== "undefined") {
        canvasFrameRef.current = requestAnimationFrame(drawFrame);
      }
    };
    drawFrame();
    return stream;
  };

  const stopAudioStream = () => {
    const stream = audioStreamRef.current;
    audioStreamRef.current = null;
    stream?.getTracks().forEach(track => {
      try { track.stop(); } catch { /* ignore */ }
    });
  };

  const stopRecorder = (discard = false) => {
    discardRecordingRef.current = discard;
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
    stopRecorder(true);
    stopRecordingCanvas();
    stopAudioStream();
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
    audioRequestIdRef.current += 1;
    stopStream();
    setError("");
    setNotice("");
    setCapturing(false);
    setAudioStarting(false);
    setSwitchingCamera(false);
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
      setNotice("");
      setCapturing(false);
      setSwitchingCamera(false);
      return;
    }
    if (Platform.OS !== "web" || typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setError("La caméra directe n’est pas disponible dans ce navigateur. Utilisez la caméra du téléphone ci-dessous.");
      return;
    }

    const gen = ++openGeneration.current;
    let active = true;
    facingRef.current = facing;
    setStarting(true);
    setError("");

    const startCamera = async () => {
      try {
        const constraints: MediaStreamConstraints = {
          video: defaultCameraVideoConstraints(facing),
          audio: false,
        };
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia(constraints);
        } catch {
          // Retry with minimal constraints if ideal facingMode/audio fails.
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        }
        if (!active || gen !== openGeneration.current) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        streamRef.current = stream;
        zoomRangeRef.current = getCameraZoomRange(stream);
        zoomLevelRef.current = 1;
        setZoomLevel(1);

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
          host.innerHTML = "";
          host.appendChild(video);
          videoElRef.current = video;
          applyVideoTransform(facing, 1);
          void video.play().catch(() => undefined);
        }
        // Show the live preview first; applying the hardware's 1× zoom can be
        // slow on some Android cameras and must not hold the camera UI open.
        void resetCameraZoom(stream).then(appliedZoom => {
          if (!active || gen !== openGeneration.current || streamRef.current !== stream) return;
          zoomRangeRef.current = getCameraZoomRange(stream);
          zoomLevelRef.current = appliedZoom;
          setZoomLevel(Math.round(appliedZoom * 10) / 10);
          applyVideoTransform(facing, appliedZoom);
        });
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
  }, [visible]);

  const switchCamera = async () => {
    if (switchingCamera || starting || !streamRef.current || !videoElRef.current) return;
    const previousFacing = facingRef.current;
    const nextFacing: Facing = previousFacing === "environment" ? "user" : "environment";
    const generation = openGeneration.current;
    const currentStream = streamRef.current;
    setSwitchingCamera(true);
    setNotice("");

    // Stop the active camera before requesting the other physical camera.
    // The recorder uses a stable canvas stream, so changing this source does
    // not add/remove tracks from MediaRecorder while a video is being recorded.
    currentStream.getTracks().forEach(track => {
      try { track.stop(); } catch { /* ignore */ }
    });
    streamRef.current = null;

    const attachStream = async (stream: MediaStream, streamFacing: Facing) => {
      if (generation !== openGeneration.current || !videoElRef.current) {
        stream.getTracks().forEach(track => track.stop());
        return false;
      }
      streamRef.current = stream;
      zoomRangeRef.current = getCameraZoomRange(stream);
      zoomLevelRef.current = 1;
      setZoomLevel(1);
      videoElRef.current.srcObject = stream;
      applyVideoTransform(streamFacing, 1);
      await videoElRef.current.play().catch(() => undefined);
      return true;
    };

    try {
      const nextStream = await openCameraForFacing(navigator.mediaDevices, nextFacing);
      if (await attachStream(nextStream, nextFacing)) {
        facingRef.current = nextFacing;
        setFacing(nextFacing);
      }
    } catch {
      if (generation !== openGeneration.current) return;
      try {
        const restoredStream = await openCameraForFacing(navigator.mediaDevices, previousFacing);
        await attachStream(restoredStream, previousFacing);
        setNotice("Cette caméra n’est pas disponible sur l’appareil.");
      } catch {
        setError("Impossible de changer de caméra. Fermez puis rouvrez la caméra.");
      }
    } finally {
      if (generation === openGeneration.current) setSwitchingCamera(false);
    }
  };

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
      if (facingRef.current === "user") {
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
      }
      const digitalScale = zoomRangeRef.current ? 1 : Math.max(1, zoomLevelRef.current);
      const srcW = video.videoWidth / digitalScale;
      const srcH = video.videoHeight / digitalScale;
      const srcX = (video.videoWidth - srcW) / 2;
      const srcY = (video.videoHeight - srcH) / 2;
      ctx.drawImage(video, srcX, srcY, srcW, srcH, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(blob => {
        setCapturing(false);
        if (!blob) {
          setNotice("Impossible de capturer cette photo.");
          return;
        }
        const file = new File([blob], `spv-photo-${Date.now()}.jpg`, { type: "image/jpeg" });
        handleClose();
        onCapture(file);
      }, "image/jpeg", 0.92);
    } catch {
      setCapturing(false);
      setNotice("Impossible de capturer cette photo.");
    }
  };

  const toggleVideoRecording = () => {
    if (recording) {
      stopRecorder(false);
      return;
    }
    if (audioStarting) {
      audioRequestIdRef.current += 1;
      setAudioStarting(false);
      return;
    }
    const stream = streamRef.current;
    if (!stream || typeof MediaRecorder === "undefined") {
      setNotice("L’enregistrement vidéo direct n’est pas pris en charge ici. Utilisez la caméra du téléphone.");
      return;
    }
    try {
      const mimeType = pickVideoMimeType();
      const requestId = ++audioRequestIdRef.current;
      setAudioStarting(true);
      discardRecordingRef.current = false;
      chunksRef.current = [];
      setError("");
      setNotice("");
      const beginRecording = (audioStream: MediaStream) => {
        const videoStream = createRecordingVideoStream();
        const recordingStream = new MediaStream([
          ...videoStream.getVideoTracks(),
          ...audioStream.getAudioTracks(),
        ]);
        const recorder = mimeType ? new MediaRecorder(recordingStream, { mimeType }) : new MediaRecorder(recordingStream);
        recorder.ondataavailable = event => {
          if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
        };
        recorder.onstop = () => {
          const shouldDiscard = discardRecordingRef.current;
          const chunks = chunksRef.current;
          chunksRef.current = [];
          stopRecordingCanvas();
          stopAudioStream();
          if (shouldDiscard || !chunks.length) return;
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
        timerRef.current = setInterval(() => setSeconds(prev => prev + 1), 1000);
      };

      // Keep camera mode changes immediate and request microphone permission only
      // when the user starts recording video.
      void navigator.mediaDevices.getUserMedia({ audio: true }).then(audioStream => {
        if (
          requestId !== audioRequestIdRef.current ||
          modeRef.current !== "video" ||
          !streamRef.current ||
          discardRecordingRef.current
        ) {
          audioStream.getTracks().forEach(track => track.stop());
          return;
        }
        audioStreamRef.current = audioStream;
        beginRecording(audioStream);
      }).catch((err: any) => {
        stopRecordingCanvas();
        stopAudioStream();
        if (requestId !== audioRequestIdRef.current) return;
        const name = String(err?.name || "");
        setNotice(name === "NotAllowedError" || name === "PermissionDeniedError"
          ? "Autorisez le microphone pour enregistrer une vidéo avec le son."
          : "Impossible d’ouvrir le microphone pour la vidéo.");
      }).finally(() => {
        if (requestId === audioRequestIdRef.current) setAudioStarting(false);
      });
    } catch {
      setNotice("Impossible de démarrer la vidéo. Utilisez la caméra du téléphone.");
    }
  };

  const changeMode = (nextMode: CameraMode) => {
    if (recording) return;
    modeRef.current = nextMode;
    if (audioStarting) {
      audioRequestIdRef.current += 1;
      setAudioStarting(false);
    }
    setNotice("");
    setMode(nextMode);
  };

  const handleShutter = () => {
    if (mode === "photo") capturePhoto();
    else toggleVideoRecording();
  };

  return (
    <Modal visible={visible} animationType="none" presentationStyle="fullScreen" onRequestClose={handleClose}>
      <View style={styles.root} testID="messenger-camera-modal">
        <View ref={videoHostRef} {...pinchResponder.panHandlers} style={styles.viewfinder} />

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
          {recording ? (
            <View style={styles.recPill} testID="messenger-camera-timer">
              <View style={styles.recDot} />
              <Text style={styles.recText}>{formatTimer(seconds)}</Text>
            </View>
          ) : zoomLevel > 1.05 ? (
            <TouchableOpacity
              onPress={() => applyZoom(1)}
              style={styles.zoomPill}
              accessibilityRole="button"
              accessibilityLabel="Revenir au zoom 1x"
              testID="messenger-camera-zoom-reset"
            >
              <Text style={styles.zoomText}>{zoomLevel.toFixed(1)}×</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            onPress={() => { void switchCamera(); }}
            disabled={switchingCamera || starting || !!error}
            style={[styles.topBtn, (switchingCamera || starting || !!error) && styles.disabled]}
            accessibilityRole="button"
            accessibilityLabel="Changer de caméra"
            testID="messenger-camera-flip"
          >
              <Ionicons name="camera-reverse-outline" size={23} color="#fff" />
          </TouchableOpacity>
        </View>

        {starting && !error && (
          <View style={styles.loadingPill} pointerEvents="none" testID="messenger-camera-loading">
            <View style={styles.loadingDot} />
            <Text style={styles.loadingText}>Connexion à la caméra…</Text>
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
        {!!notice && !error && (
          <View style={styles.noticePill} pointerEvents="none">
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        )}

        <View style={styles.bottomBar}>
          <View style={styles.modeSwitch}>
            <TouchableOpacity
              onPress={() => changeMode("photo")}
              disabled={recording}
              style={[styles.modePill, mode === "photo" && styles.modePillActive]}
              testID="messenger-camera-mode-photo"
            >
              <Text style={[styles.modeText, mode === "photo" && styles.modeTextActive]}>Photo</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => changeMode("video")}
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
              disabled={starting || !!error || capturing || (!streamRef.current && !recording)}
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
  zoomPill: {
    backgroundColor: "rgba(0,0,0,0.56)", paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999,
    borderWidth: 1, borderColor: "rgba(255,255,255,0.28)",
  },
  zoomText: { color: "#fff", fontSize: 13, fontWeight: "800" },
  centerOverlay: {
    position: "absolute", top: 0, left: 24, right: 24, bottom: 0,
    alignItems: "center", justifyContent: "center", gap: 14, zIndex: 5,
  },
  loadingPill: {
    position: "absolute", top: 72, alignSelf: "center", zIndex: 8,
    flexDirection: "row", alignItems: "center", gap: 7,
    backgroundColor: "rgba(0,0,0,0.48)", paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999,
  },
  loadingDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: "#fff", opacity: 0.85 },
  loadingText: { color: "#fff", fontSize: 12, fontWeight: "600" },
  noticePill: {
    position: "absolute", top: 124, left: 24, right: 24, alignSelf: "center", zIndex: 8,
    alignItems: "center", backgroundColor: "rgba(0,0,0,0.6)", paddingHorizontal: 14, paddingVertical: 10, borderRadius: 14,
  },
  noticeText: { color: "#fff", fontSize: 13, fontWeight: "600", textAlign: "center" },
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
