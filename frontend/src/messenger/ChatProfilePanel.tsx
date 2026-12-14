import React, { useState } from "react";
import { AppState, Image, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import ProfilePhotoManager from "@/src/components/ProfilePhotoManager";
import ProfilePhotoViewer from "./ProfilePhotoViewer";
import ProfileSettingsPanel from "./ProfileSettingsPanel";
import ProfileEditInfoPanel from "./ProfileEditInfoPanel";
import ChatAppearanceSettings from "./ChatAppearanceSettings";
import PrivacySecuritySettings from "./PrivacySecuritySettings";
import { api } from "@/src/api";
import { getDisplayNameColor, mergeChatAppearance, readChatAppearanceCache, type DisplayNameColor } from "./chatAppearance";
import { chatVisual } from "./chatVisualTokens";

type ProfileUser = {
  id: string;
  username: string;
  account_username?: string;
  chat_username?: string;
  email?: string;
  phone?: string;
  country?: string;
  profile_photo?: string;
  full_name?: string;
  profile_name?: string;
  profile_first_name?: string;
  bio?: string;
};

type Props = {
  user: ProfileUser;
  onOpenContacts?: () => void;
  onOpenChats?: () => void;
  onAppearanceChange?: (value: "light" | "dark") => void;
  onReduceMotionChange?: (value: boolean) => void;
  onAccessCodeChange?: (enabled: boolean) => void;
};

type ProfileView = "profile" | "settings" | "edit" | "appearance" | "privacy";
type EditReturnView = "profile" | "settings";
type PublicationTab = "posts" | "archived";

const blue = chatVisual.brand;
const ink = chatVisual.ink;
const muted = chatVisual.muted;

export default function ChatProfilePanel(props: Props) {
  const { user } = props;
  const [view, setView] = useState<ProfileView>("profile");
  const [editReturnView, setEditReturnView] = useState<EditReturnView>("profile");
  const [publicationTab, setPublicationTab] = useState<PublicationTab>("posts");
  const [photoOpen, setPhotoOpen] = useState(false);
  const [photoViewerOpen, setPhotoViewerOpen] = useState(false);
  const [displayNameColor, setDisplayNameColor] = useState<DisplayNameColor>("default");
  const [appState, setAppState] = useState(AppState.currentState);
  const [publicationNotice, setPublicationNotice] = useState("");
  const [usernameCopyStatus, setUsernameCopyStatus] = useState<"copied" | "error" | "">("");
  const [settingsSubsectionOpen, setSettingsSubsectionOpen] = useState(false);

  React.useEffect(() => {
    const subscription = AppState.addEventListener("change", setAppState);
    return () => subscription.remove();
  }, []);
  React.useEffect(() => {
    let active = true;
    const load = async () => {
      const [server, cache] = await Promise.all([
        api.get<{ display_name_color?: DisplayNameColor }>("/messenger/settings").catch(() => undefined),
        readChatAppearanceCache(user.id),
      ]);
      if (active) setDisplayNameColor(mergeChatAppearance(server, cache).display_name_color);
    };
    void load();
    return () => { active = false; };
  }, [user.id]);
  React.useEffect(() => {
    if (!usernameCopyStatus) return;
    const timer = setTimeout(() => setUsernameCopyStatus(""), 1600);
    return () => clearTimeout(timer);
  }, [usernameCopyStatus]);

  const copyUsername = async () => {
    try {
      await Clipboard.setStringAsync(`@${handle}`);
      setUsernameCopyStatus("copied");
    } catch {
      setUsernameCopyStatus("error");
    }
  };

  const displayName = [user.profile_name, user.profile_first_name].filter(Boolean).join(" ")
    || user.full_name?.trim()
    || user.account_username
    || user.username;
  const handle = user.chat_username || user.username;
  const initials = displayName.trim().slice(0, 1).toLocaleUpperCase() || "?";
  const online = appState === "active";
  const openEditInfo = (returnTo: EditReturnView) => {
    setEditReturnView(returnTo);
    setView("edit");
  };
  const openSettings = () => {
    setSettingsSubsectionOpen(false);
    setView("settings");
  };

  if (view === "edit") {
    return <ProfileEditInfoPanel user={user} onBack={() => setView(editReturnView)} />;
  }

  if (view === "appearance") {
    return (
      <ChatAppearanceSettings
        userId={user.id}
        displayName={displayName}
        onBack={() => setView("settings")}
        onAppearanceChange={props.onAppearanceChange}
        onDisplayNameColorChange={setDisplayNameColor}
      />
    );
  }

  if (view === "privacy") {
    return (
      <PrivacySecuritySettings
        userId={user.id}
        onBack={() => setView("settings")}
        onAccessCodeChange={props.onAccessCodeChange}
      />
    );
  }

  if (view === "settings") {
    return (
      <View style={styles.settingsScreen}>
        {!settingsSubsectionOpen ? (
          <View style={styles.settingsHeader}>
            <TouchableOpacity
              onPress={() => setView("profile")}
              accessibilityRole="button"
              accessibilityLabel="Retour au profil"
              style={styles.backButton}
            >
              <Ionicons name="arrow-back" size={20} color={blue} />
            </TouchableOpacity>
            <Text style={styles.settingsTitle}>Paramètres</Text>
          </View>
        ) : null}
        <ProfileSettingsPanel
          key="settings"
          {...props}
          onNestedSectionChange={setSettingsSubsectionOpen}
          onOpenProfileEdit={() => openEditInfo("settings")}
          onOpenConversationSettings={() => setView("appearance")}
          onOpenPrivacySecuritySettings={() => setView("privacy")}
          displayNameColor={displayNameColor}
        />
      </View>
    );
  }

  return (
    <View style={styles.root} testID="chat-profile-page">
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        testID="chat-profile-scroll"
      >
        <View style={styles.profileIntro}>
          <TouchableOpacity
            style={styles.avatarWrap}
            onPress={() => setPhotoViewerOpen(true)}
            disabled={!user.profile_photo}
            accessibilityRole={user.profile_photo ? "button" : undefined}
            accessibilityLabel={`Agrandir la photo de profil de ${displayName}`}
            testID="chat-profile-photo-view"
          >
            {user.profile_photo ? (
              <Image source={{ uri: user.profile_photo }} style={styles.avatar} />
            ) : (
              <View style={styles.avatarFallback}>
                <Text style={styles.avatarInitial}>{initials}</Text>
              </View>
            )}
          </TouchableOpacity>
          <Text style={[styles.name, { color: getDisplayNameColor(displayNameColor) }]} numberOfLines={2}>{displayName}</Text>
          <View style={styles.presenceLine}>
            <View style={[styles.presenceDot, online ? styles.presenceDotOnline : styles.presenceDotOffline]} />
            <Text style={styles.presenceText}>{online ? "En ligne" : "Hors ligne"}</Text>
          </View>
        </View>

        <View style={styles.actions}>
          <TouchableOpacity
            style={styles.actionCard}
            onPress={() => setPhotoOpen(true)}
            accessibilityRole="button"
            accessibilityLabel="Définir ou remplacer la photo de profil"
            testID="chat-profile-set-photo"
          >
            <Ionicons name="camera-outline" size={26} color="#101820" />
            <Text style={styles.actionLabel}>Définir</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.actionCard}
            onPress={() => openEditInfo("profile")}
            accessibilityRole="button"
            testID="chat-profile-edit-info"
          >
            <Ionicons name="create-outline" size={26} color="#101820" />
            <Text style={styles.actionLabel}>Modifier les infos</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.actionCard}
            onPress={openSettings}
            accessibilityRole="button"
            testID="chat-profile-open-settings"
          >
            <Ionicons name="settings-outline" size={26} color="#101820" />
            <Text style={styles.actionLabel}>Paramètres</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.infoCard}>
          <View style={styles.infoBlock}>
            <Text style={styles.infoValue}>{user.phone?.trim() || "Non renseigné"}</Text>
            <Text style={styles.infoLabel}>Mobile</Text>
          </View>
          <View style={styles.infoBlock}>
            <Text style={styles.bioValue}>{user.bio?.trim() || "Aucune bio renseignée"}</Text>
            <Text style={styles.infoLabel}>Bio</Text>
          </View>
          <View style={[styles.infoBlock, styles.lastInfoBlock]}>
            <View style={styles.usernameDetails}>
              <Text style={styles.infoValue}>@{handle}</Text>
              <Text style={styles.infoLabel}>Nom d’utilisateur</Text>
            </View>
            <TouchableOpacity
              onPress={() => void copyUsername()}
              accessibilityRole="button"
              accessibilityLabel="Copier le nom d’utilisateur"
              style={styles.copyUsernameButton}
              testID="chat-profile-copy-username"
            >
              <Ionicons
                name={usernameCopyStatus === "copied" ? "checkmark-circle" : usernameCopyStatus === "error" ? "alert-circle-outline" : "copy-outline"}
                size={17}
                color={usernameCopyStatus === "error" ? "#c54545" : blue}
              />
              <Text style={[styles.copyUsernameText, usernameCopyStatus === "error" && styles.copyUsernameError]}>
                {usernameCopyStatus === "copied" ? "Copié" : usernameCopyStatus === "error" ? "Échec" : "Copier"}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        <View style={styles.publicationSection}>
          <View style={styles.publicationTabs} accessibilityRole="tablist">
            <TouchableOpacity
              onPress={() => { setPublicationTab("posts"); setPublicationNotice(""); }}
              style={[styles.publicationTab, publicationTab === "posts" && styles.publicationTabSelected]}
              accessibilityRole="tab"
              accessibilityState={{ selected: publicationTab === "posts" }}
              testID="chat-profile-publications-tab"
            >
              <Text style={[styles.publicationTabText, publicationTab === "posts" && styles.publicationTabTextSelected]}>Publications</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => { setPublicationTab("archived"); setPublicationNotice(""); }}
              style={[styles.publicationTab, publicationTab === "archived" && styles.publicationTabSelected]}
              accessibilityRole="tab"
              accessibilityState={{ selected: publicationTab === "archived" }}
              testID="chat-profile-archived-tab"
            >
              <Text style={[styles.publicationTabText, publicationTab === "archived" && styles.publicationTabTextSelected]}>Publications archivées</Text>
            </TouchableOpacity>
          </View>

          {publicationTab === "posts" && (
            <TouchableOpacity
              style={styles.addPublication}
              onPress={() => setPublicationNotice("La création des publications sera configurée dans une prochaine étape.")}
              accessibilityRole="button"
              testID="chat-profile-add-publication"
            >
              <Ionicons name="camera-outline" size={20} color="#fff" />
              <Text style={styles.addPublicationText}>Ajouter une publication</Text>
            </TouchableOpacity>
          )}

          {publicationNotice ? <Text style={styles.notice}>{publicationNotice}</Text> : null}
          <View style={styles.emptyPublication}>
            <View style={styles.emptyIcon}>
              <Ionicons name={publicationTab === "posts" ? "images-outline" : "archive-outline"} size={26} color="#8d98a8" />
            </View>
            <Text style={styles.emptyTitle}>
              {publicationTab === "posts" ? "Aucune publication" : "Aucune publication archivée"}
            </Text>
            <Text style={styles.emptyDescription}>
              {publicationTab === "posts"
                ? "Vos publications apparaîtront ici."
                : "Les publications archivées apparaîtront ici."}
            </Text>
          </View>
        </View>
      </ScrollView>
      <ProfilePhotoManager mode="chat" visible={photoOpen} onClose={() => setPhotoOpen(false)} />
      <ProfilePhotoViewer
        photo={photoViewerOpen && user.profile_photo ? { uri: user.profile_photo, label: displayName } : null}
        onClose={() => setPhotoViewerOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, backgroundColor: chatVisual.canvas },
  content: { paddingHorizontal: 17, paddingTop: 25, paddingBottom: 34 },
  profileIntro: { alignItems: "center", paddingHorizontal: 12 },
  avatarWrap: {
    width: 124,
    height: 124,
    borderRadius: 62,
    overflow: "hidden",
    backgroundColor: "#e4e7ed",
    borderWidth: 2,
    borderColor: chatVisual.gold,
  },
  avatar: { width: "100%", height: "100%" },
  avatarFallback: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: chatVisual.surfaceBlue },
  avatarInitial: { color: blue, fontWeight: "800", fontSize: 46 },
  name: { color: ink, fontSize: 25, fontWeight: "800", textAlign: "center", marginTop: 17, letterSpacing: -0.5 },
  presenceLine: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, marginTop: 6 },
  presenceDot: { width: 9, height: 9, borderRadius: 5 },
  presenceDotOnline: { backgroundColor: chatVisual.success },
  presenceDotOffline: { backgroundColor: "#9aa2ad" },
  presenceText: { color: muted, fontSize: 15 },
  actions: { flexDirection: "row", gap: 9, marginTop: 24 },
  actionCard: {
    flex: 1,
    minWidth: 0,
    minHeight: 70,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: chatVisual.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: chatVisual.border,
    paddingHorizontal: 4,
    paddingVertical: 9,
  },
  actionLabel: { color: "#17191d", fontSize: 12, fontWeight: "600", textAlign: "center", marginTop: 3 },
  infoCard: {
    backgroundColor: chatVisual.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: chatVisual.border,
    paddingHorizontal: 21,
    paddingTop: 15,
    marginTop: 18,
  },
  infoBlock: { paddingTop: 1, paddingBottom: 14 },
  lastInfoBlock: { paddingBottom: 17, flexDirection: "row", alignItems: "center", gap: 10 },
  usernameDetails: { flex: 1, minWidth: 0 },
  copyUsernameButton: { minHeight: 38, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, borderRadius: 13, backgroundColor: "#edf4ff", paddingHorizontal: 11 },
  copyUsernameText: { color: blue, fontSize: 12, fontWeight: "700" },
  copyUsernameError: { color: "#c54545" },
  infoValue: { color: ink, fontSize: 17, lineHeight: 24 },
  bioValue: { color: ink, fontSize: 15, lineHeight: 23 },
  infoLabel: { color: muted, fontSize: 14, lineHeight: 20, marginTop: 3 },
  publicationSection: { marginTop: 23 },
  publicationTabs: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    padding: 5,
    borderRadius: 26,
    backgroundColor: chatVisual.surface,
    borderWidth: 1,
    borderColor: chatVisual.border,
  },
  publicationTab: { flex: 1, minHeight: 38, alignItems: "center", justifyContent: "center", borderRadius: 21, paddingHorizontal: 7 },
  publicationTabSelected: { backgroundColor: "#e3eff7" },
  publicationTabText: { color: "#7c8188", fontSize: 13, fontWeight: "700", textAlign: "center" },
  publicationTabTextSelected: { color: "#438bb5" },
  addPublication: {
    minHeight: 48,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 16,
    borderRadius: 25,
    paddingHorizontal: 22,
    backgroundColor: blue,
  },
  addPublicationText: { color: "#fff", fontSize: 14, fontWeight: "700" },
  notice: { color: "#536274", fontSize: 12, lineHeight: 18, textAlign: "center", marginTop: 10, paddingHorizontal: 12 },
  emptyPublication: { minHeight: 180, alignItems: "center", justifyContent: "center", paddingHorizontal: 20, marginTop: 8 },
  emptyIcon: { width: 54, height: 54, alignItems: "center", justifyContent: "center", borderRadius: 18, backgroundColor: "#e8ebf0" },
  emptyTitle: { color: ink, fontSize: 15, fontWeight: "700", marginTop: 12 },
  emptyDescription: { color: muted, fontSize: 13, lineHeight: 19, textAlign: "center", marginTop: 5 },
  settingsScreen: { flex: 1, minHeight: 0, backgroundColor: chatVisual.canvas },
  settingsHeader: {
    minHeight: 63,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 18,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: chatVisual.border,
  },
  backButton: { width: 40, height: 40, alignItems: "center", justifyContent: "center", borderRadius: 14, backgroundColor: chatVisual.surfaceBlue },
  settingsTitle: { color: ink, fontSize: 19, fontWeight: "800" },
});
