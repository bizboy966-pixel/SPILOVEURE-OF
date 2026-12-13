import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { chatVisual } from "./chatVisualTokens";

export type StatusMusicDisplay = "lyrics" | "vinyl" | "title";

export type StatusMusicSelection = {
  file: File;
  title: string;
  artist: string;
  lyrics: string;
  display: StatusMusicDisplay;
  startSeconds: number;
  durationSeconds: number;
};

type Props = {
  visible: boolean;
  onClose: () => void;
  onPublish: (selection: StatusMusicSelection) => Promise<void>;
};

const displayOptions: Array<{ value: StatusMusicDisplay; label: string; icon: "text-outline" | "disc-outline" | "musical-note" }> = [
  { value: "lyrics", label: "Paroles", icon: "text-outline" },
  { value: "vinyl", label: "Vinyle", icon: "disc-outline" },
  { value: "title", label: "Titre", icon: "musical-note" },
];
const durations = [10, 15, 20, 25, 30];

export default function StatusMusicComposer({ visible, onClose, onPublish }: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const audioHostRef = useRef<View | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [lyrics, setLyrics] = useState("");
  const [display, setDisplay] = useState<StatusMusicDisplay>("vinyl");
  const [durationSeconds, setDurationSeconds] = useState(15);
  const [startSeconds, setStartSeconds] = useState(0);
  const [sourceDuration, setSourceDuration] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!visible) {
      setFiles([]);
      setSelected(null);
      setQuery("");
      setError("");
      setBusy(false);
    }
  }, [visible]);

  useEffect(() => {
    const host = audioHostRef.current as unknown as HTMLElement | null;
    if (!visible || !selected || Platform.OS !== "web" || !host) {
      host?.replaceChildren();
      return;
    }
    const url = URL.createObjectURL(selected);
    const audio = document.createElement("audio");
    audio.src = url;
    audio.controls = true;
    audio.preload = "metadata";
    audio.style.width = "100%";
    audio.onloadedmetadata = () => {
      const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
      setSourceDuration(duration);
      setStartSeconds(current => Math.min(current, Math.max(0, duration - durationSeconds)));
    };
    audio.onerror = () => setError("Ce fichier audio ne peut pas être lu dans ce navigateur.");
    host.replaceChildren(audio);
    return () => {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      audio.onloadedmetadata = null;
      audio.onerror = null;
      host.replaceChildren();
      URL.revokeObjectURL(url);
    };
  }, [visible, selected]);

  useEffect(() => {
    if (!sourceDuration) return;
    setStartSeconds(value => Math.min(value, Math.max(0, sourceDuration - durationSeconds)));
  }, [durationSeconds, sourceDuration]);

  const filteredFiles = useMemo(() => files.filter(file =>
    `${file.name} ${file.type}`.toLowerCase().includes(query.toLowerCase().trim()),
  ), [files, query]);

  const chooseFiles = () => {
    if (Platform.OS !== "web" || typeof document === "undefined") {
      setError("La sélection de fichiers audio est disponible depuis la version web.");
      return;
    }
    inputRef.current?.click();
  };

  const setTrack = (file: File) => {
    setSelected(file);
    const baseName = file.name.replace(/\.[^.]+$/, "");
    setTitle(baseName);
    setArtist("");
    setLyrics("");
    setSourceDuration(0);
    setStartSeconds(0);
    setError("");
  };

  const publish = async () => {
    if (!selected) {
      setError("Choisissez d’abord un fichier audio.");
      return;
    }
    if (sourceDuration < 1) {
      setError("Attendez la lecture des informations du fichier audio.");
      return;
    }
    const actualDuration = Math.min(durationSeconds, sourceDuration - startSeconds);
    if (actualDuration < 10) {
      setError("Le fichier doit contenir au moins 10 secondes après le début choisi.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onPublish({
        file: selected,
        title: title.trim() || selected.name.replace(/\.[^.]+$/, ""),
        artist: artist.trim(),
        lyrics: lyrics.trim(),
        display,
        startSeconds,
        durationSeconds: Math.min(30, Math.max(10, Math.round(actualDuration))),
      });
    } catch (e: any) {
      setError(e?.message || "Publication du statut musical impossible.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet} testID="status-music-composer">
          <View style={styles.handle} />
          <View style={styles.header}>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn} accessibilityLabel="Retourner aux options de statut">
              <Ionicons name="close" size={23} color={chatVisual.brand} />
            </TouchableOpacity>
            <Text style={styles.headerTitle}>Ajouter une musique</Text>
            <TouchableOpacity
              onPress={publish}
              disabled={!selected || busy}
              style={[styles.doneButton, (!selected || busy) && styles.disabled]}
              accessibilityRole="button"
              testID="status-music-publish"
            >
              {busy ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.doneText}>Terminé</Text>}
            </TouchableOpacity>
          </View>

          <View style={styles.search}>
            <Ionicons name="search" size={20} color={chatVisual.brand} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Rechercher un titre ou un artiste"
              placeholderTextColor="#8290a0"
              style={styles.searchInput}
              testID="status-music-search"
            />
          </View>
          <Text style={styles.sourceHint}>Recherche dans les fichiers audio que tu choisis sur ton appareil.</Text>
          <View style={styles.sourceRow}>
            <TouchableOpacity style={styles.sourceButton} onPress={chooseFiles} testID="status-music-browse">
              <Ionicons name="folder-open-outline" size={18} color={chatVisual.brand} />
              <Text style={styles.sourceButtonText}>Choisir des fichiers audio</Text>
            </TouchableOpacity>
            {Platform.OS === "web" && (
              <input
                ref={node => { inputRef.current = node; }}
                type="file"
                accept="audio/*"
                multiple
                hidden
                onChange={event => {
                  const selectedFiles = Array.from(event.currentTarget.files || []);
                  if (selectedFiles.length) {
                    setFiles(previous => {
                      const known = new Set(previous.map(file => `${file.name}:${file.size}`));
                      const next = [...selectedFiles.filter(file => !known.has(`${file.name}:${file.size}`)), ...previous];
                      return next.slice(0, 30);
                    });
                    setTrack(selectedFiles[0]);
                  }
                  event.currentTarget.value = "";
                }}
              />
            )}
          </View>

          <ScrollView style={styles.trackList} contentContainerStyle={styles.trackListContent}>
            {filteredFiles.map((file, index) => (
              <TouchableOpacity
                key={`${file.name}-${file.size}-${index}`}
                onPress={() => setTrack(file)}
                style={[styles.trackRow, selected === file && styles.trackRowActive]}
                testID={`status-music-track-${index}`}
              >
                <View style={styles.trackArtwork}>
                  <Ionicons name="musical-notes" size={20} color={chatVisual.brand} />
                </View>
                <View style={styles.trackCopy}>
                  <Text style={styles.trackTitle} numberOfLines={1}>{file.name.replace(/\.[^.]+$/, "")}</Text>
                  <Text style={styles.trackArtist} numberOfLines={1}>Fichier local · {Math.max(1, Math.round(file.size / 1024))} Ko</Text>
                </View>
                {selected === file && <Ionicons name="checkmark-circle" size={22} color={chatVisual.brand} />}
              </TouchableOpacity>
            ))}
            {filteredFiles.length === 0 && (
              <View style={styles.empty}>
                <Ionicons name="musical-notes-outline" size={30} color="#7f8b9b" />
                <Text style={styles.emptyTitle}>{files.length ? "Aucun résultat" : "Aucun fichier audio choisi"}</Text>
                <Text style={styles.emptyText}>{files.length ? "Essaie un autre titre ou artiste." : "Choisis un ou plusieurs fichiers audio pour les rechercher ici."}</Text>
              </View>
            )}
          </ScrollView>

          {selected && (
            <ScrollView style={styles.editPanel} contentContainerStyle={styles.editPanelContent} keyboardShouldPersistTaps="handled">
              <View ref={audioHostRef} style={styles.audioHost} />
              <View style={styles.metadataRow}>
                <TextInput value={title} onChangeText={setTitle} placeholder="Titre" placeholderTextColor="#8794a4" style={styles.metadataInput} />
                <TextInput value={artist} onChangeText={setArtist} placeholder="Artiste" placeholderTextColor="#8794a4" style={styles.metadataInput} />
              </View>
              {display === "lyrics" && (
                <TextInput
                  value={lyrics}
                  onChangeText={setLyrics}
                  placeholder="Ajouter les paroles à afficher…"
                  placeholderTextColor="#8794a4"
                  multiline
                  maxLength={400}
                  style={styles.lyricsInput}
                  testID="status-music-lyrics"
                />
              )}
              <Text style={styles.sectionTitle}>Durée de l’extrait</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.durationRow}>
                {durations.map(seconds => (
                  <TouchableOpacity
                    key={seconds}
                    onPress={() => setDurationSeconds(seconds)}
                    style={[styles.durationChip, durationSeconds === seconds && styles.durationChipActive]}
                    testID={`status-music-duration-${seconds}`}
                  >
                    <Text style={[styles.durationText, durationSeconds === seconds && styles.durationTextActive]}>{seconds} s</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              <View style={styles.clipRow}>
                <Text style={styles.sectionTitle}>Début de l’extrait</Text>
                <View style={styles.clipControl}>
                  <TouchableOpacity
                    onPress={() => setStartSeconds(value => Math.max(0, value - 1))}
                    style={styles.clipStep}
                    accessibilityLabel="Reculer le début de l’extrait d’une seconde"
                  >
                    <Ionicons name="remove" size={18} color={chatVisual.brand} />
                  </TouchableOpacity>
                  <Text style={styles.clipTime}>{Math.floor(startSeconds)} s / {Math.floor(sourceDuration)} s</Text>
                  <TouchableOpacity
                    onPress={() => setStartSeconds(value => Math.min(Math.max(0, sourceDuration - durationSeconds), value + 1))}
                    style={styles.clipStep}
                    accessibilityLabel="Avancer le début de l’extrait d’une seconde"
                  >
                    <Ionicons name="add" size={18} color={chatVisual.brand} />
                  </TouchableOpacity>
                </View>
              </View>
              <Text style={styles.sectionTitle}>Présentation sur le statut</Text>
              <View style={styles.displayRow}>
                {displayOptions.map(option => (
                  <TouchableOpacity
                    key={option.value}
                    onPress={() => setDisplay(option.value)}
                    style={[styles.displayOption, display === option.value && styles.displayOptionActive]}
                    testID={`status-music-display-${option.value}`}
                  >
                    <Ionicons name={option.icon} size={18} color={display === option.value ? "#fff" : "#64748b"} />
                    <Text style={[styles.displayLabel, display === option.value && styles.displayLabelActive]}>{option.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </ScrollView>
          )}
          {!!error && <Text style={styles.error} accessibilityRole="alert">{error}</Text>}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(15,31,52,.46)", justifyContent: "flex-end", alignItems: "center" },
  sheet: { width: "100%", maxWidth: 620, height: "96%", backgroundColor: chatVisual.surface, borderTopLeftRadius: 26, borderTopRightRadius: 26, overflow: "hidden", paddingBottom: 8 },
  handle: { alignSelf: "center", width: 38, height: 4, borderRadius: 2, backgroundColor: "#cbd5e1", marginTop: 10, marginBottom: 8 },
  header: { height: 54, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12 },
  closeBtn: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
  headerTitle: { flex: 1, color: "#17304f", fontSize: 18, fontWeight: "700", marginLeft: 6 },
  doneButton: { minWidth: 78, height: 38, borderRadius: 20, backgroundColor: chatVisual.brand, alignItems: "center", justifyContent: "center", paddingHorizontal: 14 },
  doneText: { color: "#fff", fontSize: 14, fontWeight: "700" },
  disabled: { opacity: 0.4 },
  search: { flexDirection: "row", alignItems: "center", gap: 10, height: 50, backgroundColor: chatVisual.surfaceSoft, borderWidth: 1, borderColor: chatVisual.border, borderRadius: 16, marginHorizontal: 16, paddingHorizontal: 16 },
  searchInput: { flex: 1, color: "#24364b", fontSize: 15, outlineStyle: "none" as any },
  sourceHint: { color: "#68778b", fontSize: 11, marginTop: 7, marginHorizontal: 20 },
  sourceRow: { paddingHorizontal: 16, paddingTop: 8 },
  sourceButton: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 13, paddingVertical: 9, borderRadius: 18, backgroundColor: "#eaf2ff" },
  sourceButtonText: { color: "#234163", fontSize: 12, fontWeight: "700" },
  trackList: { flex: 1, minHeight: 100, marginTop: 8 },
  trackListContent: { paddingHorizontal: 16, paddingBottom: 8 },
  trackRow: { minHeight: 62, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 8, borderRadius: 12 },
  trackRowActive: { backgroundColor: "#edf4ff" },
  trackArtwork: { width: 44, height: 44, borderRadius: 8, backgroundColor: "#eaf2ff", alignItems: "center", justifyContent: "center" },
  trackCopy: { flex: 1, minWidth: 0 },
  trackTitle: { color: "#25364b", fontSize: 14, fontWeight: "600" },
  trackArtist: { color: "#718096", fontSize: 11, marginTop: 3 },
  empty: { alignItems: "center", justifyContent: "center", padding: 26, gap: 8 },
  emptyTitle: { color: "#25364b", fontSize: 15, fontWeight: "700" },
  emptyText: { color: "#718096", fontSize: 12, textAlign: "center", lineHeight: 18 },
  editPanel: { maxHeight: "48%", borderTopWidth: 1, borderTopColor: "#e5ebf2" },
  editPanelContent: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 12 },
  audioHost: { minHeight: 42, justifyContent: "center" },
  metadataRow: { flexDirection: "row", gap: 8, marginTop: 9 },
  metadataInput: { flex: 1, height: 40, borderRadius: 10, backgroundColor: "#f2f6fc", paddingHorizontal: 11, color: "#24364b", fontSize: 13, outlineStyle: "none" as any },
  lyricsInput: { minHeight: 58, borderRadius: 10, backgroundColor: "#f2f6fc", paddingHorizontal: 11, paddingVertical: 8, marginTop: 8, color: "#24364b", fontSize: 13, outlineStyle: "none" as any },
  sectionTitle: { color: "#25364b", fontSize: 12, fontWeight: "700", marginTop: 12 },
  durationRow: { gap: 8, paddingTop: 8, paddingBottom: 2 },
  durationChip: { minWidth: 54, height: 32, borderRadius: 16, backgroundColor: "#f1f5f9", alignItems: "center", justifyContent: "center" },
  durationChipActive: { backgroundColor: chatVisual.brand },
  durationText: { color: "#58677b", fontSize: 12, fontWeight: "700" },
  durationTextActive: { color: "#fff" },
  clipRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  clipControl: { flexDirection: "row", alignItems: "center", gap: 9, marginTop: 8 },
  clipStep: { width: 30, height: 30, borderRadius: 15, backgroundColor: "#eaf2ff", alignItems: "center", justifyContent: "center" },
  clipTime: { color: "#475569", fontSize: 12, minWidth: 75, textAlign: "center" },
  displayRow: { flexDirection: "row", gap: 8, marginTop: 8 },
  displayOption: { flex: 1, minHeight: 48, borderRadius: 12, backgroundColor: "#f1f5f9", alignItems: "center", justifyContent: "center", gap: 3 },
  displayOptionActive: { backgroundColor: chatVisual.brand },
  displayLabel: { color: "#58677b", fontSize: 11, fontWeight: "700" },
  displayLabelActive: { color: "#fff" },
  error: { color: "#b42318", fontSize: 12, textAlign: "center", paddingHorizontal: 16, paddingVertical: 7 },
});
