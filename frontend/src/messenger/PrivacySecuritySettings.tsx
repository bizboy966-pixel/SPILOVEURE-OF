import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator, Image, Modal, Platform, ScrollView, StyleSheet, Text,
  TextInput, TouchableOpacity, View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { KeyboardAwareScrollView } from "@/src/components/KeyboardAwareScrollView";
import { api } from "@/src/api";
import { useChat } from "@/src/chat/ChatContext";
import { hasChatAccessCode, removeChatAccessCode, saveChatAccessCode, verifyChatAccessCode } from "./chatAccessCode";
import type { ContactState, Person } from "./types";
import { chatVisual } from "./chatVisualTokens";

type PrivacyKey =
  | "phone_number" | "online_presence" | "profile_photo" | "forwarded_messages"
  | "calls" | "voice_messages" | "messages" | "birthday" | "gifts" | "bio"
  | "saved_music" | "invitations" | "read_receipts";
type PrivacyMode = "everyone" | "contacts" | "nobody";
type PrivacyRule = { mode: PrivacyMode; excluded_users: string[] };
type PrivacyRules = Record<PrivacyKey, PrivacyRule>;
type Session = {
  id: string; device: string; device_name?: string | null; created_at: string;
  last_seen: string; expires_at: string; current: boolean;
};
type Settings = { default_disappearing_seconds: number };
type ModalState =
  | { kind: "privacy"; key: PrivacyKey }
  | { kind: "exceptions"; key: PrivacyKey }
  | { kind: "autodelete" }
  | { kind: "code" }
  | { kind: "blocked" }
  | { kind: "devices" }
  | null;
type CodeMode = "setup" | "menu" | "change" | "disable";

type Props = {
  userId: string;
  onBack: () => void;
  onAccessCodeChange?: (enabled: boolean) => void;
};

const blue = chatVisual.brand;
const ink = chatVisual.ink;
const muted = chatVisual.muted;
const PRIVACY_DEFAULTS: PrivacyRules = {
  phone_number: { mode: "everyone", excluded_users: [] },
  online_presence: { mode: "everyone", excluded_users: [] },
  profile_photo: { mode: "everyone", excluded_users: [] },
  forwarded_messages: { mode: "everyone", excluded_users: [] },
  calls: { mode: "everyone", excluded_users: [] },
  voice_messages: { mode: "everyone", excluded_users: [] },
  messages: { mode: "everyone", excluded_users: [] },
  birthday: { mode: "everyone", excluded_users: [] },
  gifts: { mode: "everyone", excluded_users: [] },
  bio: { mode: "everyone", excluded_users: [] },
  saved_music: { mode: "everyone", excluded_users: [] },
  invitations: { mode: "everyone", excluded_users: [] },
  read_receipts: { mode: "everyone", excluded_users: [] },
};
const PRIVACY_ROWS: { key: PrivacyKey; label: string; icon: React.ComponentProps<typeof Ionicons>["name"] }[] = [
  { key: "phone_number", label: "Numéro de téléphone", icon: "call-outline" },
  { key: "online_presence", label: "Présence en ligne", icon: "radio-button-on-outline" },
  { key: "profile_photo", label: "Photos de profil", icon: "person-circle-outline" },
  { key: "forwarded_messages", label: "Messages transférés", icon: "arrow-redo-outline" },
  { key: "calls", label: "Appels", icon: "call-outline" },
  { key: "voice_messages", label: "Messages vocaux", icon: "mic-outline" },
  { key: "messages", label: "Messages", icon: "chatbubble-ellipses-outline" },
  { key: "birthday", label: "Date de naissance", icon: "gift-outline" },
  { key: "gifts", label: "Cadeaux", icon: "gift-outline" },
  { key: "bio", label: "Bio", icon: "reader-outline" },
  { key: "saved_music", label: "Musique enregistrée", icon: "musical-notes-outline" },
  { key: "invitations", label: "Invitations", icon: "person-add-outline" },
  { key: "read_receipts", label: "Accusés de lecture", icon: "checkmark-done-outline" },
];
const PRIVACY_MODES: { value: PrivacyMode; label: string; detail: string }[] = [
  { value: "everyone", label: "Tout le monde", detail: "Tous les membres du Chat" },
  { value: "contacts", label: "Mes contacts", detail: "Uniquement les contacts acceptés" },
  { value: "nobody", label: "Personne", detail: "Masquer cette information" },
];
const DELETE_OPTIONS = [
  { value: 0, label: "Désactivée" },
  { value: 86400, label: "24 heures" },
  { value: 604800, label: "7 jours" },
  { value: 7776000, label: "90 jours" },
];
const modeLabel = (rule: PrivacyRule) => {
  const label = PRIVACY_MODES.find(mode => mode.value === rule.mode)?.label || "Tout le monde";
  if (rule.mode === "contacts" && rule.excluded_users.length) return `Mes contacts, sauf ${rule.excluded_users.length}`;
  return label;
};
const formatDate = (value?: string) => {
  if (!value) return "Activité inconnue";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Activité inconnue" : date.toLocaleString();
};

export default function PrivacySecuritySettings({ userId, onBack, onAccessCodeChange }: Props) {
  const { removeAccount: removeAccountFromDevice } = useChat();
  const [modal, setModal] = useState<ModalState>(null);
  const [rules, setRules] = useState<PrivacyRules>(PRIVACY_DEFAULTS);
  const [disappearingSeconds, setDisappearingSeconds] = useState(0);
  const [contacts, setContacts] = useState<Person[]>([]);
  const [blocked, setBlocked] = useState<Person[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selectedExceptions, setSelectedExceptions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [accessCodeEnabled, setAccessCodeEnabled] = useState(false);
  const [codeMode, setCodeMode] = useState<CodeMode>("setup");
  const [currentCode, setCurrentCode] = useState("");
  const [newCode, setNewCode] = useState("");
  const [confirmCode, setConfirmCode] = useState("");
  const [codeError, setCodeError] = useState("");
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionActionId, setSessionActionId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError("");
    const [privacyResult, settingsResult, contactsResult, codeResult, sessionsResult] = await Promise.allSettled([
      api.get<Partial<PrivacyRules>>("/messenger/privacy"),
      api.get<Settings>("/messenger/settings"),
      api.get<ContactState>("/messenger/contacts"),
      hasChatAccessCode(userId),
      api.get<Session[]>("/identity/chat/sessions", { auth: false, credentials: "include" }),
    ]);
    if (privacyResult.status === "fulfilled") {
      setRules(previous => {
        const next = { ...previous };
        for (const [key, value] of Object.entries(privacyResult.value)) {
          if (key in next && value && ["everyone", "contacts", "nobody"].includes(value.mode)) {
            next[key as PrivacyKey] = {
              mode: value.mode,
              excluded_users: Array.isArray(value.excluded_users) ? value.excluded_users : [],
            };
          }
        }
        return next;
      });
    } else {
      setError("Les règles de confidentialité ne sont pas disponibles sur le serveur actuel.");
    }
    if (settingsResult.status === "fulfilled") {
      setDisappearingSeconds(settingsResult.value.default_disappearing_seconds || 0);
    }
    if (contactsResult.status === "fulfilled") {
      setContacts(contactsResult.value.contacts || []);
      setBlocked(contactsResult.value.blocked || []);
    }
    if (codeResult.status === "fulfilled") {
      setAccessCodeEnabled(codeResult.value);
      setCodeMode(codeResult.value ? "menu" : "setup");
    }
    if (sessionsResult.status === "fulfilled") setSessions(sessionsResult.value);
    setLoading(false);
  }, [userId]);

  useEffect(() => { void loadAll(); }, [loadAll]);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(""), 2200);
    return () => clearTimeout(timeout);
  }, [notice]);

  const saveRule = async (key: PrivacyKey, rule: PrivacyRule) => {
    const previous = rules[key];
    setRules(current => ({ ...current, [key]: rule }));
    setBusy(true);
    setError("");
    try {
      const result = await api.patch<PrivacyRules>(`/messenger/privacy/${key}`, rule);
      if (result?.[key]) setRules(current => ({ ...current, [key]: result[key] }));
      setNotice("Préférence de confidentialité enregistrée.");
      return true;
    } catch (e: any) {
      setRules(current => ({ ...current, [key]: previous }));
      setError(e?.detail || "Impossible d’enregistrer cette préférence.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveDisappearing = async (seconds: number) => {
    const previous = disappearingSeconds;
    setDisappearingSeconds(seconds);
    setBusy(true);
    setError("");
    try {
      await api.patch("/messenger/settings", { default_disappearing_seconds: seconds });
      setModal(null);
      setNotice("Délai d’autosuppression enregistré.");
    } catch (e: any) {
      setDisappearingSeconds(previous);
      setError(e?.detail || "Impossible d’enregistrer le délai.");
    } finally {
      setBusy(false);
    }
  };

  const openRule = (key: PrivacyKey) => {
    setSelectedExceptions(rules[key].excluded_users);
    setModal({ kind: "privacy", key });
  };

  const saveExceptions = async (key: PrivacyKey) => {
    const success = await saveRule(key, { mode: "contacts", excluded_users: selectedExceptions });
    if (success) setModal({ kind: "privacy", key });
  };

  const loadSessions = async () => {
    setSessionsLoading(true);
    setError("");
    try {
      setSessions(await api.get<Session[]>("/identity/chat/sessions", { auth: false, credentials: "include" }));
    } catch (e: any) {
      setError(e?.detail || "Les appareils connectés ne sont pas disponibles.");
    } finally {
      setSessionsLoading(false);
    }
  };

  const disconnectSession = async (session: Session) => {
    if (sessionActionId) return;
    setSessionActionId(session.id);
    setError("");
    try {
      if (session.current) {
        const deviceAccounts = await api.get<{
          accounts: { session_id: string; user: { id: string } }[];
        }>("/identity/chat/accounts", { auth: false, credentials: "include" });
        if (!deviceAccounts.accounts?.some(account => account.session_id === session.id && account.user.id === userId)) {
          throw new Error("Ce compte n’est plus actif sur cet appareil.");
        }
        const nextUser = await removeAccountFromDevice(session.id, userId);
        if (nextUser) await loadSessions();
        else setModal(null);
        return;
      }
      await api.delete(`/identity/chat/sessions/${encodeURIComponent(session.id)}`, { auth: false, credentials: "include" });
      setSessions(current => current.filter(item => item.id !== session.id));
    } catch (e: any) {
      setError(e?.detail || e?.message || "Impossible de déconnecter cet appareil.");
    } finally {
      setSessionActionId(null);
    }
  };

  const openModal = (next: ModalState) => {
    setError("");
    setCodeError("");
    if (next?.kind === "devices") void loadSessions();
    setModal(next);
  };

  const toggleException = (personId: string) => {
    setSelectedExceptions(current => current.includes(personId)
      ? current.filter(id => id !== personId)
      : [...current, personId]);
  };

  const startCodeFlow = (mode: CodeMode) => {
    setCodeMode(mode);
    setCurrentCode("");
    setNewCode("");
    setConfirmCode("");
    setCodeError("");
  };

  const submitCode = async () => {
    setBusy(true);
    setCodeError("");
    try {
      if (codeMode === "setup") {
        if (!/^\d{6}$/.test(newCode)) throw new Error("Le code doit contenir exactement six chiffres.");
        if (newCode !== confirmCode) throw new Error("Les deux codes ne correspondent pas.");
        await saveChatAccessCode(userId, newCode);
        setAccessCodeEnabled(true);
        onAccessCodeChange?.(true);
        setCodeMode("menu");
        setNewCode("");
        setConfirmCode("");
        setNotice("Code d’accès activé sur cet appareil.");
      } else {
        const valid = await verifyChatAccessCode(userId, currentCode);
        if (!valid) throw new Error("Code incorrect.");
        if (codeMode === "disable") {
          const removed = await removeChatAccessCode(userId);
          if (!removed) throw new Error("Impossible de désactiver ce code.");
          setAccessCodeEnabled(false);
          onAccessCodeChange?.(false);
          setModal(null);
          setNotice("Code d’accès désactivé.");
        } else {
          if (!/^\d{6}$/.test(newCode)) throw new Error("Le nouveau code doit contenir exactement six chiffres.");
          if (newCode !== confirmCode) throw new Error("Les deux nouveaux codes ne correspondent pas.");
          await saveChatAccessCode(userId, newCode);
          setCodeMode("menu");
          setCurrentCode("");
          setNewCode("");
          setConfirmCode("");
          setNotice("Code d’accès modifié.");
        }
      }
    } catch (e: any) {
      setCodeError(e?.message || e?.detail || "Impossible de modifier le code d’accès.");
    } finally {
      setBusy(false);
    }
  };

  const ruleModalKey = modal?.kind === "privacy" || modal?.kind === "exceptions" ? modal.key : null;
  const selectedRule = ruleModalKey ? rules[ruleModalKey] : null;
  const deleteLabel = DELETE_OPTIONS.find(option => option.value === disappearingSeconds)?.label || "Désactivée";
  const statusCount = sessions.length;

  const optionRow = (label: string, value: string, icon: React.ComponentProps<typeof Ionicons>["name"], onPress: () => void, testID: string) => (
    <TouchableOpacity
      key={testID}
      style={styles.settingRow}
      onPress={onPress}
      accessibilityRole="button"
      testID={testID}
    >
      <View style={styles.rowIcon}><Ionicons name={icon} size={21} color={blue} /></View>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue} numberOfLines={1}>{value}</Text>
      <Ionicons name="chevron-forward" size={17} color={muted} />
    </TouchableOpacity>
  );

  const closeModal = () => {
    setModal(null);
    setError("");
    setCodeError("");
  };

  const sectionCard = (title: string, children: React.ReactNode, testID: string) => (
    <View style={styles.card} testID={testID}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {children}
    </View>
  );

  return (
    <SafeAreaView style={styles.root} edges={["top", "left", "right"]} testID="chat-privacy-security">
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.backButton} accessibilityRole="button" accessibilityLabel="Retour aux paramètres">
          <Ionicons name="arrow-back" size={22} color={blue} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>Confidentialité et sécurité</Text>
      </View>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
        {notice ? <Text style={styles.notice} accessibilityRole="status">{notice}</Text> : null}
        {loading ? <ActivityIndicator color={blue} style={styles.loading} /> : null}
        {sectionCard("Sécurité", <>
          <View style={styles.settingRow} testID="privacy-security-two-factor">
            <View style={[styles.rowIcon, styles.securityIcon]}><Ionicons name="shield-checkmark-outline" size={21} color={blue} /></View>
            <View style={styles.rowCopy}>
              <Text style={styles.rowLabel}>Double authentification</Text>
              <Text style={styles.rowHint}>Désactivée par défaut</Text>
            </View>
            <Text style={styles.rowValue}>Désactivée</Text>
          </View>
          {optionRow("Autosuppression", deleteLabel, "time-outline", () => openModal({ kind: "autodelete" }), "privacy-autodelete")}
          {optionRow("Code d’accès", accessCodeEnabled ? "Activé sur cet appareil" : "Désactivé", "lock-closed-outline", () => {
            startCodeFlow(accessCodeEnabled ? "menu" : "setup");
            openModal({ kind: "code" });
          }, "privacy-access-code")}
          {optionRow("Utilisateurs bloqués", String(blocked.length), "hand-left-outline", () => openModal({ kind: "blocked" }), "privacy-blocked-users")}
          {optionRow("Appareils", statusCount ? String(statusCount) : "Gérer les sessions", "phone-portrait-outline", () => openModal({ kind: "devices" }), "privacy-devices")}
        </>, "privacy-security-card")}
        <Text style={styles.helperText}>
          Les réglages de l’autosuppression s’appliquent aux prochaines discussions privées. Les appareils affichés correspondent aux sessions Chat actives.
        </Text>
        {sectionCard("Confidentialité", <>
          {PRIVACY_ROWS.map((item, index) => (
            <TouchableOpacity
              key={item.key}
              style={[styles.privacyRow, index === PRIVACY_ROWS.length - 1 && styles.lastRow]}
              onPress={() => openRule(item.key)}
              accessibilityRole="button"
              accessibilityLabel={`${item.label}, ${modeLabel(rules[item.key])}`}
              testID={`privacy-rule-${item.key}`}
            >
              <Text style={styles.privacyLabel}>{item.label}</Text>
              <Text style={styles.privacyValue} numberOfLines={1}>{modeLabel(rules[item.key])}</Text>
              <Ionicons name="chevron-forward" size={16} color={muted} />
            </TouchableOpacity>
          ))}
        </>, "privacy-rules-card")}
        <Text style={styles.helperText}>
          « Mes contacts » utilise vos contacts acceptés. Vous pouvez retirer certains contacts de chaque règle.
        </Text>
      </ScrollView>

      <Modal visible={modal !== null} transparent animationType="fade" onRequestClose={closeModal}>
        <View style={styles.modalBackdrop}>
          <View style={styles.sheet}>
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle} numberOfLines={1}>
                {modal?.kind === "privacy" && ruleModalKey ? PRIVACY_ROWS.find(row => row.key === ruleModalKey)?.label : null}
                {modal?.kind === "exceptions" && ruleModalKey ? "Exceptions" : null}
                {modal?.kind === "autodelete" ? "Autosuppression" : null}
                {modal?.kind === "code" ? "Code d’accès" : null}
                {modal?.kind === "blocked" ? "Utilisateurs bloqués" : null}
                {modal?.kind === "devices" ? "Appareils connectés" : null}
              </Text>
              <TouchableOpacity onPress={closeModal} accessibilityRole="button" accessibilityLabel="Fermer">
                <Ionicons name="close" size={23} color={ink} />
              </TouchableOpacity>
            </View>
            {error ? <Text style={[styles.error, styles.modalError]} accessibilityRole="alert">{error}</Text> : null}

            {modal?.kind === "privacy" && ruleModalKey && selectedRule ? (
              <ScrollView style={styles.sheetBody} keyboardShouldPersistTaps="handled">
                {PRIVACY_MODES.map(option => (
                  <TouchableOpacity
                    key={option.value}
                    style={styles.choiceRow}
                    disabled={busy}
                    onPress={() => void saveRule(ruleModalKey, {
                      mode: option.value,
                      excluded_users: option.value === "contacts" ? selectedRule.excluded_users : [],
                    })}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: selectedRule.mode === option.value }}
                    testID={`privacy-mode-${ruleModalKey}-${option.value}`}
                  >
                    <View style={styles.choiceCopy}>
                      <Text style={styles.choiceLabel}>{option.label}</Text>
                      <Text style={styles.choiceDetail}>{option.detail}</Text>
                    </View>
                    <Ionicons
                      name={selectedRule.mode === option.value ? "radio-button-on" : "radio-button-off"}
                      size={21}
                      color={blue}
                    />
                  </TouchableOpacity>
                ))}
                {selectedRule.mode === "contacts" ? (
                  <TouchableOpacity
                    style={styles.exceptionButton}
                    onPress={() => {
                      setSelectedExceptions(selectedRule.excluded_users);
                      setModal({ kind: "exceptions", key: ruleModalKey });
                    }}
                    testID={`privacy-exceptions-open-${ruleModalKey}`}
                  >
                    <Ionicons name="person-remove-outline" size={18} color={blue} />
                    <Text style={styles.exceptionButtonText}>
                      Gérer les exceptions ({selectedRule.excluded_users.length})
                    </Text>
                    <Ionicons name="chevron-forward" size={16} color={muted} />
                  </TouchableOpacity>
                ) : null}
              </ScrollView>
            ) : null}

            {modal?.kind === "exceptions" && ruleModalKey ? (
              <View style={styles.flexContent}>
                <Text style={styles.sheetHint}>Ces contacts ne pourront pas voir cet élément.</Text>
                <ScrollView style={styles.sheetBody} keyboardShouldPersistTaps="handled">
                  {contacts.length ? contacts.map(person => {
                    const selected = selectedExceptions.includes(person.id);
                    return (
                      <TouchableOpacity
                        key={person.id}
                        style={styles.contactRow}
                        onPress={() => toggleException(person.id)}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: selected }}
                        testID={`privacy-exception-${person.id}`}
                      >
                        <View style={styles.smallAvatar}>
                          {person.avatar ? <Image source={{ uri: person.avatar }} style={styles.avatar} /> : <Text style={styles.avatarInitial}>{person.username.slice(0, 1).toUpperCase()}</Text>}
                        </View>
                        <Text style={styles.contactName} numberOfLines={1}>{person.username}</Text>
                        <Ionicons name={selected ? "checkbox" : "square-outline"} size={21} color={selected ? blue : muted} />
                      </TouchableOpacity>
                    );
                  }) : <Text style={styles.sheetHint}>Ajoutez d’abord des contacts pour choisir des exceptions.</Text>}
                </ScrollView>
                <TouchableOpacity
                  style={[styles.primaryButton, busy && styles.disabledButton]}
                  onPress={() => void saveExceptions(ruleModalKey)}
                  disabled={busy}
                  testID="privacy-exceptions-save"
                >
                  {busy ? <ActivityIndicator color={chatVisual.surface} /> : <Text style={styles.primaryButtonText}>Enregistrer les exceptions</Text>}
                </TouchableOpacity>
              </View>
            ) : null}

            {modal?.kind === "autodelete" ? (
              <View style={styles.sheetBody}>
                <Text style={styles.sheetHint}>Le délai choisi sera appliqué aux nouveaux échanges privés.</Text>
                {DELETE_OPTIONS.map(option => (
                  <TouchableOpacity
                    key={option.value}
                    style={styles.choiceRow}
                    disabled={busy}
                    onPress={() => void saveDisappearing(option.value)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: disappearingSeconds === option.value }}
                    testID={`privacy-autodelete-${option.value}`}
                  >
                    <Text style={styles.choiceLabel}>{option.label}</Text>
                    <Ionicons
                      name={disappearingSeconds === option.value ? "radio-button-on" : "radio-button-off"}
                      size={21}
                      color={blue}
                    />
                  </TouchableOpacity>
                ))}
              </View>
            ) : null}

            {modal?.kind === "code" ? (
              <KeyboardAwareScrollView
                style={styles.codeForm}
                contentContainerStyle={styles.codeFormContent}
                keyboardShouldPersistTaps="handled"
                bottomOffset={16}
              >
                {codeMode === "menu" ? (
                  <>
                    <Text style={styles.sheetHint}>Le code verrouille le Chat sur cet appareil dès que l’application passe en arrière-plan.</Text>
                    <TouchableOpacity style={styles.secondaryButton} onPress={() => startCodeFlow("change")} testID="privacy-access-code-change">
                      <Ionicons name="key-outline" size={18} color={blue} />
                      <Text style={styles.secondaryButtonText}>Modifier le code</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.dangerButton} onPress={() => startCodeFlow("disable")} testID="privacy-access-code-disable">
                      <Ionicons name="lock-open-outline" size={18} color={chatVisual.danger} />
                      <Text style={styles.dangerButtonText}>Désactiver le code</Text>
                    </TouchableOpacity>
                  </>
                ) : (
                  <>
                    <Text style={styles.sheetHint}>
                      {codeMode === "setup" ? "Créez un code à six chiffres. Il reste sur cet appareil." : codeMode === "change" ? "Confirmez votre code actuel, puis choisissez-en un nouveau." : "Saisissez le code actuel pour le désactiver."}
                    </Text>
                    {codeMode !== "setup" ? (
                      <TextInput
                        value={currentCode}
                        onChangeText={value => setCurrentCode(value.replace(/\D/g, "").slice(0, 6))}
                        keyboardType="number-pad"
                        secureTextEntry
                        maxLength={6}
                        placeholder="Code actuel"
                        style={styles.codeInput}
                        accessibilityLabel="Code d’accès actuel"
                        testID="privacy-access-code-current"
                      />
                    ) : null}
                    {codeMode !== "disable" ? <>
                      <TextInput
                        value={newCode}
                        onChangeText={value => setNewCode(value.replace(/\D/g, "").slice(0, 6))}
                        keyboardType="number-pad"
                        secureTextEntry
                        maxLength={6}
                        placeholder={codeMode === "setup" ? "Nouveau code à six chiffres" : "Nouveau code"}
                        style={styles.codeInput}
                        accessibilityLabel="Nouveau code d’accès"
                        testID="privacy-access-code-new"
                      />
                      <TextInput
                        value={confirmCode}
                        onChangeText={value => setConfirmCode(value.replace(/\D/g, "").slice(0, 6))}
                        keyboardType="number-pad"
                        secureTextEntry
                        maxLength={6}
                        placeholder="Confirmer le code"
                        style={styles.codeInput}
                        accessibilityLabel="Confirmer le code d’accès"
                        testID="privacy-access-code-confirm"
                      />
                    </> : null}
                    {codeError ? <Text style={styles.error} accessibilityRole="alert">{codeError}</Text> : null}
                    <TouchableOpacity
                      style={[styles.primaryButton, busy && styles.disabledButton]}
                      onPress={() => void submitCode()}
                      disabled={busy}
                      testID="privacy-access-code-submit"
                    >
                      {busy ? <ActivityIndicator color={chatVisual.surface} /> : <Text style={styles.primaryButtonText}>{codeMode === "setup" ? "Activer le code" : codeMode === "change" ? "Modifier le code" : "Désactiver le code"}</Text>}
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.textButton} onPress={() => { closeModal(); startCodeFlow(accessCodeEnabled ? "menu" : "setup"); }}>
                      <Text style={styles.secondaryButtonText}>Annuler</Text>
                    </TouchableOpacity>
                  </>
                )}
              </KeyboardAwareScrollView>
            ) : null}

            {modal?.kind === "blocked" ? (
              <ScrollView style={styles.sheetBody} contentContainerStyle={styles.listContent}>
                {blocked.length ? blocked.map(person => (
                  <View key={person.id} style={styles.personRow}>
                    <View style={styles.smallAvatar}>
                      {person.avatar ? <Image source={{ uri: person.avatar }} style={styles.avatar} /> : <Text style={styles.avatarInitial}>{person.username.slice(0, 1).toUpperCase()}</Text>}
                    </View>
                    <Text style={styles.contactName} numberOfLines={1}>{person.username}</Text>
                    <TouchableOpacity
                      onPress={async () => {
                        try {
                          await api.delete(`/messenger/blocks/${encodeURIComponent(person.id)}`);
                          setBlocked(current => current.filter(item => item.id !== person.id));
                        } catch (e: any) { setError(e?.detail || "Impossible de débloquer ce membre."); }
                      }}
                      accessibilityRole="button"
                      testID={`privacy-unblock-${person.id}`}
                    >
                      <Text style={styles.dangerButtonText}>Débloquer</Text>
                    </TouchableOpacity>
                  </View>
                )) : <Text style={styles.sheetHint}>Aucun utilisateur bloqué.</Text>}
              </ScrollView>
            ) : null}

            {modal?.kind === "devices" ? (
              <ScrollView style={styles.sheetBody} contentContainerStyle={styles.listContent}>
                {sessionsLoading ? <ActivityIndicator color={blue} /> : null}
                {!sessionsLoading && sessions.length === 0 ? <Text style={styles.sheetHint}>Aucune session Chat active trouvée.</Text> : null}
                {sessions.map(session => (
                  <View key={session.id} style={styles.deviceRow}>
                    <View style={styles.deviceIcon}><Ionicons name="phone-portrait-outline" size={19} color={blue} /></View>
                    <View style={styles.deviceCopy}>
                      <Text style={styles.contactName}>{session.device || "Appareil inconnu"}{session.current ? " · Cet appareil" : ""}</Text>
                      {session.device_name ? <Text style={styles.rowHint}>{session.device_name}</Text> : null}
                      <Text style={styles.rowHint}>Dernière activité : {formatDate(session.last_seen)}</Text>
                    </View>
                    <TouchableOpacity
                      onPress={() => void disconnectSession(session)}
                      disabled={sessionActionId !== null}
                      accessibilityRole="button"
                      accessibilityLabel={session.current ? "Déconnecter ce compte de cet appareil" : "Déconnecter cet appareil"}
                      accessibilityState={{ disabled: sessionActionId !== null, busy: sessionActionId === session.id }}
                      testID={`privacy-session-revoke-${session.id}`}
                    >
                      {sessionActionId === session.id
                        ? <ActivityIndicator size="small" color={chatVisual.danger} />
                        : <Text style={styles.dangerButtonText}>Déconnecter</Text>}
                    </TouchableOpacity>
                  </View>
                ))}
              </ScrollView>
            ) : null}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

export function ChatAccessLockScreen({
  userId,
  onUnlock,
  onReset,
}: {
  userId: string;
  onUnlock: () => void;
  onReset: () => void;
}) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [remainingAttempts, setRemainingAttempts] = useState(5);
  const [lockedUntil, setLockedUntil] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(0);

  useEffect(() => {
    if (!lockedUntil) return;
    const update = () => {
      const remaining = Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000));
      setSecondsLeft(remaining);
      if (!remaining) setLockedUntil(0);
    };
    update();
    const timer = setInterval(update, 500);
    return () => clearInterval(timer);
  }, [lockedUntil]);

  const unlock = async () => {
    if (busy || Date.now() < lockedUntil) return;
    setBusy(true);
    setError("");
    try {
      if (await verifyChatAccessCode(userId, pin)) {
        setRemainingAttempts(5);
        setPin("");
        onUnlock();
        return;
      }
      const next = remainingAttempts - 1;
      setRemainingAttempts(next);
      setPin("");
      if (next <= 0) {
        setLockedUntil(Date.now() + 30_000);
        setRemainingAttempts(5);
        setError("Trop de tentatives. Réessayez dans 30 secondes.");
      } else {
        setError(`Code incorrect. ${next} essai${next > 1 ? "s" : ""} restant${next > 1 ? "s" : ""}.`);
      }
    } catch (e: any) {
      setError(e?.message || "Vérification du code impossible.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.lockScreen} testID="chat-access-lock-screen">
      <View style={styles.lockContent}>
        <View style={styles.lockIcon}><Ionicons name="lock-closed" size={31} color={blue} /></View>
        <Text style={styles.lockTitle}>Chat verrouillé</Text>
        <Text style={styles.lockSubtitle}>Saisissez votre code d’accès à six chiffres pour continuer.</Text>
        <TextInput
          value={pin}
          onChangeText={value => setPin(value.replace(/\D/g, "").slice(0, 6))}
          keyboardType="number-pad"
          secureTextEntry
          maxLength={6}
          autoFocus={Platform.OS === "web"}
          placeholder="••••••"
          style={styles.lockInput}
          accessibilityLabel="Code d’accès du Chat"
          testID="chat-access-lock-input"
          onSubmitEditing={() => void unlock()}
        />
        {error ? <Text style={styles.error} accessibilityRole="alert">{secondsLeft ? `${error} (${secondsLeft} s)` : error}</Text> : null}
        <TouchableOpacity
          style={[styles.primaryButton, (pin.length !== 6 || busy || secondsLeft > 0) && styles.disabledButton]}
          disabled={pin.length !== 6 || busy || secondsLeft > 0}
          onPress={() => void unlock()}
          testID="chat-access-lock-submit"
        >
          {busy ? <ActivityIndicator color={chatVisual.surface} /> : <Text style={styles.primaryButtonText}>Déverrouiller</Text>}
        </TouchableOpacity>
        <TouchableOpacity onPress={onReset} style={styles.textButton} testID="chat-access-lock-reset">
          <Text style={styles.secondaryButtonText}>Code oublié ? Se déconnecter</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: chatVisual.canvas },
  header: { minHeight: 62, flexDirection: "row", alignItems: "center", paddingHorizontal: 16, borderBottomWidth: 1, borderBottomColor: chatVisual.border, backgroundColor: chatVisual.canvas, gap: 10 },
  backButton: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  headerTitle: { flex: 1, color: ink, fontSize: 20, fontWeight: "800" },
  content: { padding: 14, paddingBottom: 125, gap: 12 },
  card: { backgroundColor: chatVisual.surface, borderRadius: chatVisual.radiusLg, paddingHorizontal: 17, paddingTop: 16, paddingBottom: 8, borderWidth: 1, borderColor: chatVisual.border },
  sectionTitle: { color: blue, fontSize: 14, fontWeight: "800", marginBottom: 10, letterSpacing: 0.15 },
  settingRow: { minHeight: 62, flexDirection: "row", alignItems: "center", borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: chatVisual.border, gap: 10 },
  rowIcon: { width: 33, height: 33, alignItems: "center", justifyContent: "center", borderRadius: 10, backgroundColor: chatVisual.surfaceBlue },
  securityIcon: { backgroundColor: chatVisual.surfaceSoft },
  rowCopy: { flex: 1 },
  rowLabel: { flex: 1, color: ink, fontSize: 15, fontWeight: "600" },
  rowHint: { color: muted, fontSize: 12, lineHeight: 17, marginTop: 2 },
  rowValue: { color: blue, fontSize: 14, fontWeight: "600", maxWidth: "42%", textAlign: "right" },
  privacyRow: { minHeight: 55, flexDirection: "row", alignItems: "center", borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: chatVisual.border, gap: 8 },
  privacyLabel: { flex: 1, color: ink, fontSize: 14.5 },
  privacyValue: { color: blue, fontSize: 13.5, fontWeight: "600", maxWidth: "40%", textAlign: "right" },
  lastRow: { borderBottomWidth: 0 },
  helperText: { color: muted, fontSize: 13, lineHeight: 19, paddingHorizontal: 10, paddingBottom: 2 },
  loading: { marginVertical: 12 },
  error: { color: chatVisual.danger, fontSize: 13, lineHeight: 18, paddingHorizontal: 3 },
  modalError: { paddingHorizontal: 20, paddingTop: 8 },
  notice: { color: chatVisual.success, fontSize: 13, fontWeight: "600", paddingHorizontal: 3 },
  modalBackdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(15, 25, 40, 0.42)" },
  sheet: { maxHeight: "88%", minHeight: 180, backgroundColor: chatVisual.surface, borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingTop: 6, paddingBottom: 20 },
  sheetHeader: { minHeight: 56, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, borderBottomWidth: 1, borderBottomColor: chatVisual.border },
  sheetTitle: { flex: 1, color: ink, fontSize: 18, fontWeight: "800", marginRight: 10 },
  sheetBody: { paddingHorizontal: 19, paddingTop: 9, maxHeight: 490 },
  flexContent: { flexShrink: 1 },
  sheetHint: { color: muted, fontSize: 13, lineHeight: 19, paddingHorizontal: 19, paddingTop: 12, paddingBottom: 6 },
  choiceRow: { minHeight: 66, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: chatVisual.border },
  choiceCopy: { flex: 1 },
  choiceLabel: { color: ink, fontSize: 15, fontWeight: "600" },
  choiceDetail: { color: muted, fontSize: 12, marginTop: 3 },
  exceptionButton: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8, borderRadius: chatVisual.radiusMd, backgroundColor: chatVisual.surfaceBlue, paddingHorizontal: 12 },
  exceptionButtonText: { flex: 1, color: blue, fontSize: 13, fontWeight: "700" },
  primaryButton: { minHeight: 48, alignItems: "center", justifyContent: "center", borderRadius: chatVisual.radiusMd, backgroundColor: blue, marginHorizontal: 19, marginTop: 14, paddingHorizontal: 12 },
  primaryButtonText: { color: chatVisual.surface, fontSize: 14, fontWeight: "800" },
  disabledButton: { opacity: 0.55 },
  secondaryButton: { minHeight: 50, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 9, marginHorizontal: 19, marginTop: 10, borderRadius: chatVisual.radiusMd, backgroundColor: chatVisual.surfaceBlue },
  secondaryButtonText: { color: blue, fontSize: 14, fontWeight: "700" },
  dangerButton: { minHeight: 50, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 9, marginHorizontal: 19, marginTop: 10, borderRadius: chatVisual.radiusMd, backgroundColor: chatVisual.canvas },
  dangerButtonText: { color: chatVisual.danger, fontSize: 13, fontWeight: "700" },
  codeForm: { maxHeight: 500 },
  codeFormContent: { paddingBottom: 20 },
  codeInput: { minHeight: 48, borderWidth: 1, borderColor: chatVisual.borderStrong, borderRadius: chatVisual.radiusMd, backgroundColor: chatVisual.surfaceSoft, marginHorizontal: 19, marginTop: 10, paddingHorizontal: 13, color: ink, fontSize: 16 },
  textButton: { alignSelf: "center", minHeight: 43, justifyContent: "center", paddingHorizontal: 12, marginTop: 8 },
  listContent: { paddingBottom: 16 },
  personRow: { minHeight: 60, flexDirection: "row", alignItems: "center", gap: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: chatVisual.border },
  contactRow: { minHeight: 58, flexDirection: "row", alignItems: "center", gap: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: chatVisual.border },
  smallAvatar: { width: 35, height: 35, borderRadius: 18, backgroundColor: chatVisual.surfaceBlue, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  avatar: { width: "100%", height: "100%" },
  avatarInitial: { color: blue, fontSize: 14, fontWeight: "800" },
  contactName: { flex: 1, minWidth: 0, color: ink, fontSize: 14, fontWeight: "600" },
  deviceRow: { minHeight: 68, flexDirection: "row", alignItems: "center", gap: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: chatVisual.border },
  deviceIcon: { width: 36, height: 36, alignItems: "center", justifyContent: "center", borderRadius: 11, backgroundColor: chatVisual.surfaceBlue },
  deviceCopy: { flex: 1 },
  lockScreen: { flex: 1, justifyContent: "center", backgroundColor: chatVisual.canvas, paddingHorizontal: 24 },
  lockContent: { alignItems: "center", width: "100%", maxWidth: 380, alignSelf: "center" },
  lockIcon: { width: 74, height: 74, alignItems: "center", justifyContent: "center", borderRadius: 24, backgroundColor: chatVisual.surfaceBlue, marginBottom: 20 },
  lockTitle: { color: ink, fontSize: 24, fontWeight: "800", textAlign: "center" },
  lockSubtitle: { color: muted, fontSize: 14, lineHeight: 20, textAlign: "center", marginTop: 8, marginBottom: 22 },
  lockInput: { width: "100%", minHeight: 55, borderRadius: chatVisual.radiusMd, borderWidth: 1, borderColor: chatVisual.borderStrong, backgroundColor: chatVisual.surface, color: ink, fontSize: 21, letterSpacing: 10, textAlign: "center", paddingHorizontal: 14 },
});
