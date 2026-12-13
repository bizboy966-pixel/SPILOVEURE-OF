import React, { useEffect, useState } from "react";
import {
  Image,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { chatVisual } from "./chatVisualTokens";

export type StatusRecentMedia = {
  id: string;
  file: File;
  url: string;
  isVideo: boolean;
};

type Props = {
  visible: boolean;
  galleryGranted: boolean;
  recentMedia: StatusRecentMedia[];
  onClose: () => void;
  onSelectText: () => void;
  onSelectMusic: () => void;
  onSelectLayout: () => void;
  onSelectVoice: () => void;
  onOpenCamera: () => void;
  onRequestGalleryAccess: () => void;
  onBrowseGallery: () => void;
  onPickRecent: (item: StatusRecentMedia) => void;
};

export default function StatusAddSheet({
  visible,
  galleryGranted,
  recentMedia,
  onClose,
  onSelectText,
  onSelectMusic,
  onSelectLayout,
  onSelectVoice,
  onOpenCamera,
  onRequestGalleryAccess,
  onBrowseGallery,
  onPickRecent,
}: Props) {
  const { width: windowWidth } = useWindowDimensions();
  const [selectedFolder, setSelectedFolder] = useState<"recents" | "photos" | "videos">("recents");
  const [folderMenuOpen, setFolderMenuOpen] = useState(false);

  useEffect(() => {
    if (!visible) setFolderMenuOpen(false);
  }, [visible]);

  const sheetWidth = Math.min(windowWidth, 620);
  const gap = 3;
  const tileSize = Math.floor((sheetWidth - gap * 2) / 3);

  const visibleMedia = recentMedia.filter(item => {
    if (selectedFolder === "photos") return !item.isVideo;
    if (selectedFolder === "videos") return item.isVideo;
    return true;
  });

  const folderLabel = selectedFolder === "photos"
    ? "Photos"
    : selectedFolder === "videos"
      ? "Vidéos"
      : "Récents";

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet} testID="status-add-sheet">
          <View style={styles.handleWrap}>
            <View style={styles.handle} />
          </View>

          <View style={styles.header}>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeBtn}
              accessibilityRole="button"
              accessibilityLabel="Fermer"
              testID="status-add-close"
            >
              <Ionicons name="close" size={24} color={chatVisual.brand} />
            </TouchableOpacity>
            <Text style={styles.title}>Ajouter un statut</Text>
            <View style={styles.headerSpacer} />
          </View>

          <View style={styles.actionsRow}>
            <TouchableOpacity
              onPress={onSelectText}
              style={styles.actionItem}
              accessibilityRole="button"
              testID="status-add-text"
            >
              <View style={styles.actionCircle}>
                <Ionicons name="pencil" size={22} color={chatVisual.brand} />
              </View>
              <Text style={styles.actionLabel}>Texte</Text>
            </TouchableOpacity>

            <TouchableOpacity
              onPress={onSelectMusic}
              style={styles.actionItem}
              accessibilityRole="button"
              testID="status-add-music"
            >
              <View style={styles.actionCircle}>
                <Ionicons name="musical-notes" size={22} color={chatVisual.brand} />
              </View>
              <Text style={styles.actionLabel}>Musique</Text>
            </TouchableOpacity>

            <TouchableOpacity
              onPress={onSelectLayout}
              style={styles.actionItem}
              accessibilityRole="button"
              testID="status-add-layout"
            >
              <View style={styles.actionCircle}>
                <Ionicons name="grid-outline" size={22} color={chatVisual.brand} />
              </View>
              <Text style={styles.actionLabel}>Composition</Text>
            </TouchableOpacity>

            <TouchableOpacity
              onPress={onSelectVoice}
              style={styles.actionItem}
              accessibilityRole="button"
              testID="status-add-voice"
            >
              <View style={styles.actionCircle}>
                <Ionicons name="mic" size={22} color={chatVisual.brand} />
              </View>
              <Text style={styles.actionLabel}>Vocal</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.filterBar}>
            <TouchableOpacity
              onPress={() => setFolderMenuOpen(open => !open)}
              style={styles.filterButton}
              accessibilityRole="button"
              testID="status-add-recents"
            >
              <Text style={styles.filterText}>{folderLabel}</Text>
              <Ionicons name={folderMenuOpen ? "caret-up" : "caret-down"} size={14} color="#64748b" />
            </TouchableOpacity>
          </View>

          {folderMenuOpen && (
            <View style={styles.folderMenu}>
              {([
                { key: "recents", label: "Récents" },
                { key: "photos", label: "Photos" },
                { key: "videos", label: "Vidéos" },
              ] as const).map(option => (
                <TouchableOpacity
                  key={option.key}
                  onPress={() => {
                    setSelectedFolder(option.key);
                    setFolderMenuOpen(false);
                    if (!galleryGranted) onRequestGalleryAccess();
                  }}
                  style={[styles.folderOption, selectedFolder === option.key && styles.folderOptionActive]}
                >
                  <Text style={[styles.folderOptionText, selectedFolder === option.key && styles.folderOptionTextActive]}>
                    {option.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          )}

          <ScrollView
            style={styles.gridScroll}
            contentContainerStyle={styles.gridContent}
            showsVerticalScrollIndicator={false}
          >
            <View style={styles.grid}>
              <TouchableOpacity
                onPress={onOpenCamera}
                style={[styles.tile, styles.cameraTile, { width: tileSize, height: tileSize }]}
                accessibilityRole="button"
                accessibilityLabel="Ouvrir la caméra"
                testID="status-add-camera"
              >
                <Ionicons name="camera-outline" size={28} color={chatVisual.brand} />
                <Text style={styles.cameraLabel}>Caméra</Text>
              </TouchableOpacity>

              {!galleryGranted ? (
                <View style={[styles.permissionBanner, { width: sheetWidth - tileSize - gap, minHeight: tileSize }]}>
                  <Ionicons name="lock-open-outline" size={24} color={chatVisual.brand} />
                  <Text style={styles.permissionTitle}>Accès aux photos requis</Text>
                  <Text style={styles.permissionCopy}>
                    Autorisez l’accès aux fichiers de votre appareil pour afficher vos photos et vidéos.
                  </Text>
                  <TouchableOpacity
                    onPress={onRequestGalleryAccess}
                    style={styles.permissionButton}
                    accessibilityRole="button"
                    testID="status-add-grant-gallery"
                  >
                    <Text style={styles.permissionButtonText}>Autoriser l’accès</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <>
                  {visibleMedia.map(item => (
                    <TouchableOpacity
                      key={item.id}
                      onPress={() => onPickRecent(item)}
                      style={[styles.tile, { width: tileSize, height: tileSize }]}
                      accessibilityRole="button"
                      testID={`status-recent-${item.id}`}
                    >
                      {item.isVideo ? (
                        <View style={styles.videoThumb}>
                          <Ionicons name="videocam" size={28} color={chatVisual.brand} />
                          <Text style={styles.videoThumbName} numberOfLines={1}>{item.file.name}</Text>
                        </View>
                      ) : (
                        <Image source={{ uri: item.url }} resizeMode="cover" style={styles.thumbImage} />
                      )}
                      {item.isVideo && (
                        <View style={styles.videoBadge}>
                          <Ionicons name="play" size={11} color="#fff" />
                        </View>
                      )}
                    </TouchableOpacity>
                  ))}

                  {visibleMedia.length === 0 && (
                    <TouchableOpacity
                      onPress={onBrowseGallery}
                      style={[styles.emptyGalleryTile, { width: sheetWidth - tileSize - gap, minHeight: tileSize }]}
                      accessibilityRole="button"
                      testID="status-add-empty-browse"
                    >
                      <Ionicons name="images-outline" size={26} color="#9eb0c7" />
                      <Text style={styles.emptyGalleryTitle}>Choisir depuis la galerie</Text>
                      <Text style={styles.emptyGallerySub}>
                        {Platform.OS === "web"
                          ? "Sélectionnez vos photos ou vidéos pour les afficher ici."
                          : "Ouvrir les photos de votre appareil."}
                      </Text>
                    </TouchableOpacity>
                  )}
                </>
              )}
            </View>
          </ScrollView>

          <TouchableOpacity
            onPress={galleryGranted ? onBrowseGallery : onRequestGalleryAccess}
            style={styles.floatingBrowseBtn}
            accessibilityRole="button"
            accessibilityLabel="Parcourir les dossiers et la galerie"
            testID="status-add-browse"
          >
              <Ionicons name="albums-outline" size={23} color="#fff" />
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(15,31,52,.46)",
    justifyContent: "flex-end",
    alignItems: "center",
  },
  sheet: {
    width: "100%",
    maxWidth: 620,
    height: "94%",
    backgroundColor: chatVisual.surface,
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    overflow: "hidden",
    position: "relative",
  },
  handleWrap: {
    alignItems: "center",
    paddingTop: 10,
    paddingBottom: 6,
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#cbd5e1",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  closeBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    flex: 1,
    color: "#17304f",
    fontSize: 19,
    fontWeight: "700",
    textAlign: "center",
  },
  headerSpacer: {
    width: 38,
  },
  actionsRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-around",
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 14,
  },
  actionItem: {
    alignItems: "center",
    width: 78,
    gap: 8,
  },
  actionCircle: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: chatVisual.surfaceBlue,
    alignItems: "center",
    justifyContent: "center",
  },
  actionLabel: {
    color: "#25364b",
    fontSize: 12.5,
    fontWeight: "600",
    textAlign: "center",
  },
  filterBar: {
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 10,
    flexDirection: "row",
    alignItems: "center",
  },
  filterButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 4,
  },
  filterText: {
    color: "#26384f",
    fontSize: 16,
    fontWeight: "700",
  },
  folderMenu: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  folderOption: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    backgroundColor: chatVisual.surfaceSoft,
  },
  folderOptionActive: {
    backgroundColor: chatVisual.brand,
  },
  folderOptionText: {
    color: "#58677b",
    fontSize: 12.5,
    fontWeight: "700",
  },
  folderOptionTextActive: {
    color: "#fff",
  },
  gridScroll: {
    flex: 1,
  },
  gridContent: {
    paddingBottom: 88,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 3,
  },
  tile: {
    backgroundColor: "#fff",
    overflow: "hidden",
    position: "relative",
  },
  cameraTile: {
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: chatVisual.surfaceBlue,
  },
  cameraLabel: {
    color: "#25364b",
    fontSize: 14,
    fontWeight: "600",
  },
  thumbImage: {
    width: "100%",
    height: "100%",
  },
  videoThumb: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 8,
    gap: 6,
    backgroundColor: "#eef4fb",
  },
  videoThumbName: {
    color: "#4b5b70",
    fontSize: 11,
    textAlign: "center",
  },
  videoBadge: {
    position: "absolute",
    right: 6,
    bottom: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: "rgba(0,0,0,.62)",
    alignItems: "center",
    justifyContent: "center",
  },
  permissionBanner: {
    backgroundColor: "#f4f8ff",
    borderWidth: 1,
    borderColor: "#e1eaf5",
    padding: 14,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  permissionTitle: {
    color: "#17304f",
    fontSize: 14,
    fontWeight: "800",
    textAlign: "center",
  },
  permissionCopy: {
    color: "#66758a",
    fontSize: 12,
    lineHeight: 16,
    textAlign: "center",
  },
  permissionButton: {
    marginTop: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 18,
    backgroundColor: chatVisual.brand,
  },
  permissionButtonText: {
    color: "#fff",
    fontSize: 12.5,
    fontWeight: "800",
  },
  emptyGalleryTile: {
    backgroundColor: "#f7faff",
    padding: 14,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  emptyGalleryTitle: {
    color: "#25364b",
    fontSize: 13.5,
    fontWeight: "700",
    textAlign: "center",
  },
  emptyGallerySub: {
    color: "#718096",
    fontSize: 11.5,
    lineHeight: 16,
    textAlign: "center",
  },
  floatingBrowseBtn: {
    position: "absolute",
    right: 16,
    bottom: 18,
    width: 54,
    height: 54,
    borderRadius: 16,
    backgroundColor: chatVisual.brand,
    borderWidth: 1,
    borderColor: "#d8e7ff",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: chatVisual.brand,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: .2,
    shadowRadius: 8,
    elevation: 6,
  },
});
