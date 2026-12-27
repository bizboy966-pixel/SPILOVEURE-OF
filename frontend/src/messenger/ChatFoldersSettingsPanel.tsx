import React, { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { KeyboardAwareScrollView } from "@/src/components/KeyboardAwareScrollView";
import { chatVisual } from "./chatVisualTokens";
import {
  createChatFolderId,
  recommendedFolderExists,
  saveChatFolders,
} from "./chatFolders";
import type { ChatFolder } from "./chatFolders";
import type { Conversation } from "./types";

type Props = {
  userId: string;
  folders: ChatFolder[];
  conversations: Conversation[];
  loading?: boolean;
  onFoldersChange: (next: ChatFolder[]) => void | Promise<void>;
};

type Editor = { id?: string; name: string; conversationIds: string[] };

const recommended = [
  { type: "unread" as const, name: "Non lus", description: "Les conversations avec de nouveaux messages.", icon: "mail-unread-outline" as const },
  { type: "personal" as const, name: "Personnel", description: "Vos conversations privées, hors messages enregistrés.", icon: "person-outline" as const },
];

export default function ChatFoldersSettingsPanel({ userId, folders, conversations, loading = false, onFoldersChange }: Props) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [search, setSearch] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<ChatFolder | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");

  const eligibleConversations = useMemo(
    () => conversations.filter(item => !item.archived && !item.is_saved && item.kind !== "saved"),
    [conversations],
  );
  const filteredConversations = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    if (!term) return eligibleConversations;
    return eligibleConversations.filter(item => item.title.toLocaleLowerCase().includes(term));
  }, [eligibleConversations, search]);
  const persist = async (next: ChatFolder[]) => {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await saveChatFolders(userId, next);
      await onFoldersChange(next);
      return true;
    } catch {
      setError("Les modifications n’ont pas pu être enregistrées. Réessayez.");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const addRecommended = async (type: "unread" | "personal", name: string) => {
    if (recommendedFolderExists(folders, type)) return;
    if (folders.some(folder => folder.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase())) {
      setError(`Un dossier porte déjà le nom « ${name} ». Renommez-le avant de l’ajouter.`);
      return;
    }
    const next = [...folders, { id: createChatFolderId(), name, type, conversationIds: [] }];
    if (await persist(next)) setNotice(`Le dossier « ${name} » a été ajouté.`);
  };

  const openNew = () => {
    setSearch("");
    setError("");
    setEditor({ name: "", conversationIds: [] });
  };
  const openEdit = (folder: ChatFolder) => {
    setSearch("");
    setError("");
    setEditor({ id: folder.id, name: folder.name, conversationIds: [...folder.conversationIds] });
  };

  const saveEditor = async () => {
    if (!editor) return;
    const name = editor.name.trim();
    if (!name) {
      setError("Saisissez un nom pour ce dossier.");
      return;
    }
    const duplicate = folders.some(folder => folder.id !== editor.id && folder.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase());
    if (duplicate || name.toLocaleLowerCase() === "tous") {
      setError("Ce nom est déjà utilisé. Choisissez un nom différent.");
      return;
    }
    if (!editor.conversationIds.length) {
      setError("Sélectionnez au moins une conversation.");
      return;
    }
    const folder: ChatFolder = {
      id: editor.id || createChatFolderId(),
      name,
      type: "custom",
      conversationIds: [...new Set(editor.conversationIds)],
    };
    const next = editor.id
      ? folders.map(item => item.id === editor.id ? folder : item)
      : [...folders, folder];
    if (await persist(next)) {
      setEditor(null);
      setNotice(editor.id ? "Le dossier a été modifié." : "Le dossier a été créé.");
    }
  };

  const deleteFolder = async () => {
    if (!confirmDelete) return;
    const next = folders.filter(folder => folder.id !== confirmDelete.id);
    if (await persist(next)) {
      setConfirmDelete(null);
      setNotice(`Le dossier « ${confirmDelete.name} » a été supprimé.`);
    }
  };

  const moveFolder = async (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= folders.length) return;
    const next = [...folders];
    [next[index], next[target]] = [next[target], next[index]];
    await persist(next);
  };

  const toggleConversation = (conversationId: string) => {
    if (!editor) return;
    const selected = editor.conversationIds.includes(conversationId);
    setEditor({
      ...editor,
      conversationIds: selected
        ? editor.conversationIds.filter(id => id !== conversationId)
        : [...editor.conversationIds, conversationId],
    });
    setError("");
  };

  return (
    <View style={styles.screen} testID="chat-folders-settings-panel">
      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.scrollContent}
        testID="chat-folders-scroll"
      >
        <View style={styles.content}>
          <View style={styles.intro}>
            <View style={styles.folderMark}>
              <MaterialCommunityIcons name="folder-multiple-outline" size={49} color={chatVisual.gold} />
              <View style={styles.folderMarkDot} />
            </View>
            <Text style={styles.introCopy}>Rassemblez vos conversations par sujet et passez d’un espace à l’autre.</Text>
          </View>

          {error ? <View style={styles.errorBanner} accessibilityRole="alert" testID="chat-folders-error"><Ionicons name="alert-circle-outline" size={18} color={colors.danger} /><Text style={styles.errorText}>{error}</Text></View> : null}
          {notice ? <View style={styles.noticeBanner} testID="chat-folders-notice"><Ionicons name="checkmark-circle-outline" size={18} color={colors.success} /><Text style={styles.noticeText}>{notice}</Text></View> : null}

          <View style={styles.card}>
            <Text style={styles.sectionHeading}>Dossiers recommandés</Text>
            {recommended.map((item, index) => {
              const exists = recommendedFolderExists(folders, item.type);
              return (
                <View key={item.type} style={[styles.recommendedRow, index === recommended.length - 1 && styles.lastRow]}>
                  <View style={styles.recommendIcon}><Ionicons name={item.icon} size={18} color={colors.brand} /></View>
                  <View style={styles.rowCopy}>
                    <Text style={styles.rowTitle}>{item.name}</Text>
                    <Text style={styles.rowSubtitle} numberOfLines={2}>{item.description}</Text>
                  </View>
                  <Pressable
                    onPress={() => void addRecommended(item.type, item.name)}
                    disabled={exists || saving}
                    accessibilityRole="button"
                    accessibilityLabel={exists ? `Dossier ${item.name} déjà ajouté` : `Ajouter le dossier ${item.name}`}
                    testID={`chat-folders-add-${item.type}`}
                    style={({ pressed }) => [styles.addButton, (exists || saving) && styles.buttonDisabled, pressed && !exists && styles.pressed]}
                  >
                    <Text style={styles.addButtonText}>{exists ? "Ajouté" : "Ajouter"}</Text>
                  </Pressable>
                </View>
              );
            })}
          </View>

          <View style={styles.card}>
            <View style={styles.listHeader}>
              <Text style={styles.sectionHeading}>Vos dossiers</Text>
              <Text style={styles.countLabel}>{folders.length + 1}</Text>
            </View>
            <View style={styles.folderRow} testID="chat-folders-all-row">
              <View style={styles.grip}><Ionicons name="menu-outline" size={20} color={colors.muted} /></View>
              <View style={styles.folderGlyph}><Ionicons name="chatbubbles-outline" size={17} color={colors.brand} /></View>
              <View style={styles.rowCopy}><Text style={styles.rowTitle}>Tous</Text><Text style={styles.rowSubtitle}>Toutes les conversations</Text></View>
              <View style={styles.fixedPill}><Text style={styles.fixedText}>Fixe</Text></View>
            </View>
            {folders.map((folder, index) => (
              <View key={folder.id} style={styles.folderRow} testID={`chat-folder-row-${folder.id}`}>
                <View style={styles.reorderColumn}>
                  <Pressable
                    onPress={() => void moveFolder(index, -1)}
                    disabled={index === 0 || saving}
                    accessibilityRole="button"
                    accessibilityLabel={`Monter ${folder.name}`}
                    testID={`chat-folder-move-up-${folder.id}`}
                    hitSlop={5}
                    style={styles.reorderButton}
                  ><Ionicons name="chevron-up" size={16} color={index === 0 ? colors.borderStrong : colors.muted} /></Pressable>
                  <Pressable
                    onPress={() => void moveFolder(index, 1)}
                    disabled={index === folders.length - 1 || saving}
                    accessibilityRole="button"
                    accessibilityLabel={`Descendre ${folder.name}`}
                    testID={`chat-folder-move-down-${folder.id}`}
                    hitSlop={5}
                    style={styles.reorderButton}
                  ><Ionicons name="chevron-down" size={16} color={index === folders.length - 1 ? colors.borderStrong : colors.muted} /></Pressable>
                </View>
                <View style={[styles.folderGlyph, folder.type !== "custom" && styles.recommendedGlyph]}>
                  <Ionicons name={folder.type === "unread" ? "mail-unread-outline" : folder.type === "personal" ? "person-outline" : "folder-outline"} size={17} color={colors.brand} />
                </View>
                <Pressable onPress={() => folder.type === "custom" && openEdit(folder)} disabled={folder.type !== "custom"} style={styles.rowCopy} accessibilityRole={folder.type === "custom" ? "button" : undefined} testID={`chat-folder-edit-${folder.id}`}>
                  <Text style={styles.rowTitle} numberOfLines={1}>{folder.name}</Text>
                  <Text style={styles.rowSubtitle} numberOfLines={1}>{folder.type === "custom" ? `${folder.conversationIds.length} conversation${folder.conversationIds.length === 1 ? "" : "s"}` : folder.type === "unread" ? "Messages non lus" : "Conversations privées"}</Text>
                </Pressable>
                <Pressable onPress={() => openEdit(folder)} disabled={folder.type !== "custom"} accessibilityRole="button" accessibilityLabel={`Modifier ${folder.name}`} testID={`chat-folder-edit-action-${folder.id}`} style={[styles.iconAction, folder.type !== "custom" && styles.hiddenAction]}>
                  <Ionicons name="create-outline" size={19} color={colors.muted} />
                </Pressable>
                <Pressable onPress={() => setConfirmDelete(folder)} accessibilityRole="button" accessibilityLabel={`Supprimer ${folder.name}`} testID={`chat-folder-delete-${folder.id}`} style={styles.iconAction}>
                  <Ionicons name="ellipsis-vertical" size={18} color={colors.muted} />
                </Pressable>
              </View>
            ))}
            {folders.length === 0 && !loading ? (
              <View style={styles.emptyFolders} testID="chat-folders-empty">
                <Ionicons name="file-tray-outline" size={23} color={colors.muted} />
                <Text style={styles.emptyTitle}>Aucun dossier pour l’instant</Text>
                <Text style={styles.emptyCopy}>Ajoutez un dossier recommandé ou créez votre propre sélection.</Text>
              </View>
            ) : null}
            {loading ? (
              <View style={styles.loadingBlock} testID="chat-folders-loading">
                <ActivityIndicator color={colors.brand} />
                <Text style={styles.rowSubtitle}>Chargement des conversations…</Text>
              </View>
            ) : null}
            <Pressable onPress={openNew} accessibilityRole="button" accessibilityLabel="Créer un nouveau dossier" testID="chat-folders-create" style={({ pressed }) => [styles.createRow, pressed && styles.pressed]}>
              <View style={styles.createIcon}><Ionicons name="add" size={21} color="#ffffff" /></View>
              <Text style={styles.createText}>Créer un nouveau dossier</Text>
              <Ionicons name="chevron-forward" size={18} color={colors.brand} />
            </Pressable>
          </View>
          <Text style={styles.privacyNote}>Vos dossiers sont enregistrés sur cet appareil et restent propres à votre compte.</Text>
        </View>
      </ScrollView>

      <Modal visible={!!editor} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setEditor(null)}>
        <View style={styles.modalRoot} testID="chat-folder-editor">
          <View style={styles.modalHeader}>
            <Pressable onPress={() => setEditor(null)} accessibilityRole="button" accessibilityLabel="Fermer" testID="chat-folder-editor-close" style={styles.modalIcon}><Ionicons name="close" size={23} color={colors.ink} /></Pressable>
            <Text style={styles.modalTitle}>{editor?.id ? "Modifier le dossier" : "Nouveau dossier"}</Text>
            <Pressable onPress={() => void saveEditor()} disabled={saving} accessibilityRole="button" accessibilityLabel="Enregistrer le dossier" testID="chat-folder-editor-save" style={styles.modalIcon}><Ionicons name="checkmark" size={24} color={colors.brand} /></Pressable>
          </View>
          <KeyboardAwareScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.editorContent}>
            <Text style={styles.fieldLabel}>Nom du dossier</Text>
            <TextInput
              value={editor?.name || ""}
              onChangeText={name => { setEditor(current => current ? { ...current, name } : current); setError(""); }}
              placeholder="Ex. Travail, Famille…"
              placeholderTextColor={colors.placeholder}
              maxLength={32}
              autoFocus
              returnKeyType="done"
              style={styles.nameInput}
              accessibilityLabel="Nom du dossier"
              testID="chat-folder-name-input"
            />
            <View style={styles.selectionHeader}>
              <View><Text style={styles.fieldLabel}>Conversations</Text><Text style={styles.selectionCount}>{editor?.conversationIds.length || 0} sélectionnée(s)</Text></View>
            </View>
            <View style={styles.searchBox}>
              <Ionicons name="search" size={18} color={colors.muted} />
              <TextInput value={search} onChangeText={setSearch} placeholder="Rechercher une conversation" placeholderTextColor={colors.placeholder} style={styles.searchInput} returnKeyType="search" accessibilityLabel="Rechercher une conversation" testID="chat-folder-search" />
              {search ? <Pressable onPress={() => setSearch("")} accessibilityRole="button" accessibilityLabel="Effacer la recherche" testID="chat-folder-search-clear"><Ionicons name="close-circle" size={18} color={colors.muted} /></Pressable> : null}
            </View>
            {loading ? <View style={styles.editorLoading}><ActivityIndicator color={colors.brand} /><Text style={styles.rowSubtitle}>Chargement des conversations…</Text></View> : filteredConversations.length ? filteredConversations.map(item => {
              const selected = !!editor?.conversationIds.includes(item.id);
              return (
                <Pressable key={item.id} onPress={() => toggleConversation(item.id)} accessibilityRole="checkbox" accessibilityState={{ checked: selected }} accessibilityLabel={`${item.title}${selected ? ", sélectionnée" : ""}`} testID={`chat-folder-conversation-${item.id}`} style={({ pressed }) => [styles.conversationOption, pressed && styles.pressed]}>
                  <View style={[styles.conversationAvatar, selected && styles.conversationAvatarSelected]}><Ionicons name={item.kind === "group" ? "people-outline" : item.kind === "channel" ? "megaphone-outline" : "person-outline"} size={17} color={selected ? "#fff" : colors.brand} /></View>
                  <View style={styles.rowCopy}><Text style={styles.rowTitle} numberOfLines={1}>{item.title}</Text><Text style={styles.rowSubtitle}>{item.kind === "group" ? "Groupe" : item.kind === "channel" ? "Canal" : "Privé"}</Text></View>
                  <View style={[styles.checkbox, selected && styles.checkboxSelected]}>{selected ? <Ionicons name="checkmark" size={14} color="#fff" /> : null}</View>
                </Pressable>
              );
            }) : <View style={styles.searchEmpty}><Ionicons name="chatbubble-ellipses-outline" size={23} color={colors.muted} /><Text style={styles.rowSubtitle}>{search ? "Aucune conversation trouvée." : "Aucune conversation disponible."}</Text></View>}
          </KeyboardAwareScrollView>
          <View style={styles.modalFooter}>
            <Text style={styles.footerHint}>Choisissez les conversations qui apparaîtront dans ce dossier.</Text>
            <Pressable onPress={() => void saveEditor()} disabled={saving} accessibilityRole="button" testID="chat-folder-editor-save-button" style={({ pressed }) => [styles.primaryButton, saving && styles.buttonDisabled, pressed && styles.pressed]}>
              {saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryButtonText}>Enregistrer</Text>}
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal visible={!!confirmDelete} transparent animationType="fade" onRequestClose={() => setConfirmDelete(null)}>
        <View style={styles.confirmOverlay}>
          <View style={styles.confirmCard} testID="chat-folder-delete-confirm">
            <View style={styles.confirmIcon}><Ionicons name="trash-outline" size={23} color={colors.danger} /></View>
            <Text style={styles.confirmTitle}>Supprimer ce dossier ?</Text>
            <Text style={styles.confirmCopy}>« {confirmDelete?.name} » sera retiré de vos dossiers. Vos conversations ne seront pas supprimées.</Text>
            <View style={styles.confirmActions}>
              <Pressable onPress={() => setConfirmDelete(null)} accessibilityRole="button" testID="chat-folder-delete-cancel" style={styles.cancelButton}><Text style={styles.cancelText}>Annuler</Text></Pressable>
              <Pressable onPress={() => void deleteFolder()} disabled={saving} accessibilityRole="button" testID="chat-folder-delete-confirm-button" style={styles.deleteButton}><Text style={styles.deleteText}>Supprimer</Text></Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const colors = {
  brand: chatVisual.brand,
  ink: chatVisual.ink,
  muted: chatVisual.muted,
  canvas: chatVisual.canvas,
  paper: chatVisual.paper,
  soft: chatVisual.surfaceSoft,
  blueSoft: chatVisual.surfaceBlue,
  border: chatVisual.border,
  borderStrong: chatVisual.borderStrong,
  danger: chatVisual.danger,
  success: chatVisual.success,
  placeholder: "#9aa7b7",
};

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  scrollContent: { flexGrow: 1, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 172 },
  content: { width: "100%", maxWidth: 600, alignSelf: "center" },
  intro: { alignItems: "center", paddingTop: 15, paddingBottom: 22, paddingHorizontal: 24 },
  folderMark: { width: 72, height: 64, alignItems: "center", justifyContent: "center", marginBottom: 7 },
  folderMarkDot: { position: "absolute", right: 12, top: 11, width: 9, height: 9, borderRadius: 5, backgroundColor: chatVisual.gold },
  introCopy: { color: colors.muted, fontSize: 14, lineHeight: 20, textAlign: "center", maxWidth: 310, marginTop: 5 },
  card: { backgroundColor: colors.paper, borderRadius: 19, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 17, paddingTop: 16, marginBottom: 14, overflow: "hidden", shadowColor: "#536987", shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.035, shadowRadius: 10, elevation: 1 },
  sectionHeading: { color: "#3280b4", fontSize: 15, fontWeight: "700", letterSpacing: -0.1 },
  recommendedRow: { flexDirection: "row", alignItems: "center", minHeight: 77, borderBottomWidth: 1, borderBottomColor: colors.border, paddingVertical: 10 },
  lastRow: { borderBottomWidth: 0 },
  recommendIcon: { width: 34, height: 34, borderRadius: 11, backgroundColor: colors.blueSoft, alignItems: "center", justifyContent: "center", marginRight: 10 },
  rowCopy: { flex: 1, minWidth: 0 },
  rowTitle: { color: colors.ink, fontSize: 16, fontWeight: "600" },
  rowSubtitle: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 3 },
  addButton: { minWidth: 76, height: 34, borderRadius: 18, paddingHorizontal: 13, alignItems: "center", justifyContent: "center", marginLeft: 8, backgroundColor: colors.brand },
  addButtonText: { color: "#fff", fontSize: 13, fontWeight: "700" },
  buttonDisabled: { opacity: 0.54 },
  pressed: { opacity: 0.68 },
  listHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingBottom: 8 },
  countLabel: { color: colors.muted, fontSize: 12, fontWeight: "600" },
  folderRow: { minHeight: 67, flexDirection: "row", alignItems: "center", borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 8 },
  grip: { width: 31, alignItems: "flex-start", justifyContent: "center" },
  reorderColumn: { width: 31, alignItems: "flex-start", justifyContent: "center" },
  reorderButton: { width: 25, height: 21, justifyContent: "center" },
  folderGlyph: { width: 34, height: 34, borderRadius: 11, alignItems: "center", justifyContent: "center", marginRight: 10, backgroundColor: colors.blueSoft },
  recommendedGlyph: { backgroundColor: "#f4f7fa" },
  fixedPill: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 10, backgroundColor: colors.soft },
  fixedText: { color: colors.muted, fontSize: 10, fontWeight: "700" },
  iconAction: { width: 30, height: 38, alignItems: "center", justifyContent: "center", marginLeft: 3 },
  hiddenAction: { opacity: 0.25 },
  emptyFolders: { alignItems: "center", paddingVertical: 22, paddingHorizontal: 15, borderTopWidth: 1, borderTopColor: colors.border },
  emptyTitle: { color: colors.ink, fontSize: 14, fontWeight: "700", marginTop: 7 },
  emptyCopy: { color: colors.muted, fontSize: 12, lineHeight: 17, textAlign: "center", marginTop: 4, maxWidth: 270 },
  loadingBlock: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10, minHeight: 62, borderTopWidth: 1, borderTopColor: colors.border },
  createRow: { minHeight: 59, flexDirection: "row", alignItems: "center", borderTopWidth: 1, borderTopColor: colors.border, marginTop: 2 },
  createIcon: { width: 25, height: 25, borderRadius: 13, alignItems: "center", justifyContent: "center", backgroundColor: colors.brand, marginRight: 11 },
  createText: { flex: 1, color: colors.brand, fontSize: 15, fontWeight: "600" },
  privacyNote: { color: colors.muted, fontSize: 12, lineHeight: 18, textAlign: "center", paddingHorizontal: 24, marginTop: 2 },
  errorBanner: { flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderRadius: 12, backgroundColor: "#fff0f0", marginBottom: 12 },
  errorText: { flex: 1, color: colors.danger, fontSize: 13, lineHeight: 18 },
  noticeBanner: { flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderRadius: 12, backgroundColor: "#edf8f3", marginBottom: 12 },
  noticeText: { flex: 1, color: colors.success, fontSize: 13, lineHeight: 18 },
  modalRoot: { flex: 1, backgroundColor: colors.canvas },
  modalHeader: { minHeight: 58, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 14, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.paper },
  modalIcon: { width: 42, height: 42, alignItems: "center", justifyContent: "center" },
  modalTitle: { color: colors.ink, fontSize: 17, fontWeight: "700" },
  editorContent: { padding: 18, paddingBottom: 26 },
  fieldLabel: { color: colors.ink, fontSize: 14, fontWeight: "700" },
  nameInput: { minHeight: 48, borderRadius: 12, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.paper, paddingHorizontal: 14, color: colors.ink, fontSize: 15, marginTop: 9, marginBottom: 24 },
  selectionHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 11 },
  selectionCount: { color: colors.muted, fontSize: 12, marginTop: 3 },
  searchBox: { height: 44, flexDirection: "row", alignItems: "center", gap: 9, borderRadius: 12, backgroundColor: colors.paper, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, marginBottom: 9 },
  searchInput: { flex: 1, minWidth: 0, color: colors.ink, fontSize: 14, paddingVertical: 0 },
  conversationOption: { minHeight: 62, flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: colors.border, paddingVertical: 8 },
  conversationAvatar: { width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center", backgroundColor: colors.blueSoft, marginRight: 11 },
  conversationAvatarSelected: { backgroundColor: colors.brand },
  checkbox: { width: 22, height: 22, borderRadius: 7, borderWidth: 1.5, borderColor: colors.borderStrong, alignItems: "center", justifyContent: "center", marginLeft: 10 },
  checkboxSelected: { backgroundColor: colors.brand, borderColor: colors.brand },
  searchEmpty: { minHeight: 130, alignItems: "center", justifyContent: "center", gap: 9 },
  editorLoading: { minHeight: 100, alignItems: "center", justifyContent: "center", gap: 9 },
  modalFooter: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 18, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.paper },
  footerHint: { color: colors.muted, fontSize: 12, textAlign: "center", marginBottom: 11 },
  primaryButton: { height: 48, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: colors.brand },
  primaryButtonText: { color: "#fff", fontSize: 15, fontWeight: "700" },
  confirmOverlay: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(18, 31, 49, 0.42)", paddingHorizontal: 24 },
  confirmCard: { width: "100%", maxWidth: 390, borderRadius: 20, padding: 20, backgroundColor: colors.paper, alignItems: "center" },
  confirmIcon: { width: 46, height: 46, borderRadius: 23, backgroundColor: "#fff0f0", alignItems: "center", justifyContent: "center", marginBottom: 12 },
  confirmTitle: { color: colors.ink, fontSize: 18, fontWeight: "800" },
  confirmCopy: { color: colors.muted, fontSize: 14, lineHeight: 20, textAlign: "center", marginTop: 8 },
  confirmActions: { width: "100%", flexDirection: "row", gap: 10, marginTop: 20 },
  cancelButton: { flex: 1, height: 45, alignItems: "center", justifyContent: "center", borderRadius: 12, backgroundColor: colors.soft },
  cancelText: { color: colors.ink, fontSize: 14, fontWeight: "700" },
  deleteButton: { flex: 1, height: 45, alignItems: "center", justifyContent: "center", borderRadius: 12, backgroundColor: colors.danger },
  deleteText: { color: "#fff", fontSize: 14, fontWeight: "700" },
});
