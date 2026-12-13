import React, { useEffect, useState } from "react";
import { ActivityIndicator, Image, Modal, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { api } from "@/src/api";
import { messengerApi } from "./api";
import type { Conversation, ConversationPermissions, Person } from "./types";
import NotificationSettingsPanel from "./NotificationSettingsPanel";
import { chatVisual } from "./chatVisualTokens";

const blue = chatVisual.brand, ink = chatVisual.ink, muted = chatVisual.muted;
export default function ConversationDetails({ conversation, userId, onClose, onChanged }: {
  conversation: Conversation; userId: string; onClose: () => void; onChanged: () => void;
}) {
  const [title, setTitle] = useState(conversation.title);
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [inviteUrl, setInviteUrl] = useState("");
  const [permissions, setPermissions] = useState<ConversationPermissions>(
    conversation.permissions || { send_messages: conversation.kind === "channel" ? "admins" : "all", add_members: false, edit_info: false },
  );
  const isAdmin = conversation.admins.includes(userId) || conversation.owner_id === userId;
  const canInvite = isAdmin || !!permissions.add_members;
  const canEditInfo = isAdmin || (conversation.kind === "group" && permissions.edit_info);
  useEffect(() => {
    setPermissions(conversation.permissions || {
      send_messages: conversation.kind === "channel" ? "admins" : "all", add_members: false, edit_info: false,
    });
  }, [conversation.id, conversation.permissions]);
  useEffect(() => {
    setInviteUrl("");
    setNotice("");
  }, [conversation.id]);
  useEffect(() => {
    if (query.trim().length < 2) { setPeople([]); return; }
    let live = true;
    const timer = setTimeout(() => messengerApi.people(query.trim()).then(list => live && setPeople(list.filter(p => !conversation.members.includes(p.id)))).catch(e => live && setError(e?.detail || "Recherche impossible.")), 250);
    return () => { live = false; clearTimeout(timer); };
  }, [query, conversation.members]);
  const run = async (job: () => Promise<any>) => {
    setBusy(true); setError("");
    try { await job(); onChanged(); } catch (e: any) { setError(e?.detail || "Action impossible."); } finally { setBusy(false); }
  };
  const memberAction = (id: string, action: string) => run(() => api.post(`/messenger/conversations/${encodeURIComponent(conversation.id)}/members`, { user_id: id, action }));
  const rename = () => run(async () => { await messengerApi.patchConversation(conversation.id, { title: title.trim() }); });
  const changePermission = (patch: Partial<ConversationPermissions>) => {
    const next = { ...permissions, ...patch };
    run(async () => {
      const updated = await messengerApi.patchConversation(conversation.id, { permissions: next });
      setPermissions(updated.permissions || next);
    });
  };
  const createInvite = () => run(async () => {
    const { token } = await api.post<{ token: string }>(`/messenger/conversations/${encodeURIComponent(conversation.id)}/invite-link`, {});
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    setInviteUrl(`${origin}/messenger?invite=${encodeURIComponent(token)}`);
    setNotice("");
  });
  const revokeInvite = () => run(async () => {
    await api.delete(`/messenger/conversations/${encodeURIComponent(conversation.id)}/invite-link`);
    setInviteUrl("");
  });
  const copyInvite = async () => {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setNotice("Lien copié.");
    } catch { setNotice("Sélectionnez le lien pour le copier."); }
  };
  const leaveOrDelete = () => {
    if (typeof window !== "undefined" && !window.confirm(conversation.owner_id === userId ? "Supprimer définitivement cette conversation ?" : "Quitter cette conversation ?")) return;
    run(() => conversation.owner_id === userId
      ? api.delete(`/messenger/conversations/${encodeURIComponent(conversation.id)}`)
      : api.post(`/messenger/conversations/${encodeURIComponent(conversation.id)}/leave`)).then(onClose);
  };
  return <Modal visible transparent animationType="slide" onRequestClose={onClose}>
    <View style={styles.overlay}><View style={styles.sheet}>
      <View style={styles.grabber} /><View style={styles.head}><Text style={styles.title}>Détails de la conversation</Text><TouchableOpacity onPress={onClose}><Ionicons name="close" size={22} color={muted} /></TouchableOpacity></View>
      <ScrollView contentContainerStyle={{ paddingBottom: 18 }}>
        <View style={styles.convoIntro}><View style={styles.bigAvatar}><Text style={styles.bigAvatarLetter}>{conversation.title.slice(0, 1).toUpperCase()}</Text></View>
          {canEditInfo && conversation.kind !== "private" ? <><TextInput value={title} onChangeText={setTitle} style={styles.renameInput} /><TouchableOpacity onPress={rename} disabled={busy}><Text style={styles.link}>Enregistrer le nom</Text></TouchableOpacity></> : <Text style={styles.convoTitle} numberOfLines={2}>{conversation.title}</Text>}
          <Text style={styles.sub}>{conversation.kind === "private" ? "Conversation privée" : `${conversation.members.length} membres · ${conversation.kind === "channel" ? "Canal" : "Groupe"}`}</Text>
        </View>
        <View style={styles.preferenceRow}>
          <TouchableOpacity onPress={() => run(() => messengerApi.patchConversation(conversation.id, { muted: !conversation.muted }))} style={styles.preference}><Ionicons name={conversation.muted ? "notifications-off-outline" : "notifications-outline"} size={20} color={blue} /><Text style={styles.preferenceText}>{conversation.muted ? "Activer le son" : "Mettre en sourdine"}</Text></TouchableOpacity>
          <TouchableOpacity onPress={() => run(() => messengerApi.patchConversation(conversation.id, { archived: !conversation.archived }))} style={styles.preference}><Ionicons name="archive-outline" size={20} color={blue} /><Text style={styles.preferenceText}>{conversation.archived ? "Désarchiver" : "Archiver"}</Text></TouchableOpacity>
        </View>
        {conversation.kind === "private" && !conversation.is_saved && <View style={{ backgroundColor: "#f5f8ff", borderRadius: 14, padding: 12, marginBottom: 12 }}>
          <Text style={{ color: ink, fontSize: 14, fontWeight: "800" }}>Messages éphémères</Text>
          <Text style={{ color: muted, fontSize: 12, lineHeight: 17, marginTop: 4 }}>Le délai s’applique uniquement aux nouveaux messages. L’historique déjà envoyé reste intact.</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 9 }}>
            {[{ value: 0, label: "Désactivé" }, { value: 86400, label: "24 h" }, { value: 604800, label: "7 jours" }, { value: 7776000, label: "90 jours" }].map(option => {
              const selected = (conversation.disappearing_seconds || 0) === option.value;
              return <TouchableOpacity key={option.value} onPress={() => run(() => messengerApi.patchConversation(conversation.id, { disappearing_seconds: option.value }))} accessibilityRole="radio" accessibilityState={{ selected }} testID={`conversation-disappearing-${option.value}`} style={{ minHeight: 34, borderRadius: 18, borderWidth: 1, borderColor: selected ? blue : "#dbe4f0", backgroundColor: selected ? "#e8f0ff" : "#fff", paddingHorizontal: 11, justifyContent: "center" }}>
                <Text style={{ color: selected ? blue : muted, fontSize: 12, fontWeight: "700" }}>{option.label}</Text>
              </TouchableOpacity>;
            })}
          </View>
        </View>}
        <NotificationSettingsPanel userId={userId} conversationId={conversation.id} />
        {conversation.kind === "channel" && <View style={styles.publicSection}>
          {isAdmin ? <TouchableOpacity onPress={() => run(() => messengerApi.patchConversation(conversation.id, { is_public: !conversation.is_public }))} style={styles.publicToggle} accessibilityRole="checkbox" accessibilityState={{ checked: !!conversation.is_public }} testID="messenger-channel-public-toggle">
            <Ionicons name={conversation.is_public ? "checkbox" : "square-outline"} size={20} color={conversation.is_public ? blue : muted} />
            <View style={{ flex: 1 }}><Text style={styles.memberName}>Canal public</Text><Text style={styles.sub}>{conversation.is_public ? "Visible dans la découverte" : "Privé, accessible aux membres uniquement"}</Text></View>
          </TouchableOpacity> : <Text style={styles.sub}>{conversation.is_public ? "Canal public" : "Canal privé"}</Text>}
        </View>}
        {(conversation.kind === "group" || conversation.kind === "channel") && <View style={styles.publicSection}>
          <Text style={styles.section}>Lien d’invitation</Text>
          {inviteUrl ? <>
            <TextInput value={inviteUrl} editable={false} selectTextOnFocus multiline style={styles.inviteInput} accessibilityLabel="Lien d’invitation" />
            <View style={styles.inviteActions}>
              <TouchableOpacity onPress={copyInvite} style={styles.inviteButton}><Ionicons name="copy-outline" size={16} color={blue} /><Text style={styles.link}>Copier</Text></TouchableOpacity>
              {isAdmin && <TouchableOpacity onPress={revokeInvite} style={styles.inviteButton}><Ionicons name="link-outline" size={16} color="#c7464e" /><Text style={styles.danger}>Révoquer</Text></TouchableOpacity>}
            </View>
            {notice ? <Text style={styles.notice}>{notice}</Text> : null}
          </> : canInvite ? <TouchableOpacity onPress={createInvite} disabled={busy} style={styles.inviteButton}><Ionicons name="link-outline" size={17} color={blue} /><Text style={styles.link}>Créer un lien à partager</Text></TouchableOpacity> : <Text style={styles.sub}>Un administrateur peut créer un lien d’invitation.</Text>}
        </View>}
        {conversation.kind === "group" && isAdmin && <View style={styles.permissionsBox}>
          <Text style={styles.section}>Permissions du groupe</Text>
          <TouchableOpacity onPress={() => changePermission({ send_messages: permissions.send_messages === "all" ? "admins" : "all" })} style={styles.permissionRow} disabled={busy} accessibilityRole="checkbox" accessibilityState={{ checked: permissions.send_messages === "admins" }}>
            <Ionicons name={permissions.send_messages === "admins" ? "checkbox" : "square-outline"} size={20} color={blue} />
            <View style={styles.permissionCopy}><Text style={styles.memberName}>Seuls les admins envoient</Text><Text style={styles.sub}>Les autres membres peuvent consulter le groupe.</Text></View>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => changePermission({ add_members: !permissions.add_members })} style={styles.permissionRow} disabled={busy} accessibilityRole="checkbox" accessibilityState={{ checked: permissions.add_members }}>
            <Ionicons name={permissions.add_members ? "checkbox" : "square-outline"} size={20} color={blue} />
            <View style={styles.permissionCopy}><Text style={styles.memberName}>Les membres peuvent inviter</Text><Text style={styles.sub}>Autorise aussi la création d’un lien d’invitation.</Text></View>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => changePermission({ edit_info: !permissions.edit_info })} style={styles.permissionRow} disabled={busy} accessibilityRole="checkbox" accessibilityState={{ checked: permissions.edit_info }}>
            <Ionicons name={permissions.edit_info ? "checkbox" : "square-outline"} size={20} color={blue} />
            <View style={styles.permissionCopy}><Text style={styles.memberName}>Les membres peuvent modifier les infos</Text><Text style={styles.sub}>Nom et informations du groupe.</Text></View>
          </TouchableOpacity>
        </View>}
        {(conversation.kind === "group" || conversation.kind === "channel") && <>
          <Text style={styles.section}>{conversation.kind === "channel" ? "Abonnés" : "Membres"} · {conversation.member_profiles.length}</Text>
          {conversation.member_profiles.map(person => {
            const admin = conversation.admins.includes(person.id) || conversation.owner_id === person.id;
            return <View key={person.id} style={styles.memberRow}><View style={styles.avatar}>{person.avatar ? <Image source={{ uri: person.avatar }} style={styles.avatarImage} /> : <Text style={styles.avatarText}>{person.username.slice(0, 1).toUpperCase()}</Text>}</View><View style={{ flex: 1 }}><Text style={styles.memberName}>{person.username}</Text><Text style={styles.sub}>{admin ? "Administrateur" : "Membre"}</Text></View>
              {isAdmin && person.id !== conversation.owner_id && <View style={styles.memberActions}>
                <TouchableOpacity onPress={() => memberAction(person.id, admin ? "demote" : "promote")}><Text style={styles.link}>{admin ? "Rétrograder" : "Promouvoir"}</Text></TouchableOpacity>
                <TouchableOpacity onPress={() => memberAction(person.id, "remove")}><Text style={styles.danger}>Retirer</Text></TouchableOpacity>
              </View>}
            </View>;
          })}
          {canInvite && conversation.members.length >= 200 && <Text style={styles.error}>La limite de 200 membres est atteinte.</Text>}
          {canInvite && conversation.members.length < 200 && <><Text style={styles.section}>Ajouter un membre ou un abonné</Text><TextInput value={query} onChangeText={setQuery} placeholder="Rechercher un membre" style={styles.search} />
            {people.map(person => <TouchableOpacity key={person.id} onPress={() => memberAction(person.id, "add")} style={styles.memberRow}><View style={styles.avatar}><Text style={styles.avatarText}>{person.username.slice(0, 1).toUpperCase()}</Text></View><Text style={[styles.memberName, { flex: 1 }]}>{person.username}</Text><Ionicons name="add-circle-outline" size={21} color={blue} /></TouchableOpacity>)}
          </>}
        </>}
        <TouchableOpacity onPress={leaveOrDelete} style={styles.leave}><Text style={styles.danger}>{conversation.owner_id === userId ? "Supprimer la conversation" : "Quitter la conversation"}</Text></TouchableOpacity>
        {busy && <ActivityIndicator color={blue} style={{ marginTop: 10 }} />}{error ? <Text style={styles.error}>{error}</Text> : null}
      </ScrollView>
    </View></View>
  </Modal>;
}
const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: "rgba(15,31,52,.42)", justifyContent: "flex-end" }, sheet: { backgroundColor: chatVisual.surface, maxHeight: "91%", borderTopLeftRadius: 26, borderTopRightRadius: 26, paddingHorizontal: 20, paddingTop: 11, borderWidth: 1, borderColor: chatVisual.border },
  grabber: { width: 40, height: 4, borderRadius: 4, backgroundColor: "#cbd5e1", alignSelf: "center", marginBottom: 15 }, head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }, title: { color: ink, fontSize: 19, fontWeight: "800", letterSpacing: -0.35 },
  convoIntro: { alignItems: "center", paddingVertical: 18 }, bigAvatar: { width: 78, height: 78, borderRadius: 39, backgroundColor: chatVisual.surfaceBlue, justifyContent: "center", alignItems: "center", marginBottom: 10, borderWidth: 2, borderColor: "#dce9fb" }, bigAvatarLetter: { color: blue, fontSize: 28, fontWeight: "900" }, convoTitle: { color: ink, fontSize: 18, fontWeight: "800" }, renameInput: { borderBottomWidth: 1, borderColor: blue, minWidth: 190, textAlign: "center", color: ink, padding: 7 }, sub: { color: muted, fontSize: 12, marginTop: 4 }, link: { color: blue, fontSize: 12, fontWeight: "800", padding: 6 }, danger: { color: "#c7464e", fontSize: 12, fontWeight: "800", padding: 6 },
  preferenceRow: { flexDirection: "row", gap: 10, marginBottom: 13 }, preference: { flex: 1, flexDirection: "row", gap: 8, alignItems: "center", padding: 12, borderRadius: 13, backgroundColor: "#f4f7fb", borderWidth: 1, borderColor: "#e2e8f0" }, preferenceText: { color: ink, fontSize: 11, fontWeight: "700" }, publicSection: { backgroundColor: "#f5f8fc", borderRadius: 14, padding: 14, marginBottom: 11, borderWidth: 1, borderColor: "#e2e8f0" }, publicToggle: { flexDirection: "row", alignItems: "center", gap: 9 },
  section: { fontSize: 12, fontWeight: "900", color: muted, marginTop: 13, marginBottom: 4, textTransform: "uppercase" }, memberRow: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: 9, borderBottomWidth: 1, borderColor: "#eff1f4" }, avatar: { width: 36, height: 36, borderRadius: 20, backgroundColor: "#e5eeff", alignItems: "center", justifyContent: "center", overflow: "hidden" }, avatarImage: { width: 36, height: 36, borderRadius: 20 }, avatarText: { color: blue, fontWeight: "900" }, memberName: { color: ink, fontSize: 13, fontWeight: "800" }, memberActions: { flexDirection: "row", alignItems: "center" },
  search: { backgroundColor: "#f5f8fb", height: 43, borderRadius: 11, paddingHorizontal: 12, color: ink, borderWidth: 1, borderColor: "#e2e8f0", outlineStyle: "none" as any }, leave: { borderTopWidth: 1, borderColor: "#e6ebf1", marginTop: 16, alignItems: "center", paddingVertical: 14 }, error: { color: "#c7464e", fontSize: 12, padding: 9, backgroundColor: "#fff3f1", borderRadius: 10 },
  inviteInput: { backgroundColor: "#fff", borderRadius: 9, padding: 9, minHeight: 44, color: ink, fontSize: 11, borderWidth: 1, borderColor: "#e4e9f1", outlineStyle: "none" as any },
  inviteActions: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 4 },
  inviteButton: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 38, paddingHorizontal: 8 },
  permissionsBox: { backgroundColor: "#f6f8fb", borderRadius: 11, padding: 11, marginTop: 9 },
  permissionRow: { flexDirection: "row", alignItems: "center", gap: 9, minHeight: 52, paddingVertical: 5 },
  permissionCopy: { flex: 1, minWidth: 0 }, notice: { color: "#15805f", fontSize: 11, fontWeight: "700", paddingTop: 3 },
});
