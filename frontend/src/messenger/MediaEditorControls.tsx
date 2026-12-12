import React from "react";
import { Ionicons } from "@expo/vector-icons";
import { ScrollView, Text, TouchableOpacity, View } from "react-native";
import { CROP_RATIOS, type CropRatio, type MediaEdit } from "./mediaEditing";
import { mediaComposerStyles as styles } from "./mediaComposerStyles";

export type Tool = "view" | "crop" | "text" | "draw" | "stickers";

type Props = {
  tool: Tool;
  currentEdit: MediaEdit;
  drawingColor: string;
  drawingSize: number;
  allowTransformTools?: boolean;
  onUpdate: (patch: Partial<MediaEdit>) => void;
  onChooseRatio: (ratio: CropRatio) => void;
  onRotate: () => void;
  onResetCrop: () => void;
  onCancelCrop: () => void;
  onFinishCrop: () => void;
  onDrawingColor: (color: string) => void;
  onDrawingSize: (size: number) => void;
  onTextDone: () => void;
  onDrawDone: () => void;
};

const filters = [
  { value: "normal", label: "Normal", css: "none" },
  { value: "mono", label: "N&B", css: "grayscale(1)" },
  { value: "warm", label: "Chaud", css: "sepia(.5) saturate(1.2)" },
  { value: "vivid", label: "Vif", css: "saturate(1.6) contrast(1.08)" },
];
const colors = ["#ffffff", "#ffdf5d", "#65c8ff", "#ff7474"];

export default function MediaEditorControls({
  tool,
  currentEdit,
  drawingColor,
  drawingSize,
  allowTransformTools = true,
  onUpdate,
  onChooseRatio,
  onRotate,
  onResetCrop,
  onCancelCrop,
  onFinishCrop,
  onDrawingColor,
  onDrawingSize,
  onTextDone,
  onDrawDone,
}: Props) {
  return <React.Fragment>
    {tool === "crop" && <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tools}>
        {CROP_RATIOS.map(item => <TouchableOpacity
          key={item.value}
          onPress={() => onChooseRatio(item.value)}
          style={[styles.toolChip, currentEdit.ratio === item.value && styles.toolSelected]}
          accessibilityRole="button"
          accessibilityState={{ selected: currentEdit.ratio === item.value }}
          testID={`media-crop-${item.value}`}
        >
          <Text style={[styles.toolText, currentEdit.ratio === item.value && styles.toolTextSelected]}>{item.label}</Text>
        </TouchableOpacity>)}
        {allowTransformTools && <TouchableOpacity onPress={() => onUpdate({ mirrored: !currentEdit.mirrored })} style={[styles.toolChip, currentEdit.mirrored && styles.toolSelected]} accessibilityLabel="Retourner horizontalement" testID="messenger-media-mirror">
          <Ionicons name="swap-horizontal-outline" size={15} color="#fff" /><Text style={styles.toolText}>Miroir</Text>
        </TouchableOpacity>}
        <TouchableOpacity onPress={onResetCrop} style={styles.toolChip} accessibilityRole="button" testID="messenger-media-crop-reset">
          <Text style={styles.toolText}>Réinitialiser</Text>
        </TouchableOpacity>
      </ScrollView>
      <View style={styles.cropBottomBar}>
        <TouchableOpacity onPress={onCancelCrop} style={styles.cropBarAction} testID="messenger-media-crop-cancel">
          <Text style={styles.cropCancelText}>Annuler</Text>
        </TouchableOpacity>
        {allowTransformTools ? (
          <TouchableOpacity onPress={onRotate} style={styles.cropRotateButton} accessibilityLabel="Tourner de 90 degrés" testID="messenger-media-rotate">
            <Ionicons name="refresh-outline" size={22} color="#fff" />
          </TouchableOpacity>
        ) : <View style={styles.cropRotateSpacer} />}
        <TouchableOpacity onPress={onFinishCrop} style={styles.cropBarAction} testID="messenger-media-crop-done">
          <Text style={styles.cropDoneText}>Terminé</Text>
        </TouchableOpacity>
      </View>
    </>}

    {tool === "view" && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tools}>
      {filters.map(item => <TouchableOpacity
        key={item.value}
        onPress={() => onUpdate({ filter: item.css })}
        style={[styles.filterChip, currentEdit.filter === item.css && styles.filterSelected]}
        testID={`media-filter-${item.value}`}
      >
        <View style={[styles.filterSwatch, { backgroundColor: item.value === "mono" ? "#727985" : item.value === "warm" ? "#c99b6e" : item.value === "vivid" ? "#ec737f" : "#aac5e8" }]} />
        <Text style={[styles.toolText, currentEdit.filter === item.css && styles.toolTextSelected]}>{item.label}</Text>
      </TouchableOpacity>)}
    </ScrollView>}
  </React.Fragment>;
}
