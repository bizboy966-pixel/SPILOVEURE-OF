import React from "react";
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useI18n } from "@/src/i18n";
import { chatVisual } from "./chatVisualTokens";
import { getDisplayNameColor, type DisplayNameColor } from "./chatAppearance";

type ProfileSettingsHomeProps = {
  username: string;
  accountUsername?: string;
  accounts?: ChatAccount[];
  accountsLoading?: boolean;
  switchingAccountId?: string | null;
  displayName?: string;
  phone?: string;
  chatUsername?: string;
  language?: string;
  photo?: string;
  displayNameColor?: DisplayNameColor;
  onOpen: (section: string) => void;
  onSwitchAccount?: (account: ChatAccount) => void;
  onManageAccounts?: () => void;
  onPhotoView?: () => void;
  onPhotoChange?: () => void;
  dark?: boolean;
};

type ChatAccount = {
  session_id: string;
  active: boolean;
  user: {
    id: string;
    username: string;
    chat_username?: string;
    full_name?: string;
    profile_name?: string;
    profile_first_name?: string;
    profile_photo?: string;
  };
};

const settingsSections = [
  {
    title: "chat.settings.account",
    description: "chat.settings.account_desc",
    icon: "person-circle-outline",
    color: "#1699d3",
    slug: "compte",
    target: "Compte",
  },
  {
    title: "chat.settings.chats",
    description: "chat.settings.chats_desc",
    icon: "chatbox-ellipses",
    color: "#e89b15",
    slug: "parametres-echanges",
    target: "Paramètres des échanges",
  },
  {
    title: "chat.settings.privacy",
    description: "chat.settings.privacy_desc",
    icon: "key",
    color: "#31b957",
    slug: "confidentialite-securite",
    target: "Confidentialité",
  },
  {
    title: "chat.settings.notifications",
    description: "chat.settings.notifications_desc",
    icon: "volume-high",
    color: "#e7505d",
    slug: "notifications",
    target: "Notifications",
  },
  {
    title: "chat.settings.storage",
    description: "chat.settings.storage_desc",
    icon: "pie-chart",
    color: "#477ee8",
    slug: "donnees-stockage",
    target: "Stockage et données",
  },
  {
    title: "chat.settings.folders",
    description: "chat.settings.folders_desc",
    icon: "folder",
    color: "#159ce2",
    slug: "dossiers-echanges",
    target: "Dossiers d’échanges",
  },
  {
    title: "chat.settings.devices",
    description: "chat.settings.devices_desc",
    icon: "laptop",
    color: "#21aabd",
    slug: "appareils",
    target: "Appareils connectés",
  },
  {
    title: "chat.settings.energy",
    description: "chat.settings.energy_desc",
    icon: "battery-half",
    color: "#e98223",
    slug: "economie-energie",
  },
  {
    title: "chat.settings.language",
    description: "chat.settings.language_desc",
    icon: "globe",
    color: "#ad52d4",
    slug: "langue",
    target: "Langue de l’application",
  },
] as const;

export default function ProfileSettingsHome({
  username,
  accountUsername,
  accounts = [],
  accountsLoading = false,
  switchingAccountId,
  displayName,
  phone,
  chatUsername,
  language,
  photo,
  displayNameColor = "default",
  onOpen,
  onSwitchAccount,
  onManageAccounts,
  onPhotoView,
  onPhotoChange,
  dark = false,
}: ProfileSettingsHomeProps) {
  const { t } = useI18n();
  const name = displayName?.trim() || username.trim();
  const initials = name.slice(0, 1).toLocaleUpperCase() || "?";
  const principalAccount = accountUsername?.trim() || username;
  const handle = chatUsername?.trim() || username;
  const visibleAccounts: ChatAccount[] = accounts.length
    ? [...accounts].sort((first, second) => Number(second.active) - Number(first.active))
    : [{
      session_id: "current",
      active: true,
      user: {
        id: "current",
        username: principalAccount,
        full_name: name,
        profile_photo: photo,
      },
    }];

  return (
    <ScrollView
      style={[styles.screen, dark && styles.screenDark]}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
      contentInsetAdjustmentBehavior="automatic"
    >
      <View style={styles.settingsContent}>
        <View style={styles.settingsIdentity}>
          <View style={styles.settingsAvatarButton}>
            <Pressable
              onPress={onPhotoView}
              disabled={!onPhotoView || !photo}
              accessibilityRole={photo ? "button" : undefined}
              accessibilityLabel={`Agrandir la photo de profil de ${username}`}
              style={({ pressed }) => [styles.settingsAvatarImage, pressed && styles.avatarPressed]}
              testID="profile-settings-photo-view"
            >
              {photo ? (
                <Image source={{ uri: photo }} style={styles.settingsAvatarImage} />
              ) : (
                <View style={styles.settingsAvatarFallback}>
                  <Text style={styles.settingsAvatarInitial}>{initials}</Text>
                </View>
              )}
            </Pressable>
            {onPhotoChange ? (
              <Pressable
                onPress={onPhotoChange}
                accessibilityRole="button"
                accessibilityLabel="Modifier la photo de profil"
                style={({ pressed }) => [styles.settingsCameraBadge, pressed && styles.avatarPressed]}
                testID="profile-settings-photo-change"
              >
                <Ionicons name="camera" size={15} color="#fff" />
              </Pressable>
            ) : null}
          </View>
          <Text style={[styles.settingsDisplayName, { color: getDisplayNameColor(displayNameColor) }, dark && styles.textBright]} numberOfLines={2}>{name}</Text>
          <Text style={[styles.settingsContactLine, dark && styles.textMutedDark]} numberOfLines={2}>
            {[phone?.trim(), `@${handle}`].filter(Boolean).join("  ·  ")}
          </Text>
        </View>

        <View style={[styles.accountsCard, dark && styles.cardDark]}>
          <View style={styles.accountsHeading}>
            <Text style={[styles.groupHeading, styles.accountsTitle]}>{t("chat.settings.accounts")}</Text>
            {accountsLoading ? <ActivityIndicator size="small" color={colors.blue} /> : null}
            {onManageAccounts ? (
              <Pressable
                onPress={onManageAccounts}
                accessibilityRole="button"
                accessibilityLabel={t("chat.settings.manage_accounts")}
                testID="profile-settings-manage-accounts"
                style={({ pressed }) => [styles.manageAccountsButton, pressed && styles.rowPressed]}
              >
                <Ionicons name="add-circle-outline" size={21} color={colors.blue} />
                <Text style={styles.manageAccountsText}>{t("chat.settings.manage_accounts")}</Text>
              </Pressable>
            ) : null}
          </View>
          {visibleAccounts.map((account, index) => {
            const accountName = [account.user.profile_name, account.user.profile_first_name].filter(Boolean).join(" ")
              || account.user.full_name || account.user.chat_username || account.user.username;
            const accountHandle = account.user.chat_username || account.user.username;
            const switching = switchingAccountId === account.session_id;
            const currentPhoto = account.user.profile_photo || (account.session_id === "current" ? photo : undefined);
            return <Pressable
              key={account.session_id}
              onPress={() => account.active
                ? onOpen("Compte")
                : onSwitchAccount?.(account)}
              disabled={!account.active && (!onSwitchAccount || !!switchingAccountId)}
              accessibilityRole="button"
              accessibilityLabel={account.active
                ? `${accountName}, ${t("chat.settings.active_account")}`
                : `${t("chat.settings.switch_account")}: ${accountName}`}
              testID={account.active
                ? "profile-settings-primary-account"
                : `profile-settings-account-${account.user.id}`}
              style={({ pressed }) => [
                styles.accountLink,
                index < visibleAccounts.length - 1 && styles.accountLinkBorder,
                pressed && styles.rowPressed,
              ]}
            >
              <View style={styles.accountAvatar}>
                {currentPhoto
                  ? <Image source={{ uri: currentPhoto }} style={styles.accountAvatarImage} />
                  : <Text style={styles.accountAvatarInitial}>{accountName.slice(0, 1).toLocaleUpperCase() || "?"}</Text>}
              </View>
              <View style={styles.accountCopy}>
                <Text style={[styles.accountName, dark && styles.textBright]} numberOfLines={1}>{accountName}</Text>
                <Text style={[styles.accountDescription, dark && styles.textMutedDark]} numberOfLines={1}>
                  {account.active ? t("chat.settings.active_account") : `@${accountHandle}`}
                </Text>
              </View>
              {switching
                ? <ActivityIndicator size="small" color={colors.blue} />
                : <Ionicons name="chevron-forward" size={21} color={account.active ? colors.chevron : colors.blue} />}
            </Pressable>;
          })}
        </View>

        <View style={[styles.settingsListCard, dark && styles.cardDark]}>
          {settingsSections.map((section, index) => {
            const target = "target" in section ? section.target : undefined;
            return <Pressable
              key={section.slug}
              testID={`profile-settings-row-${section.slug}`}
              onPress={target ? () => onOpen(target) : undefined}
              disabled={!target}
              accessibilityRole={target ? "button" : undefined}
              accessibilityLabel={`${t(section.title)}. ${section.slug === "langue" ? language || t(section.description) : t(section.description)}`}
              style={({ pressed }) => [
                styles.settingsRow,
                index === settingsSections.length - 1 && styles.settingsLastRow,
                pressed && styles.rowPressed,
              ]}
            >
              <View style={[styles.settingsRowIcon, { backgroundColor: section.color }]}>
                <Ionicons name={section.icon as any} size={21} color="#fff" />
              </View>
              <View style={styles.settingsRowCopy}>
                <Text style={[styles.settingsRowTitle, dark && styles.textBright]} numberOfLines={1}>{t(section.title)}</Text>
                <Text style={[styles.settingsRowDescription, dark && styles.textMutedDark]} numberOfLines={2}>
                  {section.slug === "langue" ? language || t(section.description) : t(section.description)}
                </Text>
              </View>
            </Pressable>;
          })}
        </View>
      </View>
    </ScrollView>
  );
}

const colors = {
  canvas: chatVisual.canvas,
  paper: chatVisual.surface,
  white: "#ffffff",
  ink: chatVisual.ink,
  muted: chatVisual.muted,
  blue: chatVisual.brand,
  blueSoft: chatVisual.surfaceBlue,
  gold: chatVisual.gold,
  line: chatVisual.border,
  chevron: "#a4b0bf",
};

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: 18,
    paddingTop: 20,
    paddingBottom: 120,
  },
  content: {
    width: "100%",
    maxWidth: 620,
    alignSelf: "center",
  },
  contentCompact: {
    maxWidth: 480,
  },
  headingBlock: {
    marginBottom: 17,
    paddingHorizontal: 3,
  },
  eyebrow: {
    color: colors.blue,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1.8,
    marginBottom: 5,
  },
  title: {
    color: colors.ink,
    fontSize: 27,
    fontWeight: "800",
    letterSpacing: -0.6,
  },
  identityCard: {
    minHeight: 98,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.paper,
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: 19,
    paddingHorizontal: 18,
    paddingVertical: 15,
    marginBottom: 16,
    shadowColor: "#536987",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.04,
    shadowRadius: 10,
    elevation: 1,
  },
  avatarButton: {
    width: 64,
    height: 64,
    borderRadius: 32,
    marginRight: 14,
  },
  avatarPressed: {
    opacity: 0.78,
  },
  avatarImage: {
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: 2,
    borderColor: "#f1e6cf",
  },
  avatarFallback: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 32,
    borderWidth: 2,
    borderColor: "#f1e6cf",
    backgroundColor: colors.blue,
  },
  avatarInitial: {
    color: colors.white,
    fontSize: 25,
    fontWeight: "800",
  },
  cameraBadge: {
    position: "absolute",
    right: -2,
    bottom: -1,
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.gold,
    borderWidth: 2,
    borderColor: colors.paper,
  },
  identityCopy: {
    flex: 1,
    minWidth: 0,
  },
  identityLabel: {
    color: colors.muted,
    fontSize: 12,
    fontWeight: "600",
    marginBottom: 4,
  },
  username: {
    color: colors.ink,
    fontSize: 18,
    fontWeight: "800",
  },
  identityMark: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 10,
    backgroundColor: "#f7f0e2",
  },
  menuCard: {
    overflow: "hidden",
    backgroundColor: colors.white,
    borderRadius: 19,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: 16,
    shadowColor: "#536987",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.055,
    shadowRadius: 16,
    elevation: 2,
  },
  row: {
    minHeight: 74,
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
    paddingVertical: 10,
  },
  lastRow: {
    borderBottomWidth: 0,
  },
  rowPressed: {
    opacity: 0.68,
  },
  rowIcon: {
    width: 38,
    height: 38,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
    backgroundColor: colors.blueSoft,
  },
  rowCopy: {
    flex: 1,
    minWidth: 0,
    paddingRight: 8,
  },
  rowTitle: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: "700",
  },
  rowDescription: {
    color: colors.muted,
    fontSize: 11,
    lineHeight: 17,
    marginTop: 3,
  },
  screenDark: { backgroundColor: "#111827" },
  cardDark: { backgroundColor: "#1b2635", borderColor: "#344153" },
  rowDark: { borderBottomColor: "#344153" },
  textBright: { color: "#f4f7fb" },
  textMutedDark: { color: "#b7c2d0" },
  footerAccent: {
    width: 43,
    height: 3,
    borderRadius: 2,
    alignSelf: "center",
    marginTop: 18,
    backgroundColor: colors.gold,
    opacity: 0.68,
  },
  settingsContent: { width: "100%", maxWidth: 560, alignSelf: "center", paddingTop: 18, paddingBottom: 20 },
  settingsIdentity: { alignItems: "center", paddingHorizontal: 14, marginBottom: 18 },
  settingsAvatarButton: { width: 112, height: 112, borderRadius: 56, marginBottom: 12 },
  settingsAvatarImage: { width: 112, height: 112, borderRadius: 56, borderWidth: 2, borderColor: "#fff" },
  settingsAvatarFallback: { flex: 1, alignItems: "center", justifyContent: "center", borderRadius: 56, backgroundColor: colors.blue },
  settingsAvatarInitial: { color: "#fff", fontSize: 40, fontWeight: "800" },
  settingsCameraBadge: { position: "absolute", right: -1, bottom: 1, width: 38, height: 38, alignItems: "center", justifyContent: "center", borderRadius: 19, backgroundColor: "#299edb", borderWidth: 3, borderColor: colors.canvas },
  settingsDisplayName: { color: colors.ink, fontSize: 23, lineHeight: 28, fontWeight: "800", textAlign: "center", letterSpacing: -0.35 },
  settingsContactLine: { color: colors.muted, fontSize: 14, lineHeight: 20, marginTop: 4, textAlign: "center" },
  accountsCard: { backgroundColor: colors.white, borderRadius: 20, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 20, paddingTop: 17, paddingBottom: 14, marginBottom: 14 },
  accountsHeading: { flexDirection: "row", alignItems: "center", gap: 9, marginBottom: 8 },
  groupHeading: { color: "#4b91b8", fontSize: 15, fontWeight: "700", marginBottom: 13 },
  accountsTitle: { flex: 1, marginBottom: 0 },
  manageAccountsButton: { flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4, paddingLeft: 8 },
  manageAccountsText: { color: colors.blue, fontSize: 12, fontWeight: "700" },
  accountLink: { minHeight: 57, flexDirection: "row", alignItems: "center", gap: 12 },
  accountLinkBorder: { borderBottomWidth: 1, borderBottomColor: colors.line },
  accountAvatar: { width: 36, height: 36, borderRadius: 18, overflow: "hidden", backgroundColor: "#e5effb", alignItems: "center", justifyContent: "center" },
  accountAvatarImage: { width: "100%", height: "100%" },
  accountAvatarInitial: { color: colors.blue, fontWeight: "800", fontSize: 15 },
  accountCopy: { flex: 1, minWidth: 0 },
  accountName: { color: colors.ink, fontSize: 15, fontWeight: "800" },
  accountDescription: { color: colors.muted, fontSize: 12, marginTop: 2 },
  settingsListCard: { backgroundColor: colors.white, borderRadius: 20, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 19, paddingVertical: 5 },
  settingsRow: { minHeight: 72, flexDirection: "row", alignItems: "center", paddingVertical: 9 },
  settingsLastRow: { borderBottomWidth: 0 },
  settingsRowIcon: { width: 37, height: 37, borderRadius: 11, alignItems: "center", justifyContent: "center", marginRight: 13 },
  settingsRowCopy: { flex: 1, minWidth: 0 },
  settingsRowTitle: { color: colors.ink, fontSize: 17, lineHeight: 22, fontWeight: "500" },
  settingsRowDescription: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 2 },
});
