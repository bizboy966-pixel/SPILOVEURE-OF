import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { chatVisual } from "./chatVisualTokens";
import {
  createStatusComposition,
  layoutCell,
  type StatusCompositionLayout,
} from "./statusMediaTools";

type Focus = { x: number; y: number; zoom: number };

type Props = {
  visible: boolean;
  files: File[];
  busy?: boolean;
  onClose: () => void;
  onChoosePhotos: () => void;
  onPublish: (file: File) => Promise<void>;
};

const layouts: Array<{ key: StatusCompositionLayout; label: string }> = [
  { key: "single", label: "Plein écran" },
  { key: "side-by-side", label: "Côte à côte" },
  { key: "top-bottom", label: "Haut / bas" },
  { key: "large-left", label: "Grande gauche" },
  { key: "large-right", label: "Grande droite" },
  { key: "grid", label: "Grille" },
];

export default function StatusCompositionComposer({
  visible,
  files,
  busy = false,
  onClose,
  onChoosePhotos,
  onPublish,
}: Props) {
  const [step, setStep] = useState<"select" | "edit">("select");
  const [layout, setLayout] = useState<StatusCompositionLayout>("grid");
  const [activePhoto, setActivePhoto] = useState(0);
  const [focus, setFocus] = useState<Focus[]>([]);
  const [thumbUrls, setThumbUrls] = useState<string[]>([]);
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewBusy, setPreviewBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!visible) {
      setStep("select");
      setLayout("grid");
      setActivePhoto(0);
      setFocus([]);
      setError("");
    }
  }, [visible]);

  useEffect(() => {
    const urls = files.map(file => URL.createObjectURL(file));
    setThumbUrls(urls);
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, [files]);

  useEffect(() => {
    setFocus(previous => files.slice(0, 6).map((_, index) => previous[index] || { x: 0.5, y: 0.5, zoom: 1 }));
    setActivePhoto(index => Math.min(index, Math.max(0, files.length - 1)));
  }, [files]);

  useEffect(() => {
    if (!visible || step !== "edit" || !files.length) return;
    let alive = true;
    let nextUrl = "";
    setPreviewBusy(true);
    void createStatusComposition(files.slice(0, 6), layout, focus).then(file => {
      if (!alive) return;
      nextUrl = URL.createObjectURL(file);
      setPreviewUrl(previous => {
        if (previous) URL.revokeObjectURL(previous);
        return nextUrl;
      });
      setError("");
    }).catch((reason: any) => {
      if (alive) setError(reason?.message || "Impossible de créer l’aperçu de la composition.");
    }).finally(() => {
      if (alive) setPreviewBusy(false);
    });
    return () => {
      alive = false;
      if (nextUrl) URL.revokeObjectURL(nextUrl);
    };
  }, [visible, step, files, layout, focus]);

  const canContinue = files.length > 0 && files.length <= 6;
  const updateFocus = (patch: Partial<Focus>) => {
    setFocus(previous => previous.map((item, index) =>
      index === activePhoto ? { ...item, ...patch } : item,
    ));
  };
  const currentFocus = focus[activePhoto] || { x: 0.5, y: 0.5, zoom: 1 };
  const cellPreviews = useMemo(() => files.slice(0, 6).map((file, index) => ({
    file,
    cell: layoutCell(layout, index, Math.min(files.length, 6)),
    index,
  })), [files, layout]);

  const publish = async () => {
    if (!previewUrl || previewBusy) return;
    setError("");
    try {
      const result = await createStatusComposition(files.slice(0, 6), layout, focus);
      await onPublish(result);
    } catch (reason: any) {
      setError(reason?.message || "Publication de la composition impossible.");
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet} testID="status-composition-composer">
          <View style={styles.handle} />
          <View style={styles.header}>
            <TouchableOpacity
              onPress={() => step === "edit" ? setStep("select") : onClose()}
              style={styles.backBtn}
              accessibilityRole="button"
              accessibilityLabel={step === "edit" ? "Retour à la sélection des photos" : "Fermer la composition"}
              testID="status-composition-back"
            >
              <Ionicons name="close" size={23} color={chatVisual.brand} />
            </TouchableOpacity>
            <Text style={styles.title} numberOfLines={1}>
              {step === "select" ? "Commencer la composition" : "Ajuster la composition"}
            </Text>
            {step === "edit" ? (
              <TouchableOpacity
                onPress={publish}
                disabled={busy || previewBusy || !previewUrl}
                style={[styles.doneButton, (busy || previewBusy || !previewUrl) && styles.disabled]}
                accessibilityRole="button"
                testID="status-composition-publish"
              >
                {busy
                  ? <ActivityIndicator color={chatVisual.brand} size="small" />
                  : <Text style={styles.doneText}>Terminé</Text>}
              </TouchableOpacity>
            ) : <View style={styles.headerSpacer} />}
          </View>

          {step === "select" ? (
            <>
              <Text style={styles.instruction}>Choisissez jusqu’à 6 photos pour votre composition.</Text>
              <TouchableOpacity
                onPress={onChoosePhotos}
                style={styles.chooseButton}
                accessibilityRole="button"
                testID="status-composition-choose-photos"
              >
                <Ionicons name="images-outline" size={20} color="#fff" />
                <Text style={styles.chooseButtonText}>
                  {files.length ? "Ajouter ou remplacer des photos" : "Choisir des photos"}
                </Text>
              </TouchableOpacity>
              <View style={styles.selectedInfo}>
                <Text style={styles.countLabel}>{files.length} / 6 photos sélectionnées</Text>
                <TouchableOpacity onPress={onChoosePhotos} accessibilityLabel="Sélectionner les photos">
                  <Text style={styles.changeLabel}>Modifier</Text>
                </TouchableOpacity>
              </View>
              <ScrollView style={styles.selectGridScroll} contentContainerStyle={styles.selectGrid}>
                {files.slice(0, 6).map((file, index) => (
                  <View key={`${file.name}-${file.size}-${index}`} style={styles.selectedThumb}>
                    {thumbUrls[index] && <Image source={{ uri: thumbUrls[index] }} resizeMode="cover" style={styles.thumbImage} />}
                    <View style={styles.selectedCheck}>
                      <Ionicons name="checkmark" size={13} color="#fff" />
                    </View>
                    <Text style={styles.thumbLabel} numberOfLines={1}>{file.name}</Text>
                  </View>
                ))}
              </ScrollView>
              <TouchableOpacity
                onPress={() => {
                  setStep("edit");
                  setLayout(files.length <= 1 ? "single" : "grid");
                  setActivePhoto(0);
                }}
                disabled={!canContinue}
                style={[styles.continueButton, !canContinue && styles.disabled]}
                testID="status-composition-continue"
              >
                <Text style={styles.continueText}>Continuer</Text>
                <Ionicons name="arrow-forward" size={18} color="#fff" />
              </TouchableOpacity>
            </>
          ) : (
            <>
              <View style={styles.previewWrap}>
                {previewUrl ? (
                  <Image source={{ uri: previewUrl }} resizeMode="contain" style={styles.preview} testID="status-composition-preview" />
                ) : (
                  <View style={styles.previewLoading}>
                    <ActivityIndicator color={chatVisual.brand} />
                    <Text style={styles.previewLoadingText}>Préparation de la composition…</Text>
                  </View>
                )}
                {previewBusy && <View style={styles.previewBusy}><ActivityIndicator color="#fff" /></View>}
              </View>

              <Text style={styles.sectionTitle}>Mise en page</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.layoutRow}>
              {layouts
                .filter(option => option.key !== "single" || files.length <= 1)
                .map(option => (
                  <TouchableOpacity
                    key={option.key}
                    onPress={() => setLayout(option.key)}
                    style={[styles.layoutOption, layout === option.key && styles.layoutOptionActive]}
                    testID={`status-composition-layout-${option.key}`}
                  >
                    <View style={styles.layoutIcon}>
                      {Array.from({ length: Math.min(files.length || 1, option.key === "grid" ? 4 : option.key === "single" ? 1 : 2) }, (_, index) => (
                        <View key={index} style={styles.layoutCell} />
                      ))}
                    </View>
                    <Text style={[styles.layoutLabel, layout === option.key && styles.layoutLabelActive]}>{option.label}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>

              {files.length > 1 && (
                <>
                  <Text style={styles.sectionTitle}>Recadrer chaque photo</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.photoRow}>
                    {cellPreviews.map(({ file, index }) => (
                      <TouchableOpacity
                        key={`${file.name}-${index}`}
                        onPress={() => setActivePhoto(index)}
                        style={[styles.photoChip, activePhoto === index && styles.photoChipActive]}
                        testID={`status-composition-photo-${index}`}
                      >
                        {thumbUrls[index] && <Image source={{ uri: thumbUrls[index] }} resizeMode="cover" style={styles.photoChipImage} />}
                        <Text style={styles.photoChipLabel}>{index + 1}</Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                  <View style={styles.cropControls}>
                    <TouchableOpacity onPress={() => updateFocus({ x: Math.max(0.1, currentFocus.x - 0.08) })} style={styles.cropControl} accessibilityLabel="Décaler le cadrage à gauche">
                      <Ionicons name="chevron-back" size={18} color={chatVisual.brand} />
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => updateFocus({ y: Math.max(0.1, currentFocus.y - 0.08) })} style={styles.cropControl} accessibilityLabel="Décaler le cadrage vers le haut">
                      <Ionicons name="chevron-up" size={18} color={chatVisual.brand} />
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => updateFocus({ y: Math.min(0.9, currentFocus.y + 0.08) })} style={styles.cropControl} accessibilityLabel="Décaler le cadrage vers le bas">
                      <Ionicons name="chevron-down" size={18} color={chatVisual.brand} />
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => updateFocus({ x: Math.min(0.9, currentFocus.x + 0.08) })} style={styles.cropControl} accessibilityLabel="Décaler le cadrage à droite">
                      <Ionicons name="chevron-forward" size={18} color={chatVisual.brand} />
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => updateFocus({ zoom: Math.max(1, currentFocus.zoom - 0.15) })} style={styles.cropControl} accessibilityLabel="Dézoomer la photo">
                      <Ionicons name="remove" size={18} color={chatVisual.brand} />
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => updateFocus({ zoom: Math.min(2.5, currentFocus.zoom + 0.15) })} style={styles.cropControl} accessibilityLabel="Zoomer la photo">
                      <Ionicons name="add" size={18} color={chatVisual.brand} />
                    </TouchableOpacity>
                  </View>
                </>
              )}
            </>
          )}

          {!!error && <Text style={styles.error} accessibilityRole="alert">{error}</Text>}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "flex-end", alignItems: "center", backgroundColor: "rgba(15,31,52,.46)" },
  sheet: { width: "100%", maxWidth: 620, height: "96%", backgroundColor: chatVisual.surface, borderTopLeftRadius: 26, borderTopRightRadius: 26, overflow: "hidden", paddingBottom: 10 },
  handle: { alignSelf: "center", width: 38, height: 4, borderRadius: 2, backgroundColor: "#cbd5e1", marginTop: 10, marginBottom: 8 },
  header: { minHeight: 54, flexDirection: "row", alignItems: "center", paddingHorizontal: 12 },
  backBtn: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
  title: { flex: 1, color: "#17304f", fontSize: 17, fontWeight: "700", marginLeft: 5 },
  headerSpacer: { width: 18 },
  doneButton: { height: 38, minWidth: 78, borderRadius: 20, paddingHorizontal: 14, backgroundColor: chatVisual.brand, alignItems: "center", justifyContent: "center" },
  doneText: { color: "#fff", fontSize: 14, fontWeight: "700" },
  disabled: { opacity: 0.45 },
  instruction: { color: "#334155", fontSize: 15, lineHeight: 22, textAlign: "center", paddingHorizontal: 30, marginTop: 14, marginBottom: 16 },
  chooseButton: { alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: chatVisual.brand, borderRadius: 20, paddingHorizontal: 16, paddingVertical: 10 },
  chooseButtonText: { color: "#fff", fontSize: 13, fontWeight: "700" },
  selectedInfo: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, marginTop: 16, marginBottom: 8 },
  countLabel: { color: "#64748b", fontSize: 12 },
  changeLabel: { color: chatVisual.brand, fontSize: 12, fontWeight: "700" },
  selectGridScroll: { flex: 1 },
  selectGrid: { flexDirection: "row", flexWrap: "wrap", gap: 3, paddingBottom: 12 },
  selectedThumb: { width: "32.9%", height: 164, backgroundColor: "#f1f5f9", position: "relative" },
  thumbImage: { width: "100%", height: "100%" },
  selectedCheck: { position: "absolute", top: 8, right: 8, width: 22, height: 22, borderRadius: 11, backgroundColor: chatVisual.brand, alignItems: "center", justifyContent: "center" },
  thumbLabel: { position: "absolute", left: 5, right: 5, bottom: 5, color: "#fff", fontSize: 10, textShadowColor: "#000", textShadowRadius: 5 },
  continueButton: { marginHorizontal: 16, marginTop: 8, height: 48, borderRadius: 24, backgroundColor: chatVisual.brand, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  continueText: { color: "#fff", fontSize: 15, fontWeight: "800" },
  previewWrap: { flex: 1, minHeight: 180, marginHorizontal: 14, marginTop: 4, marginBottom: 12, backgroundColor: "#f5f8fc", borderRadius: 13, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  preview: { width: "100%", height: "100%" },
  previewLoading: { alignItems: "center", gap: 9 },
  previewLoadingText: { color: "#64748b", fontSize: 12 },
  previewBusy: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(0,0,0,.28)", alignItems: "center", justifyContent: "center" },
  sectionTitle: { color: "#25364b", fontSize: 12, fontWeight: "700", paddingHorizontal: 16, marginTop: 4 },
  layoutRow: { gap: 8, paddingHorizontal: 14, paddingVertical: 8 },
  layoutOption: { minWidth: 84, alignItems: "center", gap: 5, padding: 7, borderRadius: 12, backgroundColor: "#f1f5f9" },
  layoutOptionActive: { backgroundColor: "#eaf2ff", borderWidth: 1, borderColor: chatVisual.brand },
  layoutIcon: { width: 36, height: 36, flexDirection: "row", flexWrap: "wrap", gap: 2, padding: 2 },
  layoutCell: { flex: 1, minWidth: 12, minHeight: 12, backgroundColor: "#8bb7f4", borderRadius: 2 },
  layoutLabel: { color: "#58677b", fontSize: 10, fontWeight: "600" },
  layoutLabelActive: { color: chatVisual.brand, fontWeight: "800" },
  photoRow: { gap: 8, paddingHorizontal: 14, paddingTop: 7, paddingBottom: 6 },
  photoChip: { width: 48, height: 48, borderRadius: 8, overflow: "hidden", position: "relative", borderWidth: 2, borderColor: "transparent" },
  photoChipActive: { borderColor: chatVisual.brand },
  photoChipImage: { width: "100%", height: "100%" },
  photoChipLabel: { position: "absolute", right: 3, bottom: 1, color: "#fff", fontSize: 10, fontWeight: "800", textShadowColor: "#000", textShadowRadius: 4 },
  cropControls: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingHorizontal: 12, paddingTop: 2, paddingBottom: 8 },
  cropControl: { width: 34, height: 34, borderRadius: 17, backgroundColor: "#eaf2ff", alignItems: "center", justifyContent: "center" },
  error: { color: "#b42318", fontSize: 12, textAlign: "center", paddingHorizontal: 16, paddingVertical: 6 },
});

