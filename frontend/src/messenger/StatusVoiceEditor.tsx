import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";

type Props = {
  visible: boolean;
  avatarUrl?: string;
  background: string;
  recording: boolean;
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
  onDelete,
  onTogglePlay,
  onPublish,
  onPhoto,
  onText,
}: Props) {
  const { height } = useWindowDimensions();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [cancelArmed, setCancelArmed] = useState(false);
  const [elapsedTouchX, setElapsedTouchX] = useState(0);
  const touchActive = useRef(false);
  const cancelRef = useRef(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const togglePlayRef = useRef(onTogglePlay);
  togglePlayRef.current = onTogglePlay;
  const hasRecording = !!audioUrl;

  useEffect(() => {
    if (!visible) {
      setPaletteOpen(false);
      setCancelArmed(false);
    }
  }, [visible]);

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

  const startTouch = (event: any) => {
    if (recording || hasRecording || publishing) return;
    const x = Number(event?.nativeEvent?.pageX ?? event?.nativeEvent?.clientX ?? 0);
    setElapsedTouchX(x);
    touchActive.current = true;
    cancelRef.current = false;
    setCancelArmed(false);
    onStart();
  };

  const moveTouch = (event: any) => {
    if (!touchActive.current) return;
    const touch = event?.nativeEvent?.touches?.[0] || event?.nativeEvent?.changedTouches?.[0];
    const x = Number(touch?.pageX ?? touch?.clientX ?? event?.nativeEvent?.pageX ?? event?.nativeEvent?.clientX);
    if (!Number.isFinite(x)) return;
    const shouldCancel = elapsedTouchX - x >= 84;
    cancelRef.current = shouldCancel;
    setCancelArmed(shouldCancel);
  };

  const finishTouch = (forceCancel = false) => {
    if (!touchActive.current) return;
    touchActive.current = false;
    onFinish(forceCancel || cancelRef.current);
    cancelRef.current = false;
    setCancelArmed(false);
  };

  const visibleWaveform = waveform.length ? waveform : EMPTY_WAVEFORM;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View
        style={[styles.root, { backgroundColor: background, minHeight: height }]}
        testID="status-voice-editor"
        onTouchMove={moveTouch}
        onTouchEnd={() => finishTouch()}
        onTouchCancel={() => finishTouch(true)}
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
            <View style={styles.cancelHint}>
              <Ionicons name="arrow-back" size={19} color={cancelArmed ? "#fff" : "rgba(255,255,255,.75)"} />
              <Text style={[styles.cancelText, cancelArmed && styles.cancelTextActive]}>
                {cancelArmed ? "Relâchez pour annuler" : "Faire glisser pour annuler"}
              </Text>
            </View>
            <Pressable
              style={[styles.recordButton, styles.recordButtonActive, cancelArmed && styles.recordButtonCancel]}
              accessibilityRole="button"
              accessibilityLabel="Enregistrement en cours, relâchez pour arrêter"
              testID="status-voice-hold-button"
            >
              <Ionicons name="mic" size={31} color="#111820" />
            </Pressable>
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
              <Pressable
                onTouchStart={startTouch}
                style={styles.recordButton}
                accessibilityRole="button"
                accessibilityLabel="Maintenir pour enregistrer un vocal"
                testID="status-voice-hold-button"
              >
                <Ionicons name="mic" size={27} color="#111820" />
              </Pressable>
            </View>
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
  recordButtonActive: { width: 68, height: 68, borderRadius: 34, elevation: 4 },
  recordButtonCancel: { backgroundColor: "#f04c54" },
  recordingFooter: { minHeight: 82, flexDirection: "row", alignItems: "center", justifyContent: "space-between", backgroundColor: "rgba(0,0,0,.48)", paddingHorizontal: 14, paddingBottom: 10 },
  cancelHint: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10 },
  cancelText: { color: "rgba(255,255,255,.82)", fontSize: 14, fontWeight: "600" },
  cancelTextActive: { color: "#fff", fontWeight: "800" },
  reviewFooter: { minHeight: 82, flexDirection: "row", alignItems: "center", justifyContent: "space-between", backgroundColor: "rgba(0,0,0,.48)", paddingHorizontal: 12, paddingBottom: 10 },
  statusPrivacyPill: { minHeight: 38, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 12, borderRadius: 22, backgroundColor: "rgba(0,0,0,.25)" },
  statusPrivacyText: { color: "#fff", fontSize: 14, fontWeight: "600" },
  publishButton: { width: 58, height: 58, borderRadius: 29, alignItems: "center", justifyContent: "center", backgroundColor: "#21c66a" },
  disabled: { opacity: 0.55 },
});
