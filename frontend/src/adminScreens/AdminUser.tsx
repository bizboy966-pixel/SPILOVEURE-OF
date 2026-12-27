import React, { useCallback, useEffect, useState } from "react";
import {
  Alert, Linking, ScrollView, StyleSheet, Text, View, TouchableOpacity, Modal, Pressable,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";

import { Card } from "@/src/components/Card";
import { Button } from "@/src/components/Button";
import { Input } from "@/src/components/Input";
import { api, requestAdminOperationTotp } from "@/src/api";
import { theme } from "@/src/theme";
import { formatFCFA, formatDateTime } from "@/src/utils/format";

type Section = "account" | "privileges" | "salary" | "finance" | "network" | "level" | "history" | "notes" | "tree";
type AdminWalletMethod = "mobile" | "crypto";
type PayoutCountry = { code: string; name: string; operators: { code: string; name: string }[] };
type CountryOption = { code: string; name: string; flag?: string };
type SalaryProgramSettings = { unit_amount_xof: number; minimum_referrals: number };

export default function ManageUser() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [data, setData] = useState<any>(null);
  const [section, setSection] = useState<Section>("account");

  // Form states
  const [creditAmount, setCreditAmount] = useState("");
  const [creditBucket, setCreditBucket] = useState<"profit" | "upgrade">("profit");
  const [debitAmount, setDebitAmount] = useState("");
  const [debitBucket, setDebitBucket] = useState<"profit" | "upgrade">("profit");
  const [newPassword, setNewPassword] = useState("");
  const [newSponsor, setNewSponsor] = useState("");
  const [moveLevel, setMoveLevel] = useState("1");
  const [moveParent, setMoveParent] = useState("");
  const [moveLeg, setMoveLeg] = useState<"left" | "right">("left");
  const [activateLevel, setActivateLevel] = useState("1");
  const [noteText, setNoteText] = useState("");
  const [treeLevel, setTreeLevel] = useState(1);
  const [tree, setTree] = useState<any>(null);
  const [history, setHistory] = useState<any[] | null>(null);
  const [historyFilter, setHistoryFilter] = useState<"all" | "commission" | "activation" | "withdrawal" | "mission">("all");
  const [historySearch, setHistorySearch] = useState("");
  // Track which withdrawal rows are expanded to reveal the payout wallet
  // details (phone, operator, country, etc.) — admin clicks a row to unfold.
  const [expandedWd, setExpandedWd] = useState<Record<string, boolean>>({});
  const [walletDraft, setWalletDraft] = useState({
    country: "TG", method: "mobile" as AdminWalletMethod, operator: "",
    phone: "", full_name: "", wallet_address: "",
  });
  const [walletCountries, setWalletCountries] = useState<CountryOption[]>([]);
  const [payoutCountries, setPayoutCountries] = useState<PayoutCountry[]>([]);
  const [walletCountryPickerOpen, setWalletCountryPickerOpen] = useState(false);
  const [walletSaving, setWalletSaving] = useState(false);
  const [salarySaving, setSalarySaving] = useState(false);
  const [salarySettings, setSalarySettings] = useState<SalaryProgramSettings>({
    unit_amount_xof: 150,
    minimum_referrals: 10,
  });
  const [salaryUnitDraft, setSalaryUnitDraft] = useState("150");
  const [salaryMinimumDraft, setSalaryMinimumDraft] = useState("10");
  const [salarySettingsLoading, setSalarySettingsLoading] = useState(false);
  const [salarySettingsLoaded, setSalarySettingsLoaded] = useState(false);
  const [salarySettingsSaving, setSalarySettingsSaving] = useState(false);
  const [salarySettingsError, setSalarySettingsError] = useState("");
  const [walletCatalogError, setWalletCatalogError] = useState("");
  const toggleExpand = (key: string) =>
    setExpandedWd((prev) => ({ ...prev, [key]: !prev[key] }));
  const copy = (v: string) => {
    if (typeof navigator !== "undefined" && (navigator as any).clipboard) {
      (navigator as any).clipboard.writeText(v);
      if (typeof window !== "undefined") window.alert(`✅ Copié : ${v}`);
    }
  };

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const r = await api.get(`/admin/users/${id}`);
      setData(r);
      const wallet = r?.wallet;
      if (wallet) {
        const method: AdminWalletMethod = wallet.method === "crypto" || wallet.wallet_address ? "crypto" : "mobile";
        const selected = wallet.profiles?.[method] || wallet;
        setWalletDraft({
          country: selected.country || r?.user?.country || "TG",
          method,
          operator: selected.operator || "",
          phone: selected.phone || "",
          full_name: selected.full_name || "",
          wallet_address: selected.wallet_address || "",
        });
      } else if (r?.user?.country) {
        setWalletDraft((current) => ({ ...current, country: r.user.country }));
      }
    } catch (e: any) {
      Alert.alert("Erreur", e?.detail || "Impossible de charger l'utilisateur.");
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (section !== "salary") return;
    let active = true;
    setSalarySettingsLoading(true);
    setSalarySettingsError("");
    api.get<SalaryProgramSettings>("/admin/settings/promoter-salary")
      .then((settings) => {
        if (!active) return;
        setSalarySettings(settings);
        setSalaryUnitDraft(String(settings.unit_amount_xof));
        setSalaryMinimumDraft(String(settings.minimum_referrals));
        setSalarySettingsLoaded(true);
      })
      .catch((error: any) => {
        if (!active) return;
        setSalarySettingsError(error?.detail || "Impossible de charger les règles de salaire.");
      })
      .finally(() => {
        if (active) setSalarySettingsLoading(false);
      });
    return () => { active = false; };
  }, [section]);

  useEffect(() => {
    let active = true;
    Promise.all([
      api.get<{ countries?: CountryOption[] }>("/config", { auth: false }),
      api.get<{ countries?: PayoutCountry[] }>("/wallet/profile-catalog"),
    ]).then(([config, catalog]) => {
      if (!active) return;
      const base = Array.isArray(config?.countries) ? config.countries : [];
      const payout = Array.isArray(catalog?.countries) ? catalog.countries : [];
      setPayoutCountries(payout);
      setWalletCountries([
        ...base,
        ...payout.filter((country) => !base.some((item) => item.code === country.code)),
      ]);
      setWalletCatalogError("");
    }).catch(() => {
      if (active) setWalletCatalogError("Impossible de charger les pays et opérateurs disponibles.");
    });
    return () => { active = false; };
  }, []);

  const loadTree = async (lvl: number) => {
    try {
      const r = await api.get(`/admin/users/${id}/tree?level=${lvl}`);
      setTree(r);
    } catch (e: any) {
      Alert.alert("Erreur", e?.detail || "Erreur arbre.");
    }
  };

  useEffect(() => {
    if (section === "tree") loadTree(treeLevel);
  }, [section, treeLevel]);

  const loadHistory = useCallback(async () => {
    if (!id) return;
    try {
      const r = await api.get<any[]>(`/admin/users/${id}/transactions`);
      setHistory(r || []);
    } catch (e: any) {
      Alert.alert("Erreur", e?.detail || "Impossible de charger l'historique.");
    }
  }, [id]);

  useEffect(() => {
    if (section === "history" && history === null) loadHistory();
  }, [section, history, loadHistory]);

  const doAction = async (payload: any, okMsg = "✅ Action effectuée", confirmMsg?: string) => {
    // Confirm on web via window.confirm (Alert.alert is silently a noop on web)
    if (confirmMsg && typeof window !== "undefined" && typeof window.confirm === "function") {
      const ok = window.confirm(confirmMsg);
      if (!ok) return;
    }
    try {
      await api.post(`/admin/users/${id}/action`, payload);
      if (typeof window !== "undefined" && typeof window.alert === "function") {
        window.alert(okMsg);
      } else {
        Alert.alert("Succès", okMsg);
      }
      await load();
    } catch (e: any) {
      const msg = e?.detail || "Échec";
      if (typeof window !== "undefined" && typeof window.alert === "function") {
        window.alert("❌ " + msg);
      } else {
        Alert.alert("Erreur", msg);
      }
    }
  };

  const updateSalaryProgram = async (enabled: boolean) => {
    if (salarySaving) return;
    const prompt = enabled
      ? "Activer le salaire promoteur pour cet utilisateur ?"
      : "Désactiver le salaire promoteur ? Les périodes et paiements déjà enregistrés seront conservés.";
    if (typeof window !== "undefined" && typeof window.confirm === "function") {
      if (!window.confirm(prompt)) return;
    } else {
      const confirmed = await new Promise<boolean>((resolve) => Alert.alert(
        "Confirmer",
        prompt,
        [{ text: "Annuler", style: "cancel", onPress: () => resolve(false) },
          { text: "Confirmer", onPress: () => resolve(true) }],
        { cancelable: true, onDismiss: () => resolve(false) },
      ));
      if (!confirmed) return;
    }
    setSalarySaving(true);
    try {
      const code = await requestAdminOperationTotp(
        "Cette action sensible nécessite un nouveau code de votre application Authenticator."
      );
      if (!code) return;
      const result = await api.put<{ enabled: boolean; changed: boolean; changed_at?: string }>(
        `/admin/users/${id}/salary-program`,
        { enabled },
        { adminOperationTotp: code },
      );
      const changedAt = result.changed_at || new Date().toISOString();
      setData((current: any) => {
        if (!current) return current;
        const events = Array.isArray(current.salary_events) ? current.salary_events : [];
        return {
          ...current,
          user: {
            ...current.user,
            promoter_salary_enabled: result.enabled,
            ...(result.changed && result.enabled ? {
              promoter_salary_enabled_at: changedAt,
              promoter_salary_enabled_by: "Administrateur",
            } : {}),
            ...(result.changed && !result.enabled ? {
              promoter_salary_disabled_at: changedAt,
              promoter_salary_disabled_by: "Administrateur",
            } : {}),
          },
          salary_events: result.changed
            ? [{
                id: `local-${changedAt}`,
                enabled: result.enabled,
                changed_at: changedAt,
                admin_username: "Administrateur",
              }, ...events]
            : events,
        };
      });
      const message = enabled ? "Salaire promoteur activé." : "Salaire promoteur désactivé.";
      if (typeof window !== "undefined" && typeof window.alert === "function") window.alert(message);
      else Alert.alert("Succès", message);
    } catch (e: any) {
      const message = e?.detail || "Impossible de modifier le programme salaire.";
      if (typeof window !== "undefined" && typeof window.alert === "function") window.alert(`❌ ${message}`);
      else Alert.alert("Erreur", message);
    } finally {
      setSalarySaving(false);
    }
  };

  const saveSalarySettings = async () => {
    const unitAmount = Number(salaryUnitDraft);
    const minimumReferrals = Number(salaryMinimumDraft);
    if (!Number.isInteger(unitAmount) || unitAmount < 1 || unitAmount > 1_000_000 ||
        !Number.isInteger(minimumReferrals) || minimumReferrals < 1 || minimumReferrals > 100_000) {
      const message = "Saisissez un montant entre 1 et 1 000 000 FCFA et un minimum entre 1 et 100 000 parrainages.";
      if (typeof window !== "undefined" && typeof window.alert === "function") window.alert(message);
      else Alert.alert("Valeurs invalides", message);
      return;
    }
    setSalarySettingsSaving(true);
    try {
      const code = await requestAdminOperationTotp(
        "Modifier les règles du salaire promoteur nécessite un nouveau code Authenticator."
      );
      if (!code) return;
      const result = await api.put<{ unit_amount_xof: number; minimum_referrals: number }>(
        "/admin/settings/promoter-salary",
        { unit_amount_xof: unitAmount, minimum_referrals: minimumReferrals },
        { adminOperationTotp: code },
      );
      setSalarySettings(result);
      setSalaryUnitDraft(String(result.unit_amount_xof));
      setSalaryMinimumDraft(String(result.minimum_referrals));
      setSalarySettingsLoaded(true);
      const message = "Les règles globales du salaire promoteur ont été enregistrées.";
      if (typeof window !== "undefined" && typeof window.alert === "function") window.alert(message);
      else Alert.alert("Enregistré", message);
    } catch (error: any) {
      const message = error?.detail || "Impossible d’enregistrer les règles de salaire.";
      if (typeof window !== "undefined" && typeof window.alert === "function") window.alert(`❌ ${message}`);
      else Alert.alert("Erreur", message);
    } finally {
      setSalarySettingsSaving(false);
    }
  };

  const saveWallet = async () => {
    if (!walletDraft.country || !walletDraft.full_name.trim()) {
      Alert.alert("Champs requis", "Le pays et le nom du titulaire sont obligatoires.");
      return;
    }
    if (walletDraft.method === "mobile" &&
      (!walletDraft.operator || walletDraft.phone.trim().length < 8)) {
      Alert.alert("Portefeuille invalide", "Choisissez un opérateur disponible et saisissez un numéro valide.");
      return;
    }
    if (walletDraft.method === "crypto" &&
      !/^0x[0-9a-fA-F]{40}$/.test(walletDraft.wallet_address.trim())) {
      Alert.alert("Adresse invalide", "Saisissez une adresse USDT BEP20 valide.");
      return;
    }
    setWalletSaving(true);
    try {
      await api.put(`/admin/users/${id}/wallet`, {
        ...walletDraft,
        full_name: walletDraft.full_name.trim(),
        phone: walletDraft.method === "mobile" ? walletDraft.phone.trim() : "",
        wallet_address: walletDraft.method === "crypto" ? walletDraft.wallet_address.trim() : "",
      });
      if (typeof window !== "undefined" && typeof window.alert === "function") {
        window.alert("Portefeuille de retrait mis à jour. Aucun retrait n’a été envoyé.");
      } else {
        Alert.alert("Succès", "Portefeuille de retrait mis à jour. Aucun retrait n’a été envoyé.");
      }
      await load();
    } catch (e: any) {
      const message = e?.detail || "Impossible de mettre à jour le portefeuille.";
      if (typeof window !== "undefined" && typeof window.alert === "function") window.alert(`❌ ${message}`);
      else Alert.alert("Erreur", message);
    } finally {
      setWalletSaving(false);
    }
  };

  if (!data) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={{ padding: 16 }}><Text>Chargement…</Text></View>
      </SafeAreaView>
    );
  }
  const u = data.user;
  const selectedPayoutCountry = payoutCountries.find((item) => item.code === walletDraft.country);
  const availablePayoutOperators = selectedPayoutCountry?.operators || [];

  const SECTIONS: { key: Section; label: string; icon: any; color: string }[] = [
    { key: "account", label: "Compte", icon: "person", color: theme.colors.primary },
    { key: "privileges", label: "Privilèges", icon: "shield", color: theme.colors.secondary },
    { key: "salary", label: "Salaire", icon: "cash", color: theme.colors.brandGold },
    { key: "finance", label: "Finances", icon: "cash", color: theme.colors.success },
    { key: "network", label: "Réseau", icon: "git-network", color: "#A855F7" },
    { key: "level", label: "Niveaux", icon: "ribbon", color: theme.colors.warning },
    { key: "history", label: "📊 Historique", icon: "time", color: "#10B981" },
    { key: "notes", label: "Notes", icon: "document-text", color: "#0EA5E9" },
    { key: "tree", label: "Arbre", icon: "git-branch", color: "#F97316" },
  ];

  return (
    <SafeAreaView style={styles.container}>
      <LinearGradient colors={theme.colors.primaryGradient} style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.back} testID="manage-back">
          <Ionicons name="chevron-back" size={20} color="#fff" />
          <Text style={styles.backLabel}>Retour</Text>
        </TouchableOpacity>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <View style={styles.avatar}><Ionicons name="person" size={28} color="#fff" /></View>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>{u.username}</Text>
            <Text style={styles.sub}>{u.email}</Text>
            <View style={{ flexDirection: "row", gap: 6, marginTop: 4, flexWrap: "wrap" }}>
              <Badge label={u.role === "admin" ? "ADMIN" : "USER"} color={u.role === "admin" ? "#F59E0B" : "#fff"} />
              {u.is_promoter && <Badge label="PROMOTEUR" color="#A855F7" />}
              <Badge label={`Niveau ${u.max_level}`} color="#22D3EE" />
              <Badge label={u.status?.toUpperCase()} color={u.status === "active" ? "#10B981" : u.status === "banned" ? "#EF4444" : "#F59E0B"} />
            </View>
          </View>
        </View>
      </LinearGradient>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.tabScroll}
        contentContainerStyle={styles.tabs}
      >
        {SECTIONS.map((s) => (
          <TouchableOpacity
            key={s.key}
            style={[styles.tab, section === s.key && { backgroundColor: s.color, borderColor: s.color }]}
            onPress={() => setSection(s.key)}
            testID={`manage-tab-${s.key}`}
          >
            <Ionicons name={s.icon} size={14} color={section === s.key ? "#fff" : s.color} />
            <Text style={[styles.tabT, section === s.key && { color: "#fff" }]}>{s.label}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <ScrollView
        style={styles.contentScroll}
        contentContainerStyle={{ padding: 16, paddingBottom: 60 }}
      >
        {/* Always-visible summary card */}
        <Card>
          <Text style={styles.sectionTitle}>Identité</Text>
          <KV k="ID" v={u.id} />
          <KV k="Username" v={u.username} />
          <KV k="E-mail" v={u.email} />
          <KV k="Téléphone" v={u.phone} />
          <KV k="Pays" v={u.country} />
          <KV k="Langue" v={u.preferred_language === "en" ? "🇬🇧 English" : "🇫🇷 Français"} />
          <KV k="Vendeur" v={u.sponsor_username || "—"} />
          <KV k="Inscription" v={formatDateTime(u.created_at)} />
          <KV k="Solde profit" v={formatFCFA(u.balance_profit)} />
          <KV k="Réserve mise à niveau" v={formatFCFA(u.balance_upgrade)} />
          <KV k="Total retiré" v={formatFCFA(u.total_withdrawn)} />
          <KV k="Retraits désactivés" v={u.withdrawals_disabled ? "Oui" : "Non"} />
        </Card>

        {section === "account" && (
          <Card style={{ marginTop: 12 }}>
            <Text style={styles.sectionTitle}>Gestion du compte</Text>
            <ActionBtn label="Bloquer" icon="ban" color={theme.colors.warning} onPress={() => doAction({ action: "block" }, "Compte bloqué")} testID="act-block" />
            <ActionBtn label="Débloquer" icon="checkmark-circle" color={theme.colors.success} onPress={() => doAction({ action: "unblock" }, "Compte débloqué")} testID="act-unblock" />
            <ActionBtn label="Bannir" icon="hand-left" color={theme.colors.danger} onPress={() => doAction({ action: "ban" }, "Utilisateur banni")} testID="act-ban" />
            <ActionBtn label="Débannir" icon="hand-right" color={theme.colors.success} onPress={() => doAction({ action: "unban" }, "Utilisateur débanni")} testID="act-unban" />
            <Input label="Nouveau mot de passe" secureTextEntry value={newPassword} onChangeText={setNewPassword} placeholder="Min 8 caractères" testID="act-new-pwd" />
            <Button title="Réinitialiser le mot de passe" variant="outline" onPress={() => doAction({ action: "reset_password", new_password: newPassword }, "Mot de passe modifié")} testID="act-reset-pwd" />
            <View style={{ height: 12 }} />
            <ActionBtn
              label="🗑️ Supprimer définitivement"
              icon="trash"
              color={theme.colors.danger}
              onPress={async () => {
                await doAction({ action: "delete" }, "Compte supprimé", "⚠️ Supprimer définitivement ce compte ? Cette action est irréversible.");
                router.back();
              }}
              testID="act-delete"
            />
          </Card>
        )}

        {section === "privileges" && (
          <Card style={{ marginTop: 12 }}>
            <Text style={styles.sectionTitle}>Gestion des privilèges</Text>
            {u.role === "admin" ? (
              <ActionBtn label="Retirer le rôle Administrateur" icon="shield-half" color={theme.colors.warning} onPress={() => doAction({ action: "remove_admin" }, "Admin retiré")} testID="priv-remove-admin" />
            ) : (
              <ActionBtn label="Nommer Administrateur" icon="shield-checkmark" color={theme.colors.primary} onPress={() => doAction({ action: "make_admin" }, "Promu admin")} testID="priv-make-admin" />
            )}
            {u.is_promoter ? (
              <ActionBtn label="Retirer le statut Promoteur" icon="star-half" color={theme.colors.warning} onPress={() => doAction({ action: "remove_promoter" }, "Promoteur retiré")} testID="priv-remove-promo" />
            ) : (
              <ActionBtn label="Marquer comme Promoteur" icon="star" color={theme.colors.secondary} onPress={() => doAction({ action: "make_promoter" }, "Marqué promoteur")} testID="priv-make-promo" />
            )}
          </Card>
        )}

        {section === "salary" && (
          <>
            <Card style={{ marginTop: 12 }}>
              <Text style={styles.sectionTitle}>Règles globales du salaire</Text>
              <Text style={styles.meta}>
                Le minimum compte les activations payées de Niveau 1 parrainées directement pendant le mois.
                Une fois le seuil atteint, toutes les ventes payées de ce mois sont prises en compte.
              </Text>
              <View style={{ height: 12 }} />
              <Input
                label="Minimum de parrainages directs payés par mois"
                value={salaryMinimumDraft}
                onChangeText={setSalaryMinimumDraft}
                keyboardType="numeric"
                editable={!salarySettingsLoading && !salarySettingsSaving}
                testID="admin-salary-minimum-referrals"
              />
              <Input
                label="Salaire par activation payée Niveau 1 (FCFA)"
                value={salaryUnitDraft}
                onChangeText={setSalaryUnitDraft}
                keyboardType="numeric"
                editable={!salarySettingsLoading && !salarySettingsSaving}
                testID="admin-salary-unit-amount"
              />
              {salarySettingsError ? <Text style={styles.errorText}>{salarySettingsError}</Text> : null}
              <Button
                title="Enregistrer les règles du salaire"
                loading={salarySettingsLoading || salarySettingsSaving}
                disabled={!salarySettingsLoaded || salarySettingsLoading}
                onPress={saveSalarySettings}
                testID="admin-salary-settings-save"
              />
            </Card>
            <Card style={{ marginTop: 12 }}>
              <Text style={styles.sectionTitle}>Programme Salaire</Text>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 12 }}>
                <Text style={styles.meta}>Statut actuel</Text>
                <Badge
                  label={u.promoter_salary_enabled ? "ACTIVÉ" : "DÉSACTIVÉ"}
                  color={u.promoter_salary_enabled ? theme.colors.success : theme.colors.textSecondary}
                />
              </View>
              <Text style={styles.meta}>
                {formatFCFA(salarySettings.unit_amount_xof)} par activation payée de Niveau 1 réalisée par un utilisateur inscrit directement.
                Il faut au moins {salarySettings.minimum_referrals} parrainage(s) direct(s) payé(s) dans le mois.
                Les commissions habituelles restent inchangées.
              </Text>
              {u.promoter_salary_enabled_at ? (
                <View style={{ marginTop: 12 }}>
                  <KV k="Dernière activation" v={`${formatDateTime(u.promoter_salary_enabled_at)} · ${u.promoter_salary_enabled_by || "Administrateur"}`} />
                </View>
              ) : null}
              {u.promoter_salary_disabled_at ? (
                <View style={{ marginTop: 4 }}>
                  <KV k="Dernière désactivation" v={`${formatDateTime(u.promoter_salary_disabled_at)} · ${u.promoter_salary_disabled_by || "Administrateur"}`} />
                </View>
              ) : null}
              <View style={{ height: 12 }} />
              {u.promoter_salary_enabled ? (
                <ActionBtn
                  label={salarySaving ? "Désactivation…" : "Désactiver le salaire"}
                  icon="pause-circle"
                  color={theme.colors.warning}
                  onPress={() => updateSalaryProgram(false)}
                  testID="admin-salary-disable"
                />
              ) : (
                <ActionBtn
                  label={salarySaving ? "Activation…" : "Activer le salaire"}
                  icon="play-circle"
                  color={theme.colors.success}
                  onPress={() => updateSalaryProgram(true)}
                  testID="admin-salary-enable"
                />
              )}
              <View style={{ height: 14 }} />
              <Text style={styles.sectionTitle}>Journal des changements</Text>
              {data.salary_events?.length ? data.salary_events.map((event: any) => (
                <View
                  key={event.id}
                  style={{ paddingVertical: 10, borderTopWidth: 1, borderTopColor: theme.colors.border }}
                  testID={`admin-salary-event-${event.id}`}
                >
                  <Text style={{ color: event.enabled ? theme.colors.success : theme.colors.warning, fontWeight: "800", fontSize: 12 }}>
                    {event.enabled ? "Programme activé" : "Programme désactivé"}
                  </Text>
                  <Text style={styles.meta}>
                    {formatDateTime(event.changed_at)} · {event.admin_username || "Administrateur"}
                  </Text>
                </View>
              )) : <Text style={styles.meta}>Aucun changement enregistré.</Text>}
            </Card>
          </>
        )}

        {section === "finance" && (
          <>
            <Card style={{ marginTop: 12 }}>
              <Text style={styles.sectionTitle}>Modifier le portefeuille du retrait</Text>
              {data.wallet ? (
                <Text style={styles.meta}>La correction ne modifie pas les coordonnées déjà copiées dans les retraits existants.</Text>
              ) : (
                <Text style={styles.meta}>Aucun portefeuille n’est encore enregistré pour cet utilisateur.</Text>
              )}
              <Text style={styles.lbl}>Pays</Text>
              <TouchableOpacity
                style={styles.walletSelector}
                onPress={() => setWalletCountryPickerOpen(true)}
                testID="admin-wallet-country"
              >
                <Text style={styles.walletSelectorText}>
                  {walletCountries.find((item) => item.code === walletDraft.country)?.name || walletDraft.country}
                </Text>
                <Ionicons name="chevron-down" size={18} color={theme.colors.textSecondary} />
              </TouchableOpacity>
              <Text style={styles.lbl}>Mode de retrait</Text>
              <View style={{ flexDirection: "row", gap: 8, marginBottom: 8 }}>
                {(["mobile", "crypto"] as const).map((method) => (
                  <TouchableOpacity
                    key={method}
                    style={[styles.chip, walletDraft.method === method && styles.chipOn]}
                    onPress={() => setWalletDraft((current) => ({ ...current, method }))}
                    testID={`admin-wallet-method-${method}`}
                  >
                    <Text style={[styles.chipT, walletDraft.method === method && { color: "#fff" }]}>
                      {method === "mobile" ? "Mobile Money" : "Crypto"}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <Input
                label="Nom du titulaire"
                value={walletDraft.full_name}
                onChangeText={(full_name) => setWalletDraft((current) => ({ ...current, full_name }))}
                testID="admin-wallet-holder"
              />
              {walletDraft.method === "mobile" ? (
                <>
                  <Text style={styles.lbl}>Opérateur disponible</Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
                    {availablePayoutOperators.map((operator) => (
                      <TouchableOpacity
                        key={operator.code}
                        style={[styles.chip, walletDraft.operator === operator.code && styles.chipOn]}
                        onPress={() => setWalletDraft((current) => ({ ...current, operator: operator.code }))}
                        testID={`admin-wallet-operator-${operator.code}`}
                      >
                        <Text style={[styles.chipT, walletDraft.operator === operator.code && { color: "#fff" }]}>
                          {operator.name || operator.code}
                        </Text>
                      </TouchableOpacity>
                    ))}
                    {availablePayoutOperators.length === 0 ? (
                      <Text style={styles.meta}>Aucun opérateur disponible dans ce pays.</Text>
                    ) : null}
                  </View>
                  <Input
                    label="Numéro Mobile Money"
                    value={walletDraft.phone}
                    onChangeText={(phone) => setWalletDraft((current) => ({ ...current, phone }))}
                    keyboardType="phone-pad"
                    testID="admin-wallet-phone"
                  />
                </>
              ) : (
                <Input
                  label="Adresse USDT BEP20"
                  value={walletDraft.wallet_address}
                  onChangeText={(wallet_address) => setWalletDraft((current) => ({ ...current, wallet_address }))}
                  autoCapitalize="none"
                  autoCorrect={false}
                  testID="admin-wallet-address"
                />
              )}
              {walletCatalogError ? <Text style={styles.meta}>{walletCatalogError}</Text> : null}
              <Button
                title={walletSaving ? "Enregistrement…" : "Enregistrer le portefeuille"}
                onPress={saveWallet}
                loading={walletSaving}
                disabled={walletSaving}
                testID="admin-wallet-save"
              />
            </Card>
            <Card style={{ marginTop: 12 }}>
              <Text style={styles.sectionTitle}>Retraits</Text>
              {u.withdrawals_disabled ? (
                <ActionBtn label="Débloquer les retraits" icon="lock-open" color={theme.colors.success} onPress={() => doAction({ action: "enable_withdrawals" }, "Retraits débloqués")} testID="fin-enable-wd" />
              ) : (
                <ActionBtn label="Bloquer les retraits" icon="lock-closed" color={theme.colors.warning} onPress={() => doAction({ action: "disable_withdrawals" }, "Retraits bloqués")} testID="fin-disable-wd" />
              )}
            </Card>
            <Card style={{ marginTop: 12 }}>
              <Text style={styles.sectionTitle}>Créditer le portefeuille</Text>
              <BucketSelector value={creditBucket} onChange={setCreditBucket} />
              <Input label="Montant (FCFA)" keyboardType="numeric" value={creditAmount} onChangeText={setCreditAmount} testID="fin-credit-amount" />
              <Button title={`Créditer ${formatFCFA(parseInt(creditAmount || "0", 10))}`} onPress={() => doAction({ action: "credit_wallet", amount: parseInt(creditAmount || "0", 10), bucket: creditBucket }, "Portefeuille crédité")} testID="fin-credit-btn" />
            </Card>
            <Card style={{ marginTop: 12 }}>
              <Text style={styles.sectionTitle}>Débiter le portefeuille</Text>
              <BucketSelector value={debitBucket} onChange={setDebitBucket} />
              <Input label="Montant (FCFA)" keyboardType="numeric" value={debitAmount} onChangeText={setDebitAmount} testID="fin-debit-amount" />
              <Button title={`Débiter ${formatFCFA(parseInt(debitAmount || "0", 10))}`} variant="danger" onPress={() => doAction({ action: "debit_wallet", amount: parseInt(debitAmount || "0", 10), bucket: debitBucket }, "Portefeuille débité")} testID="fin-debit-btn" />
            </Card>
          </>
        )}

        {section === "network" && (
          <>
            <Card style={{ marginTop: 12 }}>
              <Text style={styles.sectionTitle}>Modifier le vendeur</Text>
              <Input label="Nouveau vendeur (username)" value={newSponsor} onChangeText={setNewSponsor} autoCapitalize="none" testID="net-new-sponsor" />
              <Button title="Changer le vendeur" onPress={() => doAction({ action: "change_sponsor", new_sponsor_username: newSponsor }, "Vendeur modifié")} testID="net-change-sponsor" />
            </Card>
            <Card style={{ marginTop: 12 }}>
              <Text style={styles.sectionTitle}>Déplacer dans la matrice</Text>
              <Text style={styles.lbl}>Niveau</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 4 }}>
                {Array.from({ length: 12 }).map((_, i) => (
                  <TouchableOpacity key={i + 1} style={[styles.chip, moveLevel === String(i + 1) && styles.chipOn]} onPress={() => setMoveLevel(String(i + 1))}>
                    <Text style={[styles.chipT, moveLevel === String(i + 1) && { color: "#fff" }]}>N{i + 1}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              <Input label="Nouveau parent (username)" value={moveParent} onChangeText={setMoveParent} autoCapitalize="none" testID="net-move-parent" />
              <Text style={styles.lbl}>Jambe</Text>
              <View style={{ flexDirection: "row", gap: 8, marginBottom: 12 }}>
                <TouchableOpacity style={[styles.chip, moveLeg === "left" && styles.chipOn]} onPress={() => setMoveLeg("left")}>
                  <Text style={[styles.chipT, moveLeg === "left" && { color: "#fff" }]}>← Gauche</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.chip, moveLeg === "right" && styles.chipOn]} onPress={() => setMoveLeg("right")}>
                  <Text style={[styles.chipT, moveLeg === "right" && { color: "#fff" }]}>Droite →</Text>
                </TouchableOpacity>
              </View>
              <Button title="Déplacer" onPress={() => doAction({ action: "move_matrix", level: parseInt(moveLevel, 10), new_parent_username: moveParent, new_leg: moveLeg }, "Position modifiée")} testID="net-move-btn" />
            </Card>
            <Card style={{ marginTop: 12 }}>
              <Text style={styles.sectionTitle}>Positions actuelles dans les matrices</Text>
              {data.placements.length === 0 ? (
                <Text style={{ color: theme.colors.textSecondary }}>Aucune position.</Text>
              ) : (
                data.placements.sort((a: any, b: any) => a.level - b.level).map((p: any) => (
                  <View key={p.level} style={styles.placement}>
                    <Text style={styles.placeLvl}>Niveau {p.level}</Text>
                    <Text style={styles.placeMeta}>Parent: {p.parent_id?.substring(0, 8) || "—"} • Leg: {p.leg || "—"} {p.is_spillover ? "• 🔷 Spillover" : ""}</Text>
                  </View>
                ))
              )}
            </Card>
          </>
        )}

        {section === "level" && (
          <>
            <Card style={{ marginTop: 12 }}>
              <Text style={styles.sectionTitle}>Activation manuelle</Text>
              <Text style={styles.lbl}>Niveau à activer (prochain: {u.max_level + 1})</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 4 }}>
                {Array.from({ length: 12 }).map((_, i) => (
                  <TouchableOpacity key={i + 1} style={[styles.chip, activateLevel === String(i + 1) && styles.chipOn]} onPress={() => setActivateLevel(String(i + 1))}>
                    <Text style={[styles.chipT, activateLevel === String(i + 1) && { color: "#fff" }]}>N{i + 1}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              <View style={{ height: 12 }} />
              <Button title={`Activer Niveau ${activateLevel}`} onPress={() => doAction({ action: "activate_level", level: parseInt(activateLevel, 10) }, "Niveau activé")} testID="lvl-activate" />
              <View style={{ height: 8 }} />
              <Button title={`Désactiver Niveau ${u.max_level} (le plus haut)`} variant="danger" onPress={() => doAction({ action: "deactivate_level", level: u.max_level }, "Niveau désactivé")} testID="lvl-deactivate" />
            </Card>
            <Card style={{ marginTop: 12 }}>
              <Text style={styles.sectionTitle}>Historique des activations</Text>
              {data.activations.length === 0 ? (
                <Text style={{ color: theme.colors.textSecondary }}>Aucune activation.</Text>
              ) : (
                data.activations.map((a: any) => (
                  <View key={a.id} style={styles.actItem}>
                    <Text style={{ fontWeight: "700", color: theme.colors.textPrimary }}>Niveau {a.level} — {formatFCFA(a.amount)}</Text>
                    <Text style={styles.meta}>{a.payment_method} {a.operator ? `(${a.operator})` : ""}</Text>
                    <Text style={styles.meta}>{formatDateTime(a.created_at)}</Text>
                    <View style={[styles.pill, { backgroundColor: a.status === "validated" ? theme.colors.successBg : a.status === "rejected" ? theme.colors.dangerBg : theme.colors.warningBg, alignSelf: "flex-start", marginTop: 4 }]}>
                      <Text style={{ fontWeight: "700", fontSize: 11, color: a.status === "validated" ? theme.colors.success : a.status === "rejected" ? theme.colors.danger : theme.colors.warning }}>
                        {a.status}
                      </Text>
                    </View>
                  </View>
                ))
              )}
            </Card>
          </>
        )}

        {section === "history" && (
          <Card style={{ marginTop: 12 }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <Text style={styles.sectionTitle}>📊 Historique Complet ({history?.length ?? 0})</Text>
              <TouchableOpacity
                onPress={() => { setHistory(null); loadHistory(); }}
                style={{ padding: 6 }}
                testID="history-refresh"
              >
                <Ionicons name="refresh" size={18} color={theme.colors.primary} />
              </TouchableOpacity>
            </View>

            <Input
              label="🔍 Rechercher"
              value={historySearch}
              onChangeText={setHistorySearch}
              placeholder="Nom, ID, type, montant…"
              testID="history-search"
            />

            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 4 }}>
              {(["all", "commission", "activation", "withdrawal", "mission"] as const).map((f) => {
                const lbl = f === "all" ? "Tout" : f === "commission" ? "💰 Ventes" : f === "activation" ? "Activations" : f === "withdrawal" ? "Retraits" : "Missions";
                const on = historyFilter === f;
                return (
                  <TouchableOpacity
                    key={f}
                    style={[styles.chip, on && styles.chipOn]}
                    onPress={() => setHistoryFilter(f)}
                    testID={`history-filter-${f}`}
                  >
                    <Text style={[styles.chipT, on && { color: "#fff" }]}>{lbl}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <View style={{ height: 10 }} />

            {history === null ? (
              <Text style={{ color: theme.colors.textSecondary }}>Chargement…</Text>
            ) : (() => {
                const q = historySearch.trim().toLowerCase();
                const filtered = history.filter((t: any) => {
                  if (historyFilter === "commission" && !String(t.type).startsWith("commission_")) return false;
                  if (historyFilter === "activation" && t.type !== "activation" && t.type !== "payment") return false;
                  if (historyFilter === "withdrawal" && t.type !== "withdrawal") return false;
                  if (historyFilter === "mission" && t.type !== "mission") return false;
                  if (!q) return true;
                  const hay = [
                    t.label, t.type, t.status, t.from_username, t.from_user_id, t.ref,
                    String(t.amount), String(t.level), t.meta?.operator, t.meta?.transaction_ref,
                  ].filter(Boolean).join(" ").toLowerCase();
                  return hay.includes(q);
                });

                if (filtered.length === 0) {
                  return <Text style={{ color: theme.colors.textSecondary }}>Aucune transaction.</Text>;
                }

                return filtered.map((t: any, idx: number) => {
                  const isCommission = String(t.type).startsWith("commission_");
                  const isWd = t.type === "withdrawal";
                  const isIncoming = isCommission || t.type === "mission";
                  const sign = isWd ? "−" : isIncoming ? "+" : "↓";
                  const color = isIncoming ? theme.colors.success : isWd ? theme.colors.danger : theme.colors.textPrimary;
                  const icon = isCommission ? "trending-up" : t.type === "mission" ? "trophy" : isWd ? "arrow-up-circle" : t.type === "payment" ? "card" : "ribbon";
                  const rowKey = `${t.ref || idx}-${t.type}-${idx}`;
                  const wdOpen = !!expandedWd[rowKey];
                  const RowContent = (
                    <View style={styles.historyItem}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <View style={[styles.histIcon, { backgroundColor: isCommission ? "#DCFCE7" : isWd ? "#FEE2E2" : t.type === "mission" ? "#FEF3C7" : "#DBEAFE" }]}>
                          <Ionicons name={icon as any} size={14} color={isCommission ? theme.colors.success : isWd ? theme.colors.danger : t.type === "mission" ? theme.colors.warning : theme.colors.primary} />
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={{ color: theme.colors.textPrimary, fontWeight: "700", fontSize: 13 }}>{t.label}</Text>
                          <Text style={{ color: theme.colors.textSecondary, fontSize: 10, marginTop: 2 }}>{formatDateTime(t.date)}</Text>
                        </View>
                        <View style={{ alignItems: "flex-end" }}>
                          <Text style={{ color, fontWeight: "800", fontSize: 13 }}>{sign} {formatFCFA(t.amount)}</Text>
                          <Text style={{ color: theme.colors.textSecondary, fontSize: 9 }}>{t.status}</Text>
                        </View>
                        {isWd ? (
                          <Ionicons name={wdOpen ? "chevron-up" : "chevron-down"} size={16} color={theme.colors.textSecondary} />
                        ) : null}
                      </View>
                      {isCommission && (t.from_username || t.from_user_id) && (
                        <View style={styles.histMeta}>
                          {t.from_username ? (
                            <Text style={styles.histMetaTxt}>👤 Provenance : <Text style={{ fontWeight: "700", color: theme.colors.primary }}>{t.from_username}</Text></Text>
                          ) : null}
                          {t.from_user_id ? (
                            <Text style={[styles.histMetaTxt, { fontFamily: "monospace", fontSize: 9 }]} numberOfLines={1}>🆔 {t.from_user_id}</Text>
                          ) : null}
                          {t.level != null ? (
                            <Text style={styles.histMetaTxt}>📊 Niveau {t.level}</Text>
                          ) : null}
                        </View>
                      )}
                      {t.meta?.transaction_ref ? (
                        <Text style={[styles.histMetaTxt, { fontFamily: "monospace", fontSize: 9, marginTop: 2 }]} numberOfLines={1}>Réf : {t.meta.transaction_ref}</Text>
                      ) : null}
                      {isWd && wdOpen ? (
                        <View style={{
                          marginTop: 10, padding: 12,
                          borderRadius: theme.radius.md, backgroundColor: theme.colors.surfaceMuted,
                          borderWidth: 1, borderColor: theme.colors.border, gap: 6,
                        }} testID={`wd-details-${rowKey}`}>
                          <Text style={{ color: theme.colors.textPrimary, fontWeight: "800", fontSize: 12, marginBottom: 2 }}>
                            💳 Portefeuille utilisé pour ce retrait
                          </Text>
                          {t.meta?.full_name ? (
                            <WdKv k="Bénéficiaire" v={t.meta.full_name} onCopy={copy} />
                          ) : null}
                          {t.meta?.phone ? (
                            <WdKv k="Numéro" v={t.meta.phone} onCopy={copy} />
                          ) : null}
                          {t.meta?.operator ? (
                            <WdKv k="Opérateur" v={t.meta.operator} onCopy={copy} />
                          ) : null}
                          {t.meta?.country ? (
                            <WdKv k="Pays" v={t.meta.country} onCopy={copy} />
                          ) : null}
                          {t.meta?.network ? (
                            <WdKv k="Réseau" v={t.meta.network} onCopy={copy} />
                          ) : null}
                          {t.meta?.wallet_address ? (
                            <WdKv k="Adresse" v={t.meta.wallet_address} onCopy={copy} />
                          ) : null}
                          {t.meta?.wallet ? (
                            <WdKv k="Portefeuille source" v={t.meta.wallet} onCopy={copy} />
                          ) : null}
                          {t.meta?.reject_reason ? (
                            <Text style={{ color: theme.colors.danger, fontSize: 11, marginTop: 4 }}>❌ {t.meta.reject_reason}</Text>
                          ) : null}
                          {t.fee != null ? (
                            <Text style={{ color: theme.colors.textSecondary, fontSize: 10, marginTop: 4 }}>
                              Frais : {formatFCFA(t.fee)} · Net : {formatFCFA(t.net ?? t.amount)}
                            </Text>
                          ) : null}
                        </View>
                      ) : null}
                    </View>
                  );
                  if (!isWd) return <View key={rowKey}>{RowContent}</View>;
                  return (
                    <TouchableOpacity
                      key={rowKey}
                      activeOpacity={0.7}
                      onPress={() => toggleExpand(rowKey)}
                      testID={`wd-toggle-${rowKey}`}
                    >
                      {RowContent}
                    </TouchableOpacity>
                  );
                });
              })()
            }
          </Card>
        )}

        {section === "notes" && (
          <>
            <Card style={{ marginTop: 12 }}>
              <Text style={styles.sectionTitle}>Ajouter une note administrative</Text>
              <Input label="Note" value={noteText} onChangeText={setNoteText} multiline numberOfLines={4} testID="note-text" />
              <Button title="Enregistrer la note" onPress={async () => {
                await doAction({ action: "add_note", note: noteText }, "Note ajoutée");
                setNoteText("");
              }} testID="note-save" />
            </Card>
            <Card style={{ marginTop: 12 }}>
              <Text style={styles.sectionTitle}>Notes existantes ({data.notes.length})</Text>
              {data.notes.length === 0 ? (
                <Text style={{ color: theme.colors.textSecondary }}>Aucune note.</Text>
              ) : (
                data.notes.map((n: any) => (
                  <View key={n.id} style={styles.noteItem}>
                    <Text style={{ color: theme.colors.textPrimary }}>{n.note}</Text>
                    <Text style={styles.meta}>par {n.admin_username || "admin"} • {formatDateTime(n.at)}</Text>
                  </View>
                ))
              )}
            </Card>
          </>
        )}

        {section === "tree" && (
          <Card style={{ marginTop: 12 }}>
            <Text style={styles.sectionTitle}>Arbre généalogique — Niveau {treeLevel}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 4 }}>
              {Array.from({ length: 12 }).map((_, i) => (
                <TouchableOpacity key={i + 1} style={[styles.chip, treeLevel === i + 1 && styles.chipOn]} onPress={() => setTreeLevel(i + 1)}>
                  <Text style={[styles.chipT, treeLevel === i + 1 && { color: "#fff" }]}>N{i + 1}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <View style={{ height: 12 }} />
            {(!tree || tree.layers.every((l: any[]) => l.length === 0)) ? (
              <Text style={{ color: theme.colors.textSecondary }}>Aucun descendant à ce niveau.</Text>
            ) : (
              tree.layers.map((layer: any[], idx: number) => (
                layer.length > 0 ? (
                  <View key={idx} style={styles.layer}>
                    <Text style={styles.layerLbl}>Couche {idx + 1} ({layer.length})</Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {layer.map((m: any) => (
                        <View key={m.user_id} style={[styles.node, m.user?.status === "active" ? styles.nodeOn : styles.nodeOff]}>
                          <Text style={{ color: "#fff", fontWeight: "700", fontSize: 11 }}>{m.user?.username || "?"}</Text>
                          <Text style={{ color: "#fff", fontSize: 9 }}>N{m.user?.max_level || 0} • {m.leg || "—"}</Text>
                        </View>
                      ))}
                    </View>
                  </View>
                ) : null
              ))
            )}
          </Card>
        )}
      </ScrollView>
      <Modal
        visible={walletCountryPickerOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setWalletCountryPickerOpen(false)}
      >
        <Pressable style={styles.walletModalBackdrop} onPress={() => setWalletCountryPickerOpen(false)}>
          <View style={styles.walletModalCard}>
            <Text style={styles.sectionTitle}>Choisir le pays</Text>
            <ScrollView>
              {walletCountries.map((country) => (
                <TouchableOpacity
                  key={country.code}
                  style={styles.walletCountryRow}
                  onPress={() => {
                    const operators = payoutCountries.find((item) => item.code === country.code)?.operators || [];
                    setWalletDraft((current) => ({
                      ...current,
                      country: country.code,
                      operator: current.method === "mobile" && !operators.some((item) => item.code === current.operator)
                        ? operators[0]?.code || ""
                        : current.operator,
                    }));
                    setWalletCountryPickerOpen(false);
                  }}
                  testID={`admin-wallet-country-${country.code}`}
                >
                  <Text style={styles.walletSelectorText}>{country.name} ({country.code})</Text>
                  {walletDraft.country === country.code ? <Ionicons name="checkmark" size={18} color={theme.colors.success} /> : null}
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}

function KV({ k, v }: { k: string; v: any }) {
  return (
    <View style={styles.kv}>
      <Text style={styles.kvK}>{k}</Text>
      <Text style={styles.kvV} numberOfLines={1}>{String(v ?? "—")}</Text>
    </View>
  );
}

function Badge({ label, color }: { label: string; color: string }) {
  return (
    <View style={[styles.badge, { borderColor: color }]}>
      <Text style={[styles.badgeT, { color }]}>{label}</Text>
    </View>
  );
}

function ActionBtn({ label, icon, color, onPress, testID }: { label: string; icon: any; color: string; onPress: () => void; testID?: string }) {
  return (
    <TouchableOpacity style={[styles.actionBtn, { borderColor: color }]} onPress={onPress} testID={testID}>
      <Ionicons name={icon} size={18} color={color} />
      <Text style={[styles.actionBtnT, { color }]}>{label}</Text>
      <Ionicons name="chevron-forward" size={16} color={color} />
    </TouchableOpacity>
  );
}

function BucketSelector({ value, onChange }: { value: "profit" | "upgrade"; onChange: (v: "profit" | "upgrade") => void }) {
  return (
    <View style={{ flexDirection: "row", gap: 8, marginBottom: 8 }}>
      <TouchableOpacity style={[styles.chip, value === "profit" && styles.chipOn]} onPress={() => onChange("profit")}>
        <Text style={[styles.chipT, value === "profit" && { color: "#fff" }]}>💎 Profit</Text>
      </TouchableOpacity>
      <TouchableOpacity style={[styles.chip, value === "upgrade" && styles.chipOn]} onPress={() => onChange("upgrade")}>
        <Text style={[styles.chipT, value === "upgrade" && { color: "#fff" }]}>🔒 Réserve</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background },
  header: { padding: 16, paddingTop: 24, paddingBottom: 16 },
  back: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 12, height: 36, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.25)", alignSelf: "flex-start", marginBottom: 12 },
  backLabel: { color: "#fff", fontWeight: "700", fontSize: 13 },
  avatar: { width: 56, height: 56, borderRadius: 28, backgroundColor: theme.colors.secondary, alignItems: "center", justifyContent: "center" },
  title: { color: "#fff", fontSize: 20, fontWeight: "800" },
  sub: { color: "#C7D9FF" },
  badge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 12, borderWidth: 1 },
  badgeT: { fontWeight: "800", fontSize: 10 },
  tabScroll: { height: 54, flexGrow: 0, flexShrink: 0 },
  tabs: { paddingHorizontal: 12, gap: 6, alignItems: "center", minHeight: 54 },
  contentScroll: { flex: 1, minHeight: 0 },
  tab: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: "#fff", borderRadius: 24, borderWidth: 1, borderColor: theme.colors.border },
  tabT: { fontWeight: "700", color: theme.colors.textPrimary, fontSize: 12 },
  sectionTitle: { fontWeight: "800", color: theme.colors.textPrimary, marginBottom: 10, fontSize: 16 },
  errorText: { color: theme.colors.danger, fontSize: 12, marginBottom: 10 },
  kv: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 4 },
  kvK: { color: theme.colors.textSecondary, fontSize: 12 },
  kvV: { color: theme.colors.textPrimary, fontWeight: "600", fontSize: 12, maxWidth: "60%" },
  walletSelector: { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 12, padding: 12, flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  walletSelectorText: { color: theme.colors.textPrimary, fontWeight: "600" },
  walletModalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.5)", alignItems: "center", justifyContent: "center", padding: 20 },
  walletModalCard: { backgroundColor: theme.colors.surface, borderRadius: 20, padding: 16, width: "100%", maxWidth: 420, maxHeight: "80%" },
  walletCountryRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  actionBtn: { flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderRadius: 14, borderWidth: 1.5, marginBottom: 8 },
  actionBtnT: { flex: 1, fontWeight: "700" },
  lbl: { color: theme.colors.textPrimary, fontWeight: "600", marginBottom: 6, marginTop: 4 },
  chip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 12, backgroundColor: theme.colors.surfaceSecondary, borderWidth: 1, borderColor: theme.colors.border },
  chipOn: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  chipT: { color: theme.colors.textPrimary, fontWeight: "700", fontSize: 12 },
  placement: { paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  placeLvl: { fontWeight: "700", color: theme.colors.textPrimary },
  placeMeta: { color: theme.colors.textSecondary, fontSize: 12 },
  actItem: { paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  meta: { color: theme.colors.textSecondary, fontSize: 12 },
  pill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10 },
  noteItem: { padding: 10, backgroundColor: theme.colors.surfaceSecondary, borderRadius: 12, marginBottom: 8 },
  layer: { marginBottom: 12 },
  layerLbl: { fontWeight: "700", color: theme.colors.textSecondary, fontSize: 12, marginBottom: 4 },
  node: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, minWidth: 70, alignItems: "center" },
  nodeOn: { backgroundColor: theme.colors.success },
  nodeOff: { backgroundColor: theme.colors.textSecondary },
  historyItem: { paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  histIcon: { width: 32, height: 32, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  histMeta: { marginTop: 4, paddingLeft: 40, gap: 2 },
  histMetaTxt: { color: theme.colors.textSecondary, fontSize: 11 },
});

/**
 * WdKv — key/value row for the expanded withdrawal details panel.
 * Includes a small COPIER pill on the right so the admin can grab a phone
 * number or an address in one tap.
 */
function WdKv({ k, v, onCopy }: { k: string; v: string; onCopy: (t: string) => void }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <Text style={{ color: theme.colors.textSecondary, fontSize: 11, fontWeight: "700", letterSpacing: 0.2 }}>{k}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", flex: 1, justifyContent: "flex-end", gap: 6 }}>
        <Text style={{ color: theme.colors.textPrimary, fontSize: 12, fontWeight: "700" }} numberOfLines={1}>{v}</Text>
        <TouchableOpacity
          onPress={() => onCopy(v)}
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
          style={{ flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 6, paddingVertical: 3, borderRadius: 8, backgroundColor: theme.colors.primary + "18" }}
        >
          <Ionicons name="copy-outline" size={11} color={theme.colors.primary} />
          <Text style={{ color: theme.colors.primary, fontSize: 9, fontWeight: "800", letterSpacing: 0.3 }}>COPIER</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}
