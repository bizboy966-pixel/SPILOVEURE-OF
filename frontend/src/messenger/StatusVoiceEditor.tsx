import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  ActivityIndicator,
  Image,
  Modal,
  PanResponder,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { voiceHoldMovement } from "./voiceRecording";

type Props = {
  visible: boolean;
  avatarUrl?: string;
  background: string;
  recording: boolean;
  paused: boolean;
  seconds: number;
  waveform: number[];
  audioUrl: string;
  playing: boolean;
  publishing: boolean;
  error: string;
  onClose: () => void;
  onBackgroundChange: (color: string) => void;
  onStart: () => void;
  onFinish: (cancel: boolean) => void;
  onTogglePause: () => void;
  onDelete: () => void;
  onTogglePlay: () => void;
  onPublish: () => void;
  onPhoto: () => void;
  onText: () => void;
};

const BACKGROUNDS = [
  "#55c2ed", "#28b5d1", "#36a6e9", "#527be2", "#54bea0", "#45bc70",
  "#9bb642", "#efb72f", "#e87b49", "#df5875", "#9a68c5", "#26394b",
];
const EMPTY_WAVEFORM = Array.from({ length: 34 }, (_, index) => index % 3 === 0 ? 5 : 3);

export default function StatusVoiceEditor({
  visible,
  avatarUrl,
  background,
  recording,
  paused,
  seconds,
  waveform,
  audioUrl,
  playing,
  publishing,
  error,
  onClose,
  onBackgroundChange,
  onStart,
  onFinish,
  onTogglePause,
  onDelete,
  onTogglePlay,
  onPublish,
  onPhoto,
  onText,
}: Props) {
  const { height } = useWindowDimensions();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [locked, setLocked] = useState(false);
  const buttonTranslateY = useRef(new Animated.Value(0)).current;
  const touchActive = useRef(false);
  const lockedRef = useRef(false);
  const wasRecordingRef = useRef(false);
  const touchHandlers = useRef<{ start: () => void; move: (deltaY: number) => void; finish: () => void }>({
    start: () => {},
    move: () => {},
    finish: () => {},
  });
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const togglePlayRef = useRef(onTogglePlay);
  togglePlayRef.current = onTogglePlay;
  const hasRecording = !!audioUrl;
  const resetHoldButton = () => {
    buttonTranslateY.stopAnimation();
    Animated.spring(buttonTranslateY, {
      toValue: 0,
      damping: 18,
      stiffness: 280,
      mass: 0.55,
      useNativeDriver: false,
    }).start();
  };

  useEffect(() => {
    if (!visible) {
      setPaletteOpen(false);
      setLocked(false);
      lockedRef.current = false;
      touchActive.current = false;
      resetHoldButton();
    }
  }, [visible]);

  useEffect(() => {
    if (error && !recording) {
      setLocked(false);
      lockedRef.current = false;
      resetHoldButton();
    }
  }, [error, recording]);

  useEffect(() => {
    if (hasRecording) {
      wasRecordingRef.current = false;
      setLocked(false);
      lockedRef.current = false;
      resetHoldButton();
      return;
    }
    if (recording) {
      wasRecordingRef.current = true;
      return;
    }
    if (wasRecordingRef.current) {
      wasRecordingRef.current = false;
      setLocked(false);
      lockedRef.current = false;
      resetHoldButton();
    }
  }, [recording, hasRecording]);

  useEffect(() => {
    if (!visible || !audioUrl || typeof document === "undefined") return;
    const audio = document.createElement("audio");
    audio.src = audioUrl;
    audio.preload = "metadata";
    audio.onended = () => togglePlayRef.current();
    audioRef.current = audio;
    return () => {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      audioRef.current = null;
    };
  }, [visible, audioUrl]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing) void audio.play().catch(() => togglePlayRef.current());
    else audio.pause();
  }, [playing, audioUrl]);

  const startTouch = () => {
    if (recording || hasRecording || publishing) return;
    touchActive.current = true;
    lockedRef.current = false;
    setLocked(false);
    buttonTranslateY.stopAnimation();
    buttonTranslateY.setValue(0);
  };

  const moveTouch = (deltaY: number) => {
    if (!touchActive.current || lockedRef.current || !Number.isFinite(deltaY)) return;
    const movement = voiceHoldMovement(0, deltaY);
    buttonTranslateY.setValue(movement.translateY);
    if (!movement.reachedLock) return;
    lockedRef.current = true;
    setLocked(true);
    onStart();
  };

  const finishTouch = () => {
    if (!touchActive.current) return;
    touchActive.current = false;
    resetHoldButton();
    if (!lockedRef.current) setLocked(false);
  };
  touchHandlers.current = { start: startTouch, move: moveTouch, finish: finishTouch };
  const voicePanResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onStartShouldSetPanResponderCapture: () => true,
    onMoveShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponderCapture: () => true,
    onPanResponderGrant: () => touchHandlers.current.start(),
    onPanResponderMove: (_event, gesture) => touchHandlers.current.move(gesture.dy),
    onPanResponderRelease: () => touchHandlers.current.finish(),
    onPanResponderTerminate: () => touchHandlers.current.finish(),
    onPanResponderTerminationRequest: () => false,
    onShouldBlockNativeResponder: () => true,
  }), []);

  const visibleWaveform = waveform.length ? waveform : EMPTY_WAVEFORM;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View
        style={[styles.root, { backgroundColor: background, minHeight: height }]}
        testID="status-voice-editor"
      >
        <View style={styles.topBar}>
          <TouchableOpacity
            onPress={onClose}
            style={styles.topCircle}
            accessibilityRole="button"
            accessibilityLabel="Fermer l’enregistrement vocal"
            testID="status-voice-close"
          >
            <Ionicons name="close" size={25} color="#fff" />
          </TouchableOpacity>
          <View style={styles.topSpacer} />
          <TouchableOpacity
            onPress={() => setPaletteOpen(open => !open)}
            style={styles.topCircle}
            accessibilityRole="button"
            accessibilityLabel="Changer la couleur de fond"
            testID="status-voice-background"
          >
            <Ionicons name="color-palette-outline" size={22} color="#fff" />
          </TouchableOpacity>
        </View>

        <View style={styles.centerStage}>
          <View style={styles.voiceCard} testID="status-voice-wave-card">
            <View style={styles.avatarWrap}>
              {avatarUrl
                ? <Image source={{ uri: avatarUrl }} style={styles.avatar} />
                : <View style={styles.avatarFallback}><Ionicons name="person" size={26} color="#e7f7fd" /></View>}
              <View style={styles.avatarMic}><Ionicons name="mic" size={12} color="#fff" /></View>
            </View>

            {hasRecording ? (
              <>
                <TouchableOpacity
                  onPress={onTogglePlay}
                  style={styles.playButton}
                  accessibilityRole="button"
                  accessibilityLabel={playing ? "Mettre le vocal en pause" : "Écouter le vocal"}
                  testID="status-voice-preview-play"
                >
                  <Ionicons name={playing ? "pause" : "play"} size={21} color="#fff" />
                </TouchableOpacity>
                <View style={styles.waveform} accessibilityLabel="Forme d’onde du vocal">
                  {visibleWaveform.map((value, index) => (
                    <View key={index} style={[styles.waveBar, { height: Math.max(4, Math.min(34, value)) }]} />
                  ))}
                </View>
                <Text style={styles.duration}>{formatDuration(seconds)}</Text>
                <TouchableOpacity
                  onPress={onDelete}
                  style={styles.deleteButton}
                  accessibilityRole="button"
                  accessibilityLabel="Supprimer le vocal enregistré"
                  testID="status-voice-delete"
                >
                  <Ionicons name="trash-outline" size={20} color="#fff" />
                </TouchableOpacity>
              </>
            ) : (
              <>
                <View style={styles.idleWaveform} accessibilityLabel={recording ? "Enregistrement en cours" : "Maintenez le micro pour enregistrer"}>
                  {visibleWaveform.map((value, index) => (
                    <View key={index} style={[styles.waveBar, styles.idleWaveBar, { height: recording ? Math.max(4, Math.min(34, value)) : 3 }]} />
                  ))}
                </View>
                {recording && <Text style={styles.duration}>{formatDuration(seconds)}</Text>}
              </>
            )}
          </View>
        </View>

        {!!error && <Text style={styles.error} accessibilityRole="alert">{error}</Text>}

        {paletteOpen && (
          <View style={styles.paletteWrap}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.palette}>
              {BACKGROUNDS.map((color, index) => (
                <TouchableOpacity
                  key={color}
                  onPress={() => {
                    onBackgroundChange(color);
                    setPaletteOpen(false);
                  }}
                  style={[styles.swatch, { backgroundColor: color }, background === color && styles.selectedSwatch]}
                  accessibilityRole="button"
                  accessibilityLabel={`Choisir le fond ${index + 1}`}
                  testID={`status-voice-color-${index}`}
                />
              ))}
            </ScrollView>
          </View>
        )}

        {recording ? (
          <View style={styles.recordingFooter} testID="status-voice-recording-footer">
            <View style={styles.lockedHint}>
              <Ionicons name="lock-closed" size={15} color="#b9f1d0" />
              <Text style={styles.lockedText}>
                {paused ? "Enregistrement en pause" : "Enregistrement verrouillé"}
              </Text>
            </View>
            <View style={styles.recordingActions}>
              <TouchableOpacity
                onPress={() => onFinish(true)}
                style={styles.cancelButton}
                accessibilityRole="button"
                accessibilityLabel="Supprimer le vocal en cours"
                testID="status-voice-recording-delete"
              >
                <Ionicons name="trash-outline" size={20} color="#fff" />
              </TouchableOpacity>
              <TouchableOpacity
                onPress={onTogglePause}
                style={styles.pauseButton}
                accessibilityRole="button"
                accessibilityLabel={paused ? "Reprendre l’enregistrement vocal" : "Mettre l’enregistrement vocal en pause"}
                testID="status-voice-recording-pause"
              >
                <Ionicons name={paused ? "play" : "pause"} size={20} color="#fff" />
                <Text style={styles.pauseText}>{paused ? "Reprendre" : "Pause"}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => onFinish(false)}
                style={styles.finishButton}
                accessibilityRole="button"
                accessibilityLabel="Terminer l’enregistrement et écouter le vocal"
                testID="status-voice-recording-finish"
              >
                <Ionicons name="checkmark" size={24} color="#082c1d" />
              </TouchableOpacity>
            </View>
          </View>
        ) : hasRecording ? (
          <View style={styles.reviewFooter} testID="status-voice-review-footer">
            <View style={styles.statusPrivacyPill}>
              <Ionicons name="radio-button-on-outline" size={16} color="#d9e6ed" />
              <Text style={styles.statusPrivacyText}>Statut</Text>
            </View>
            <TouchableOpacity
              onPress={onPublish}
              disabled={publishing}
              style={[styles.publishButton, publishing && styles.disabled]}
              accessibilityRole="button"
              accessibilityLabel="Publier le vocal en statut"
              testID="status-voice-publish"
            >
              {publishing
                ? <ActivityIndicator color="#052915" size="small" />
                : <Ionicons name="send" size={23} color="#052915" />}
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.idleFooter}>
            <View style={styles.modeBar}>
              <TouchableOpacity onPress={onPhoto} style={styles.modeButton} accessibilityRole="button" testID="status-voice-mode-photo">
                <Text style={styles.modeText}>Photo</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={onText} style={styles.modeButton} accessibilityRole="button" testID="status-voice-mode-message">
                <Text style={styles.modeText}>Message</Text>
              </TouchableOpacity>
              <View style={[styles.modeButton, styles.modeActive]} accessibilityRole="text">
                <Text style={styles.modeText}>Vocal</Text>
              </View>
              <Animated.View
                {...voicePanResponder.panHandlers}
                style={[styles.recordButton, styles.recordButtonGesture, locked && styles.recordButtonLocked, { transform: [{ translateY: buttonTranslateY }] }]}
                accessibilityRole="button"
                accessibilityLabel="Maintenir le micro et glisser vers le haut pour enregistrer"
                testID="status-voice-hold-button"
              >
                <Ionicons name={locked ? "lock-closed" : "mic"} size={27} color="#111820" />
              </Animated.View>
            </View>
            {locked && !recording && <Text style={styles.startingHint}>Ouverture du microphone…</Text>}
            {!locked && <Text style={styles.gestureHint}>Maintenez le micro puis glissez vers le haut pour verrouiller</Text>}
          </View>
        )}
      </View>
    </Modal>
  );
}

function formatDuration(seconds: number) {
  const safe = Math.max(0, Math.floor(seconds));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: "space-between", backgroundColor: "#55c2ed" },
  topBar: { minHeight: 86, flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingTop: 22 },
  topCircle: { width: 52, height: 52, borderRadius: 26, backgroundColor: "rgba(0,0,0,.34)", alignItems: "center", justifyContent: "center" },
  topSpacer: { flex: 1 },
  centerStage: { flex: 1, justifyContent: "center", paddingHorizontal: 22 },
  voiceCard: { width: "100%", minHeight: 86, flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 16, backgroundColor: "rgba(19,89,121,.38)" },
  avatarWrap: { width: 58, height: 58, position: "relative", alignItems: "center", justifyContent: "center" },
  avatar: { width: 54, height: 54, borderRadius: 27, borderWidth: 2, borderColor: "rgba(255,255,255,.76)" },
  avatarFallback: { width: 54, height: 54, borderRadius: 27, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(16,87,118,.56)" },
  avatarMic: { position: "absolute", right: -1, bottom: 0, width: 20, height: 20, borderRadius: 10, backgroundColor: "#197ca7", alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "rgba(255,255,255,.7)" },
  playButton: { width: 30, height: 40, alignItems: "center", justifyContent: "center" },
  waveform: { flex: 1, height: 40, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 2, overflow: "hidden" },
  idleWaveform: { flex: 1, height: 40, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 2, overflow: "hidden", paddingHorizontal: 7 },
  waveBar: { width: 3, minWidth: 2, borderRadius: 3, backgroundColor: "#175b79" },
  idleWaveBar: { backgroundColor: "rgba(28,104,137,.56)" },
  duration: { color: "#fff", fontSize: 14, fontVariant: ["tabular-nums"], fontWeight: "700" },
  deleteButton: { width: 30, height: 40, alignItems: "center", justifyContent: "center" },
  error: { alignSelf: "center", maxWidth: "90%", color: "#fff", backgroundColor: "rgba(100,12,23,.82)", fontSize: 12, lineHeight: 17, textAlign: "center", paddingHorizontal: 12, paddingVertical: 7, borderRadius: 12, marginBottom: 6 },
  paletteWrap: { position: "absolute", left: 0, right: 0, bottom: 78, zIndex: 5 },
  palette: { alignItems: "center", gap: 12, paddingHorizontal: 20, paddingVertical: 12, backgroundColor: "rgba(20,25,30,.48)" },
  swatch: { width: 40, height: 40, borderRadius: 20, borderWidth: 2, borderColor: "rgba(255,255,255,.65)" },
  selectedSwatch: { borderWidth: 3, borderColor: "#fff", transform: [{ scale: 1.1 }] },
  idleFooter: { minHeight: 82, justifyContent: "center", backgroundColor: "rgba(0,0,0,.48)", paddingHorizontal: 8, paddingBottom: 10 },
  modeBar: { minHeight: 58, flexDirection: "row", alignItems: "center", justifyContent: "space-around", gap: 4 },
  modeButton: { flex: 1, minHeight: 44, borderRadius: 24, alignItems: "center", justifyContent: "center" },
  modeActive: { backgroundColor: "rgba(255,255,255,.16)" },
  modeText: { color: "#fff", fontSize: 14, fontWeight: "600" },
  recordButton: { width: 58, height: 58, borderRadius: 29, backgroundColor: "#f9fbfc", alignItems: "center", justifyContent: "center", marginLeft: 7 },
  recordButtonGesture: { touchAction: "none", userSelect: "none" } as any,
  recordButtonLocked: { backgroundColor: "#cfeedd" },
  gestureHint: { color: "rgba(255,255,255,.82)", textAlign: "center", fontSize: 11, marginTop: -2, paddingBottom: 8 },
  startingHint: { color: "#fff", textAlign: "center", fontSize: 11, marginTop: -2, paddingBottom: 8 },
  recordingFooter: { minHeight: 102, justifyContent: "center", backgroundColor: "rgba(0,0,0,.48)", paddingHorizontal: 14, paddingBottom: 10, gap: 8 },
  lockedHint: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, paddingTop: 4 },
  lockedText: { color: "#dff6e8", fontSize: 11, fontWeight: "700" },
  recordingActions: { minHeight: 58, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  cancelButton: { width: 48, height: 48, borderRadius: 24, backgroundColor: "#b61c48", alignItems: "center", justifyContent: "center" },
  pauseButton: { flex: 1, height: 48, borderRadius: 24, backgroundColor: "rgba(255,255,255,.17)", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 9 },
  pauseText: { color: "#fff", fontSize: 14, fontWeight: "700" },
  finishButton: { width: 56, height: 56, borderRadius: 28, backgroundColor: "#20c66a", alignItems: "center", justifyContent: "center" },
  reviewFooter: { minHeight: 82, flexDirection: "row", alignItems: "center", justifyContent: "space-between", backgroundColor: "rgba(0,0,0,.48)", paddingHorizontal: 12, paddingBottom: 10 },
  statusPrivacyPill: { minHeight: 38, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 12, borderRadius: 22, backgroundColor: "rgba(0,0,0,.25)" },
  statusPrivacyText: { color: "#fff", fontSize: 14, fontWeight: "600" },
  publishButton: { width: 58, height: 58, borderRadius: 29, alignItems: "center", justifyContent: "center", backgroundColor: "#21c66a" },
  disabled: { opacity: 0.55 },
});
