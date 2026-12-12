import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { chatVisual } from "./chatVisualTokens";

export type StatusTextStyle = {
  background: string;
  font: "classic" | "serif" | "mono";
};

type Mode = "video" | "photo" | "message" | "voice";

type Props = {
  visible: boolean;
  initialText?: string;
  publishing?: boolean;
  voiceRecording?: boolean;
  voiceSeconds?: number;
  error?: string;
  onBack: () => void;
  onPublish: (text: string, style: StatusTextStyle) => void;
  onMediaMode: (mode: Exclude<Mode, "message">) => void;
};

const BACKGROUNDS = [
  "#f4b42d",
  "#209fc4",
  "#3ba8df",
  "#4778db",
  "#29a990",
  "#4ebc69",
  "#82a63d",
  "#8b58b5",
  "#dc6272",
  "#d86b38",
  "#111820",
  "#273849",
];

const FONT_STYLES: StatusTextStyle["font"][] = ["classic", "serif", "mono"];

export default function StatusTextEditor({
  visible,
  initialText = "",
  publishing = false,
  voiceRecording = false,
  voiceSeconds = 0,
  error = "",
  onBack,
  onPublish,
  onMediaMode,
}: Props) {
  const { width, height } = useWindowDimensions();
  const [text, setText] = useState(initialText);
  const [backgroundIndex, setBackgroundIndex] = useState(0);
  const [fontIndex, setFontIndex] = useState(0);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    if (visible) {
      setText(initialText);
      setBackgroundIndex(0);
      setFontIndex(0);
      setPaletteOpen(false);
    }
  }, [visible, initialText]);

  const background = BACKGROUNDS[backgroundIndex];
  const font = FONT_STYLES[fontIndex];
  const textFontFamily = font === "serif" ? "serif" : font === "mono" ? "monospace" : undefined;
  const canPublish = !!text.trim() && !publishing;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onBack}>
      <View style={[styles.root, { backgroundColor: background, minHeight: height, width }]} testID="status-text-editor">
        <View style={styles.topBar}>
          <TouchableOpacity
            onPress={() => {
              Keyboard.dismiss();
              onBack();
            }}
            style={styles.circleButton}
            accessibilityRole="button"
            accessibilityLabel="Retourner aux options de statut"
            testID="status-text-back"
          >
            <Ionicons name="close" size={25} color="#fff" />
          </TouchableOpacity>
          <View style={styles.topSpacer} />
          {voiceRecording && (
            <View style={styles.recordingBadge} testID="status-text-voice-recording">
              <View style={styles.recordingDot} />
              <Text style={styles.recordingTime}>{voiceSeconds}s</Text>
            </View>
          )}
          <TouchableOpacity
            onPress={() => setFontIndex(index => (index + 1) % FONT_STYLES.length)}
            style={styles.circleButton}
            accessibilityRole="button"
            accessibilityLabel="Changer le style du texte"
            testID="status-text-font"
          >
            <Text style={[styles.aa, font === "serif" && styles.aaSerif, font === "mono" && styles.aaMono]}>Aa</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setPaletteOpen(open => !open)}
            style={styles.circleButton}
            accessibilityRole="button"
            accessibilityLabel="Changer la couleur de fond"
            testID="status-text-background"
          >
            <Ionicons name="color-palette-outline" size={22} color="#fff" />
          </TouchableOpacity>
        </View>

        <View style={styles.textArea}>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder="Écrivez un statut"
            placeholderTextColor="rgba(255,255,255,.42)"
            multiline
            maxLength={800}
            autoFocus={false}
            textAlign="center"
            style={[styles.input, { fontFamily: textFontFamily }]}
            testID="status-text-input-fullscreen"
          />
        </View>

        {!!error && <Text style={styles.error} accessibilityRole="alert">{error}</Text>}

        {paletteOpen && (
          <View style={styles.paletteWrap}>
            <View style={styles.palettePanel}>
              {BACKGROUNDS.map((color, index) => (
                <TouchableOpacity
                  key={color}
                  onPress={() => {
                    setBackgroundIndex(index);
                    setPaletteOpen(false);
                  }}
                  style={[
                    styles.swatch,
                    { backgroundColor: color },
                    index === backgroundIndex && styles.swatchSelected,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={`Choisir le fond ${index + 1}`}
                  testID={`status-text-color-${index}`}
                />
              ))}
            </View>
          </View>
        )}

        <View style={styles.bottomBar}>
          {(["video", "photo", "message", "voice"] as const).map(mode => {
            const labels = { video: "Vidéo", photo: "Photo", message: "Message", voice: "Vocal" };
            const icons = { video: "videocam-outline", photo: "image-outline", message: "text-outline", voice: "mic-outline" } as const;
            return (
              <TouchableOpacity
                key={mode}
                onPress={() => mode === "message" ? undefined : onMediaMode(mode)}
                style={[styles.modeButton, mode === "message" && styles.modeButtonActive, mode === "voice" && voiceRecording && styles.recordingMode]}
                accessibilityRole="button"
                accessibilityLabel={labels[mode]}
                testID={`status-text-mode-${mode}`}
              >
                {mode !== "message" && <Ionicons name={mode === "voice" && voiceRecording ? "stop" : icons[mode]} size={16} color="#fff" />}
                <Text style={styles.modeLabel}>{mode === "voice" && voiceRecording ? "Arrêter" : labels[mode]}</Text>
              </TouchableOpacity>
            );
          })}
          <TouchableOpacity
            onPress={() => onPublish(text.trim(), { background, font })}
            disabled={!canPublish}
            style={[styles.publishButton, !canPublish && styles.publishButtonDisabled]}
            accessibilityRole="button"
            testID="status-text-publish"
          >
            {publishing
              ? <ActivityIndicator color="#fff" size="small" />
              : <Ionicons name="send" size={19} color="#fff" />}
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: "space-between",
    backgroundColor: "#f4b42d",
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingTop: 22,
    paddingHorizontal: 16,
    minHeight: 86,
  },
  circleButton: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: "rgba(0,0,0,.36)",
    alignItems: "center",
    justifyContent: "center",
  },
  topSpacer: {
    flex: 1,
  },
  recordingBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 16,
    backgroundColor: "rgba(0,0,0,.42)",
  },
  recordingDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: "#ff4858",
  },
  recordingTime: {
    color: "#fff",
    fontSize: 12,
    fontWeight: "800",
  },
  aa: {
    color: "#fff",
    fontSize: 18,
    fontWeight: "800",
  },
  aaSerif: {
    fontFamily: "serif",
  },
  aaMono: {
    fontFamily: "monospace",
    fontSize: 16,
  },
  textArea: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 28,
  },
  input: {
    maxHeight: "75%",
    minHeight: 100,
    color: "#fff",
    fontSize: 30,
    lineHeight: 39,
    fontWeight: "500",
    textAlignVertical: "center",
    padding: 6,
    outlineStyle: "none" as any,
  },
  paletteWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 78,
    alignItems: "center",
    zIndex: 5,
  },
  palettePanel: {
    maxWidth: "100%",
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderRadius: 20,
    backgroundColor: "rgba(20,25,30,.78)",
  },
  swatch: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 2,
    borderColor: "rgba(255,255,255,.65)",
  },
  swatchSelected: {
    borderWidth: 3,
    borderColor: "#fff",
    transform: [{ scale: 1.1 }],
  },
  bottomBar: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
    paddingHorizontal: 8,
    paddingBottom: 10,
    backgroundColor: "rgba(0,0,0,.48)",
  },
  modeButton: {
    flex: 1,
    height: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderRadius: 22,
  },
  modeButtonActive: {
    backgroundColor: "rgba(255,255,255,.16)",
  },
  recordingMode: {
    backgroundColor: "rgba(216,50,67,.62)",
  },
  modeLabel: {
    color: "#fff",
    fontSize: 14,
    fontWeight: "600",
  },
  publishButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: chatVisual.brand,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 3,
  },
  publishButtonDisabled: {
    opacity: 0.35,
  },
  error: {
    alignSelf: "center",
    maxWidth: "90%",
    color: "#fff",
    backgroundColor: "rgba(100,12,23,.82)",
    fontSize: 12,
    lineHeight: 17,
    textAlign: "center",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 12,
    marginBottom: 6,
  },
});
