import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { api } from "@/src/api";
import { useChat, type ChatUser } from "@/src/chat/ChatContext";
import { chatVisual } from "./chatVisualTokens";

type Props = { user: ChatUser; onBack: () => void };
type ProfileField = "profile_name" | "profile_first_name" | "bio";

const blue = chatVisual.brand;
const ink = chatVisual.ink;
const muted = chatVisual.muted;

export default function ProfileEditInfoPanel({ user, onBack }: Props) {
  const { refresh } = useChat();
  const [profileName, setProfileName] = useState(user.profile_name || "");
  const [profileFirstName, setProfileFirstName] = useState(user.profile_first_name || "");
  const [bio, setBio] = useState(user.bio || "");
  const [savingField, setSavingField] = useState<ProfileField | null>(null);
  const [usernameOpen, setUsernameOpen] = useState(false);
  const [usernameDraft, setUsernameDraft] = useState(user.chat_username || user.username);
  const [usernameSaving, setUsernameSaving] = useState(false);
  const [error, setError] = useState("");
  const [usernameError, setUsernameError] = useState("");

  useEffect(() => {
    setProfileName(user.profile_name || "");
    setProfileFirstName(user.profile_first_name || "");
    setBio(user.bio || "");
    setUsernameDraft(user.chat_username || user.username);
  }, [user.id, user.profile_name, user.profile_first_name, user.bio, user.chat_username, user.username]);

  const savedValue = (field: ProfileField) => {
    if (field === "profile_name") return user.profile_name || "";
    if (field === "profile_first_name") return user.profile_first_name || "";
    return user.bio || "";
  };

  const currentValue = (field: ProfileField) => {
    if (field === "profile_name") return profileName;
    if (field === "profile_first_name") return profileFirstName;
    return bio;
  };

  const setCurrentValue = (field: ProfileField, value: string) => {
    if (field === "profile_name") setProfileName(value);
    else if (field === "profile_first_name") setProfileFirstName(value);
    else setBio(value);
  };

  const saveField = async (field: ProfileField) => {
    const value = currentValue(field).trim();
    setSavingField(field);
    setError("");
    try {
      await api.patch("/messenger/profile/details", { [field]: value });
      setCurrentValue(field, value);
      await refresh();
    } catch (e: any) {
      setError(e?.detail || "Enregistrement impossible. Réessayez.");
    } finally {
      setSavingField(null);
    }
  };

  const openUsernameEditor = () => {
    setUsernameDraft(user.chat_username || user.username);
    setUsernameError("");
    setUsernameOpen(true);
  };

  const saveUsername = async () => {
    const username = usernameDraft.trim().replace(/^(?:SPV@|@)/i, "");
    if (!/^[\p{L}\p{N}_.-]{2,60}$/u.test(username)) {
      setUsernameError("Utilisez 2 à 60 lettres, chiffres, points, tirets ou tirets bas.");
      return;
    }
    setUsernameSaving(true);
    setUsernameError("");
    try {
      await api.patch("/messenger/profile", { username });
      await refresh();
      setUsernameOpen(false);
    } catch (e: any) {
      setUsernameError(e?.detail || "Impossible de modifier le nom d’utilisateur.");
    } finally {
      setUsernameSaving(false);
    }
  };

  const changed = (field: ProfileField) => currentValue(field).trim() !== savedValue(field).trim();
  const showSave = (field: ProfileField) => changed(field) || savingField === field;

  const saveButton = (field: ProfileField, label: string) =>
    showSave(field) ? (
      <TouchableOpacity
        onPress={() => void saveField(field)}
        disabled={savingField !== null}
        accessibilityRole="button"
        accessibilityLabel={`Enregistrer ${label}`}
        testID={`profile-save-${field}`}
        style={styles.saveButton}
      >
        {savingField === field
          ? <ActivityIndicator size="small" color={blue} />
          : <Ionicons name="checkmark-circle" size={25} color={blue} />}
      </TouchableOpacity>
    ) : null;

  return (
    <View style={styles.root} testID="profile-edit-info">
      <View style={styles.header}>
        <TouchableOpacity
          onPress={onBack}
          accessibilityRole="button"
          accessibilityLabel="Retour au profil"
          style={styles.backButton}
          testID="profile-edit-back"
        >
          <Ionicons name="arrow-back" size={23} color="#151719" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Compte</Text>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.nameCard}>
          <Text style={styles.cardHeading}>Votre nom</Text>
          <View style={styles.nameInputRow}>
            <TextInput
              value={profileName}
              onChangeText={setProfileName}
              placeholder="Nom"
              placeholderTextColor="#969ba3"
              maxLength={80}
              returnKeyType="next"
              style={styles.nameInput}
              accessibilityLabel="Nom"
              testID="profile-name-input"
            />
            {saveButton("profile_name", "le nom")}
          </View>
          <View style={styles.divider} />
          <View style={styles.nameInputRow}>
            <TextInput
              value={profileFirstName}
              onChangeText={setProfileFirstName}
              placeholder="Prénom"
              placeholderTextColor="#969ba3"
              maxLength={80}
              returnKeyType="done"
              style={styles.nameInput}
              accessibilityLabel="Prénom"
              testID="profile-first-name-input"
            />
            {saveButton("profile_first_name", "le prénom")}
          </View>
        </View>

        <View style={styles.bioCard}>
          <TextInput
            value={bio}
            onChangeText={setBio}
            placeholder="Quelques mots sur vous."
            placeholderTextColor="#8f949c"
            maxLength={160}
            multiline
            textAlignVertical="top"
            style={styles.bioInput}
            accessibilityLabel="Bio"
            testID="profile-bio-input"
          />
          <View style={styles.bioFooter}>
            <Text style={styles.characterCount}>{bio.length}/160</Text>
            {saveButton("bio", "la bio")}
          </View>
        </View>
        <Text style={styles.helperText}>Quelques mots sur vous.</Text>

        <View style={styles.infoCard}>
          <Text style={styles.cardHeading}>Vos informations</Text>
          <View style={styles.infoRow}>
            <View style={[styles.infoIcon, styles.phoneIcon]}>
              <Ionicons name="call" size={21} color="#fff" />
            </View>
            <View style={styles.infoCopy}>
              <Text style={styles.infoValue}>{user.phone?.trim() || "Non renseigné"}</Text>
              <Text style={styles.infoHint}>Touchez pour changer de numéro</Text>
            </View>
          </View>
          <TouchableOpacity
            onPress={openUsernameEditor}
            accessibilityRole="button"
            accessibilityLabel={`Modifier le nom d’utilisateur @${user.chat_username || user.username}`}
            style={styles.infoRow}
            testID="profile-username-open"
          >
            <View style={[styles.infoIcon, styles.usernameIcon]}>
              <Ionicons name="at" size={24} color="#fff" />
            </View>
            <View style={styles.infoCopy}>
              <Text style={styles.infoValue}>@{user.chat_username || user.username}</Text>
              <Text style={styles.infoHint}>Nom d’utilisateur</Text>
            </View>
            <Ionicons name="chevron-forward" size={17} color="#9aa1ab" />
          </TouchableOpacity>
        </View>

        <View style={styles.channelCard}>
          <View style={[styles.infoIcon, styles.channelIcon]}>
            <Ionicons name="megaphone" size={21} color="#fff" />
          </View>
          <Text style={styles.channelTitle}>Canal personnel</Text>
          <TouchableOpacity
            disabled
            accessibilityRole="button"
            accessibilityState={{ disabled: true }}
            accessibilityLabel="Ajouter un canal personnel, bientôt disponible"
            style={styles.addChannelButton}
            testID="profile-add-channel"
          >
            <Text style={styles.addChannelText}>Ajouter</Text>
          </TouchableOpacity>
        </View>

        {error ? <Text style={styles.errorText} accessibilityRole="alert">{error}</Text> : null}
      </ScrollView>

      <Modal
        visible={usernameOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setUsernameOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.usernameModal} testID="profile-username-modal">
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Nom d’utilisateur</Text>
              <TouchableOpacity onPress={() => setUsernameOpen(false)} accessibilityLabel="Fermer">
                <Ionicons name="close" size={22} color={muted} />
              </TouchableOpacity>
            </View>
            <View style={styles.usernameInputWrap}>
              <Text style={styles.usernameAt}>@</Text>
              <TextInput
                value={usernameDraft}
                onChangeText={setUsernameDraft}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={63}
                placeholder="nom_utilisateur"
                style={styles.usernameInput}
                accessibilityLabel="Nouveau nom d’utilisateur"
                testID="profile-username-input"
              />
              <TouchableOpacity
                onPress={() => void saveUsername()}
                disabled={usernameSaving}
                accessibilityRole="button"
                accessibilityLabel="Enregistrer le nom d’utilisateur"
                style={styles.usernameSaveButton}
                testID="profile-username-save"
              >
                {usernameSaving
                  ? <ActivityIndicator size="small" color="#fff" />
                  : <Ionicons name="checkmark" size={21} color="#fff" />}
              </TouchableOpacity>
            </View>
            {usernameError ? <Text style={styles.errorText} accessibilityRole="alert">{usernameError}</Text> : null}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, backgroundColor: chatVisual.canvas },
  header: { minHeight: 68, flexDirection: "row", alignItems: "center", gap: 13, paddingHorizontal: 19, borderBottomWidth: 1, borderBottomColor: chatVisual.border },
  backButton: { width: 42, height: 42, alignItems: "center", justifyContent: "center", borderRadius: 14, backgroundColor: chatVisual.surfaceBlue },
  headerTitle: { color: ink, fontSize: 22, fontWeight: "800" },
  content: { paddingHorizontal: 15, paddingTop: 5, paddingBottom: 112 },
  nameCard: { backgroundColor: chatVisual.surface, borderWidth: 1, borderColor: chatVisual.border, borderRadius: 20, paddingHorizontal: 22, paddingTop: 18, paddingBottom: 4 },
  cardHeading: { color: blue, fontSize: 14, fontWeight: "800", marginBottom: 8 },
  nameInputRow: { minHeight: 62, flexDirection: "row", alignItems: "center", gap: 8 },
  nameInput: { flex: 1, minWidth: 0, color: ink, fontSize: 19, fontWeight: "700", paddingVertical: 11, outlineStyle: "none" as any },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: "#e3e4e7" },
  saveButton: { width: 37, height: 42, alignItems: "center", justifyContent: "center" },
  bioCard: { minHeight: 91, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: chatVisual.surface, borderWidth: 1, borderColor: chatVisual.border, borderRadius: 20, paddingLeft: 22, paddingRight: 14, paddingVertical: 13, marginTop: 15 },
  bioInput: { flex: 1, minWidth: 0, minHeight: 60, maxHeight: 120, color: "#24262a", fontSize: 17, lineHeight: 24, paddingVertical: 5, outlineStyle: "none" as any },
  bioFooter: { alignItems: "center", justifyContent: "center", gap: 4 },
  characterCount: { color: "#858b94", fontSize: 12 },
  helperText: { color: "#858a92", fontSize: 14, marginTop: 11, marginBottom: 19, paddingHorizontal: 15 },
  infoCard: { backgroundColor: chatVisual.surface, borderWidth: 1, borderColor: chatVisual.border, borderRadius: 20, paddingHorizontal: 21, paddingTop: 18, paddingBottom: 8 },
  infoRow: { minHeight: 73, flexDirection: "row", alignItems: "center", gap: 15 },
  infoIcon: { width: 37, height: 37, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  phoneIcon: { backgroundColor: "#28b65b" },
  usernameIcon: { backgroundColor: "#e49b14" },
  infoCopy: { flex: 1, minWidth: 0 },
  infoValue: { color: "#202226", fontSize: 17, lineHeight: 24 },
  infoHint: { color: "#858a92", fontSize: 14, lineHeight: 20, marginTop: 2 },
  channelCard: { minHeight: 72, flexDirection: "row", alignItems: "center", gap: 15, backgroundColor: chatVisual.surface, borderWidth: 1, borderColor: chatVisual.border, borderRadius: 20, paddingHorizontal: 21, marginTop: 17 },
  channelIcon: { backgroundColor: "#e99a14" },
  channelTitle: { flex: 1, color: "#202226", fontSize: 17 },
  addChannelButton: { minHeight: 42, justifyContent: "center", paddingHorizontal: 7 },
  addChannelText: { color: "#5793b4", fontSize: 17, fontWeight: "600" },
  errorText: { color: "#bf3542", fontSize: 13, lineHeight: 19, marginTop: 10, paddingHorizontal: 10 },
  modalBackdrop: { flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: "rgba(15,20,29,0.42)", padding: 22 },
  usernameModal: { width: "100%", maxWidth: 420, backgroundColor: "#fff", borderRadius: 22, padding: 20, shadowColor: "#152033", shadowOffset: { width: 0, height: 8 }, shadowOpacity: 0.18, shadowRadius: 20, elevation: 8 },
  modalHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 16 },
  modalTitle: { color: ink, fontSize: 18, fontWeight: "700" },
  usernameInputWrap: { minHeight: 52, flexDirection: "row", alignItems: "center", borderWidth: 1, borderColor: "#dce2e9", borderRadius: 15, paddingLeft: 14, paddingRight: 6 },
  usernameAt: { color: blue, fontSize: 18, fontWeight: "700", marginRight: 5 },
  usernameInput: { flex: 1, minWidth: 0, color: ink, fontSize: 16, paddingVertical: 10, outlineStyle: "none" as any },
  usernameSaveButton: { width: 38, height: 38, alignItems: "center", justifyContent: "center", borderRadius: 20, backgroundColor: blue, marginLeft: 5 },
});
