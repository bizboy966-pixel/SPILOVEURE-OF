/**
 * Admin — Manage paid missions.
 *
 * Tabs:
 *   1) Missions   — CRUD, with MediaUploader for the video URL field.
 *   2) Retraits   — pending mission-withdrawal requests (validate / reject).
 *   3) Statistiques — totals + per-type breakdown.
 */
import React, { useEffect, useState, useCallback, useRef } from "react";
import { ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View, Alert } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import { api } from "@/src/api";
import { theme } from "@/src/theme";
import { MediaUploader } from "@/src/components/MediaUploader";

const TYPES = ["youtube", "tiktok", "instagram", "facebook", "questionnaire"];
const TYPE_LABEL: Record<string, string> = {
  youtube: "📺 YouTube",
  tiktok: "🎵 TikTok",
  instagram: "📸 Instagram",
  facebook: "📘 Facebook",
  questionnaire: "📝 Questionnaire",
};

type Tab = "missions" | "schedule" | "payout" | "withdrawals" | "stats";

const DAY_LABELS = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];

export default function AdminMissions() {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("missions");
  const [items, setItems] = useState<any[]>([]);
  const [q, setQ] = useState("");
  const [stats, setStats] = useState<any>(null);
  const [editing, setEditing] = useState<any | null>(null);
  const [withdrawals, setWithdrawals] = useState<any[]>([]);
  const [wdFilter, setWdFilter] = useState<"" | "pending" | "validated" | "rejected">("pending");
  const [schedule, setSchedule] = useState<any | null>(null);
  const [savingSched, setSavingSched] = useState(false);
  const [savingMission, setSavingMission] = useState(false);
  const [busyWithdrawalId, setBusyWithdrawalId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const saveLock = useRef(false);
  const withdrawalActionLock = useRef(false);
  const [payout, setPayout] = useState<any | null>(null);
  const [payoutMin, setPayoutMin] = useState<string>("");
  const [payoutFee, setPayoutFee] = useState<string>("");
  const [savingPayout, setSavingPayout] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      if (tab === "missions") {
        setItems((await api.get<any[]>(`/admin/missions${q ? `?q=${encodeURIComponent(q)}` : ""}`)) || []);
      } else if (tab === "stats") {
        setStats(await api.get<any>("/admin/missions/stats"));
      } else if (tab === "withdrawals") {
        const result = await api.get<any>(`/admin/mission-withdrawals${wdFilter ? `?status=${wdFilter}` : ""}`);
        setWithdrawals(result.items || []);
      } else if (tab === "schedule") {
        setSchedule(await api.get<any>("/admin/missions-schedule"));
      } else if (tab === "payout") {
        const result = await api.get<any>("/admin/mission-payout");
        setPayout(result || null);
        if (result?.config) {
          setPayoutMin(String(result.config.min_withdrawal ?? ""));
          setPayoutFee(String(result.config.fee_percent ?? ""));
        }
      }
    } catch (e: any) {
      const detail = e?.detail;
      setLoadError(typeof detail === "string" ? detail : detail ? JSON.stringify(detail) : e?.message || "Impossible de charger les données.");
    }
  }, [q, tab, wdFilter]);

  useEffect(() => { load(); }, [load]);

  const toggleDay = (d: number) => {
    if (!schedule) return;
    const cur: number[] = schedule.schedule?.allowed_days || [];
    const next = cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort();
    setSchedule({ ...schedule, schedule: { ...schedule.schedule, allowed_days: next } });
  };

  const savePayout = async () => {
    const minV = parseFloat(payoutMin);
    const feeV = parseFloat(payoutFee);
    if (Number.isNaN(minV) || minV < 0) {
      if (typeof window !== "undefined") window.alert("❌ Retrait minimum invalide.");
      return;
    }
    if (Number.isNaN(feeV) || feeV < 0 || feeV > 100) {
      if (typeof window !== "undefined") window.alert("❌ Frais doit être entre 0 et 100.");
      return;
    }
    if (saveLock.current) return;
    saveLock.current = true;
    setSavingPayout(true);
    try {
      const r = await api.put<any>("/admin/mission-payout", { min_withdrawal: minV, fee_percent: feeV });
      setPayout((previous: any) => ({ ...(previous || {}), config: r.config }));
      if (typeof window !== "undefined") window.alert(`✅ Configuration mise à jour\nMinimum : ${r.config.min_withdrawal} FCFA\nFrais : ${r.config.fee_percent}%`);
    } catch (e: any) {
      const msg = e?.detail ? (typeof e.detail === "string" ? e.detail : JSON.stringify(e.detail)) : "Échec";
      if (typeof window !== "undefined") window.alert(`❌ ${msg}`);
    } finally {
      saveLock.current = false;
      setSavingPayout(false);
    }
  };

  const saveSchedule = async () => {
    if (!schedule || saveLock.current) return;
    saveLock.current = true;
    setSavingSched(true);
    try {
      const r = await api.put<any>("/admin/missions-schedule", schedule.schedule);
      setSchedule(r);
      if (typeof window !== "undefined") window.alert(`✅ Programmation sauvegardée\n${r.label}\nÉtat actuel : ${r.window_open_now ? "🟢 Ouvert" : "🔴 Fermé"}`);
    } catch (e: any) {
      const msg = e?.detail ? (typeof e.detail === "string" ? e.detail : JSON.stringify(e.detail)) : "Échec";
      if (typeof window !== "undefined") window.alert(`❌ ${msg}`);
    } finally {
      saveLock.current = false;
      setSavingSched(false);
    }
  };

  const save = async () => {
    // Frontend validation
    const title = String(editing.title || "").trim();
    if (!title) {
      if (typeof window !== "undefined") window.alert("❌ Le titre est obligatoire");
      return;
    }
    const duration = parseInt(String(editing.duration_seconds), 10);
    if (!Number.isFinite(duration) || duration < 0 || duration > 3600) {
      if (typeof window !== "undefined") window.alert("❌ Durée invalide (0 à 3600 secondes)");
      return;
    }
    const reward = parseFloat(String(editing.reward));
    if (!Number.isFinite(reward) || reward < 0) {
      if (typeof window !== "undefined") window.alert("❌ Récompense invalide");
      return;
    }
    if (saveLock.current) return;
    saveLock.current = true;
    setSavingMission(true);
    try {
      const body = {
        title,
        description: String(editing.description || ""),
        type: editing.type || "youtube",
        url: String(editing.url || ""),
        duration_seconds: duration,
        reward,
        question: String(editing.question || ""),
        correct_answer: String(editing.correct_answer || ""),
        expires_at: editing.expires_at ? String(editing.expires_at) : null,
        active: editing.active !== false,
      };
      const saved = editing.id
        ? await api.put<any>(`/admin/missions/${editing.id}`, body)
        : await api.post<any>("/admin/missions", body);
      setItems((previous) => editing.id
        ? previous.map((row) => row.id === editing.id ? { ...row, ...saved } : row)
        : [saved, ...previous]);
      setEditing(null);
      if (typeof window !== "undefined") window.alert("✅ Mission enregistrée");
    } catch (e: any) {
      const msg = e?.detail
        ? (typeof e.detail === "string" ? e.detail : JSON.stringify(e.detail))
        : "Échec de l'enregistrement";
      if (typeof window !== "undefined") window.alert(`❌ ${msg}`);
      else Alert.alert("Erreur", msg);
    } finally {
      saveLock.current = false;
      setSavingMission(false);
    }
  };

  const del = async (m: any) => {
    if (typeof window !== "undefined" && !window.confirm(`Supprimer "${m.title}" ?`)) return;
    try {
      await api.delete(`/admin/missions/${m.id}`);
      setItems((previous) => previous.filter((row) => row.id !== m.id));
    } catch (e: any) {
      const msg = e?.detail ? (typeof e.detail === "string" ? e.detail : JSON.stringify(e.detail)) : "Échec";
      if (typeof window !== "undefined") window.alert(`❌ ${msg}`);
      else Alert.alert("Erreur", msg);
    }
  };

  const decide = async (w: any, action: "validate" | "reject") => {
    const label = action === "validate" ? "Valider" : "Rejeter";
    if (typeof window !== "undefined" && !window.confirm(`${label} le retrait de ${Math.round(w.amount)} FCFA (${TYPE_LABEL[w.wallet] || w.wallet}) pour ${w.username || w.user_id} ?`)) return;
    if (withdrawalActionLock.current) return;
    withdrawalActionLock.current = true;
    setBusyWithdrawalId(w.id);
    try {
      const result = await api.post<any>(`/admin/mission-withdrawals/${w.id}/action`, { action });
      if (result?.ok === false) throw new Error(result.message || result.detail || "Le serveur n’a pas confirmé l’opération.");
      const status = result?.status || (action === "validate" ? "validated" : "rejected");
      setWithdrawals((previous) => wdFilter
        ? previous.filter((row) => row.id !== w.id)
        : previous.map((row) => row.id === w.id ? { ...row, status } : row));
      if (typeof window !== "undefined") window.alert(`✅ Retrait ${action === "validate" ? "validé" : "rejeté"}`);
    } catch (e: any) {
      const msg = e?.detail ? (typeof e.detail === "string" ? e.detail : JSON.stringify(e.detail)) : "Échec";
      if (typeof window !== "undefined") window.alert(`❌ ${msg}`);
      else Alert.alert("Erreur", msg);
    } finally {
      withdrawalActionLock.current = false;
      setBusyWithdrawalId(null);
    }
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <LinearGradient colors={theme.colors.primaryGradient} style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} testID="missions-admin-back">
          <Ionicons name="chevron-back" size={22} color="#fff" />
        </TouchableOpacity>
        <Text style={styles.hTitle}>🎥 Gestion des Missions</Text>
        {tab === "missions" ? (
          <TouchableOpacity
            onPress={() => setEditing({ type: "youtube", duration_seconds: 60, reward: 50, active: true })}
            testID="add-mission-btn"
          >
            <Ionicons name="add-circle" size={26} color="#fff" />
          </TouchableOpacity>
        ) : <View style={{ width: 26 }} />}
      </LinearGradient>

      {/* Tabs */}
      <View style={styles.tabRow}>
        {(["missions", "schedule", "payout", "withdrawals", "stats"] as Tab[]).map((t) => (
          <TouchableOpacity
            key={t}
            style={[styles.tab, tab === t && styles.tabOn]}
            onPress={() => setTab(t)}
            testID={`admin-missions-tab-${t}`}
          >
            <Text style={[styles.tabTxt, tab === t && { color: "#fff" }]}>
              {t === "missions" ? "🎬 Missions" :
               t === "schedule" ? "⏰ Programmation" :
               t === "payout" ? "💸 Config Retraits" :
               t === "withdrawals" ? `💰 Retraits${withdrawals.length ? ` (${withdrawals.length})` : ""}` :
               "📊 Stats"}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <ScrollView contentContainerStyle={{ padding: 12, paddingBottom: 80 }}>
        {loadError ? (
          <Text testID="missions-admin-load-error" style={styles.loadError}>{loadError}</Text>
        ) : null}
        {tab === "missions" && (
          <>
            <View style={styles.searchBox}>
              <Ionicons name="search" size={14} color={theme.colors.textSecondary} />
              <TextInput
                placeholder="Rechercher (titre, ID, type)…"
                placeholderTextColor={theme.colors.textSecondary}
                style={styles.searchI}
                value={q}
                onChangeText={setQ}
                testID="missions-search"
              />
              {q.length > 0 && (
                <TouchableOpacity onPress={() => setQ("")}>
                  <Ionicons name="close-circle" size={16} color={theme.colors.textSecondary} />
                </TouchableOpacity>
              )}
            </View>

            {items.length === 0 ? <Text style={styles.empty}>Aucune mission.</Text> : items.map((m) => (
              <View key={m.id} style={styles.row} testID={`mission-row-${m.id}`}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.title}>{m.title}</Text>
                  <Text style={styles.meta}>
                    {(TYPE_LABEL[m.type] || m.type.toUpperCase())} • {m.duration_seconds}s • +{Math.round(m.reward)} FCFA{m.active ? "" : " • 🚫 désactivée"}
                  </Text>
                </View>
                <TouchableOpacity style={styles.editBtn} onPress={() => setEditing(m)} testID={`edit-${m.id}`}>
                  <Ionicons name="pencil" size={14} color="#fff" />
                </TouchableOpacity>
                <TouchableOpacity style={styles.delBtn} onPress={() => del(m)} testID={`del-${m.id}`}>
                  <Ionicons name="trash" size={14} color="#fff" />
                </TouchableOpacity>
              </View>
            ))}

            {editing ? (
              <View style={styles.formCard} testID="mission-form">
                <Text style={styles.formTitle}>{editing.id ? "Modifier" : "Nouvelle mission"}</Text>
                <Text style={styles.lbl}>Titre</Text>
                <TextInput style={styles.input} value={editing.title || ""} onChangeText={(v) => setEditing({ ...editing, title: v })} testID="m-title" />
                <Text style={styles.lbl}>Description</Text>
                <TextInput style={[styles.input, { minHeight: 60 }]} multiline value={editing.description || ""} onChangeText={(v) => setEditing({ ...editing, description: v })} testID="m-desc" />
                <Text style={styles.lbl}>Type</Text>
                <View style={styles.typeRow}>
                  {TYPES.map((t) => (
                    <TouchableOpacity key={t} style={[styles.tchip, editing.type === t && styles.tchipOn]} onPress={() => setEditing({ ...editing, type: t })} testID={`m-type-${t}`}>
                      <Text style={[styles.tchipTxt, editing.type === t && { color: "#fff" }]}>{TYPE_LABEL[t] || t}</Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <Text style={styles.lbl}>Vidéo / Lien</Text>
                <Text style={styles.help}>
                  Vous pouvez importer une vidéo depuis votre appareil OU coller un lien externe (YouTube, TikTok, Instagram, Facebook).
                </Text>
                <MediaUploader
                  kind="video"
                  url={editing.url || ""}
                  onChange={(v) => setEditing({ ...editing, url: v })}
                  testID="m-upload"
                />
                <TextInput
                  style={styles.input}
                  value={editing.url || ""}
                  onChangeText={(v) => setEditing({ ...editing, url: v })}
                  placeholder="https://… ou /api/uploads/…"
                  placeholderTextColor={theme.colors.textSecondary}
                  testID="m-url"
                />

                <Text style={styles.lbl}>Durée minimum (secondes)</Text>
                <TextInput style={styles.input} keyboardType="numeric" value={String(editing.duration_seconds ?? "")} onChangeText={(v) => setEditing({ ...editing, duration_seconds: v })} testID="m-duration" />
                <Text style={styles.lbl}>Récompense (FCFA)</Text>
                <TextInput style={styles.input} keyboardType="numeric" value={String(editing.reward ?? "")} onChangeText={(v) => setEditing({ ...editing, reward: v })} testID="m-reward" />
                <Text style={styles.lbl}>Question de vérification (optionnel)</Text>
                <TextInput style={styles.input} value={editing.question || ""} onChangeText={(v) => setEditing({ ...editing, question: v })} testID="m-q" />
                <Text style={styles.lbl}>Réponse correcte (insensible à la casse)</Text>
                <TextInput style={styles.input} value={editing.correct_answer || ""} onChangeText={(v) => setEditing({ ...editing, correct_answer: v })} testID="m-ans" />
                <Text style={styles.lbl}>Date d'expiration ISO (optionnel)</Text>
                <TextInput style={styles.input} value={editing.expires_at || ""} onChangeText={(v) => setEditing({ ...editing, expires_at: v })} placeholder="2026-12-31T23:59:59Z" placeholderTextColor={theme.colors.textSecondary} testID="m-exp" />

                <TouchableOpacity
                  style={[styles.toggleRow, editing.active !== false ? styles.togOn : styles.togOff]}
                  onPress={() => setEditing({ ...editing, active: !(editing.active !== false) })}
                  testID="m-active"
                >
                  <Ionicons name={editing.active !== false ? "checkmark-circle" : "close-circle"} size={16} color="#fff" />
                  <Text style={styles.togTxt}>{editing.active !== false ? "Active" : "Désactivée"}</Text>
                </TouchableOpacity>

                <View style={{ flexDirection: "row", gap: 8, marginTop: 12 }}>
                  <TouchableOpacity style={[styles.btn, { backgroundColor: theme.colors.success, opacity: savingMission ? 0.65 : 1 }]} onPress={save} disabled={savingMission} testID="m-save">
                    <Text style={styles.btnTxt}>{savingMission ? "Enregistrement…" : "💾 Enregistrer"}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.btn, { backgroundColor: theme.colors.surfaceSecondary }]} onPress={() => setEditing(null)} testID="m-cancel">
                    <Text style={[styles.btnTxt, { color: theme.colors.textPrimary }]}>Annuler</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : null}
          </>
        )}

        {tab === "schedule" && (
          <View>
            <View style={styles.schedBanner}>
              <Ionicons name="time" size={20} color="#fff" />
              <View style={{ flex: 1, marginLeft: 8 }}>
                <Text style={{ color: "#fff", fontWeight: "800", fontSize: 13 }}>
                  État actuel : {schedule?.window_open_now ? "🟢 Missions OUVERTES" : "🔴 Missions FERMÉES"}
                </Text>
                <Text style={{ color: "#fff", fontSize: 11, opacity: 0.9, marginTop: 2 }}>
                  {schedule?.label || "Chargement…"}
                </Text>
                {schedule?.period_key_now ? (
                  <Text style={{ color: "#fff", fontSize: 10, opacity: 0.85, marginTop: 2 }}>
                    Période active : {schedule.period_key_now} • Reset auto à minuit ({schedule?.schedule?.timezone})
                  </Text>
                ) : null}
              </View>
            </View>

            <Text style={styles.schedSection}>📅 Jours de disponibilité</Text>
            <Text style={styles.schedHelp}>Cochez les jours pendant lesquels les missions sont accessibles.</Text>
            <View style={styles.daysGrid}>
              {DAY_LABELS.map((lbl, idx) => {
                const on = (schedule?.schedule?.allowed_days || []).includes(idx);
                return (
                  <TouchableOpacity
                    key={idx}
                    onPress={() => toggleDay(idx)}
                    style={[styles.dayChip, on && styles.dayChipOn]}
                    testID={`sched-day-${idx}`}
                  >
                    <Ionicons name={on ? "checkmark-circle" : "ellipse-outline"} size={14} color={on ? "#fff" : theme.colors.primary} />
                    <Text style={[styles.dayChipTxt, on && { color: "#fff" }]}>{lbl}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={styles.schedSection}>🕒 Heure de début</Text>
            <TextInput
              style={styles.input}
              value={schedule?.schedule?.open_time || ""}
              onChangeText={(v) => setSchedule({ ...schedule, schedule: { ...(schedule?.schedule || {}), open_time: v } })}
              placeholder="08:00"
              placeholderTextColor={theme.colors.textSecondary}
              testID="sched-open"
            />

            <Text style={styles.schedSection}>🕓 Heure de fin</Text>
            <TextInput
              style={styles.input}
              value={schedule?.schedule?.close_time || ""}
              onChangeText={(v) => setSchedule({ ...schedule, schedule: { ...(schedule?.schedule || {}), close_time: v } })}
              placeholder="16:00"
              placeholderTextColor={theme.colors.textSecondary}
              testID="sched-close"
            />

            <Text style={styles.schedSection}>🌍 Fuseau horaire</Text>
            <TextInput
              style={styles.input}
              value={schedule?.schedule?.timezone || ""}
              onChangeText={(v) => setSchedule({ ...schedule, schedule: { ...(schedule?.schedule || {}), timezone: v } })}
              placeholder="Africa/Lome"
              placeholderTextColor={theme.colors.textSecondary}
              testID="sched-tz"
            />

            <TouchableOpacity
              onPress={() => setSchedule({ ...schedule, schedule: { ...(schedule?.schedule || {}), enabled: !(schedule?.schedule?.enabled) } })}
              style={[styles.toggleRow, schedule?.schedule?.enabled ? styles.togOn : styles.togOff]}
              testID="sched-enabled"
            >
              <Ionicons name={schedule?.schedule?.enabled ? "checkmark-circle" : "close-circle"} size={16} color="#fff" />
              <Text style={styles.togTxt}>
                {schedule?.schedule?.enabled ? "Réactivation automatique : Activée" : "Système désactivé"}
              </Text>
            </TouchableOpacity>

            <Text style={styles.schedSection}>🔄 Rotation hebdomadaire — 1 catégorie par jour</Text>
            <Text style={styles.schedHelp}>
              Chaque jour, une seule catégorie de mission est visible pour l'utilisateur. Sélectionnez la catégorie associée à chaque jour de la semaine. Le système choisit automatiquement la prochaine mission non encore validée par l'utilisateur dans la file de cette catégorie.
            </Text>
            {schedule?.today_label ? (
              <View style={{ padding: 8, borderRadius: 10, backgroundColor: "#FEF3C7", marginBottom: 8, borderWidth: 1, borderColor: "#FCD34D" }}>
                <Text style={{ color: "#92400E", fontWeight: "800", fontSize: 12 }}>📍 Aujourd'hui : {schedule.today_label}</Text>
              </View>
            ) : null}
            {DAY_LABELS.map((lbl, idx) => {
              const key = String(idx);
              const cur = (schedule?.schedule?.day_type_map || {})[key] || "";
              return (
                <View key={`row-${idx}`} style={styles.dayMapRow}>
                  <Text style={styles.dayMapLbl}>{lbl}</Text>
                  <View style={styles.typeChips}>
                    {(["youtube", "tiktok", "instagram", "facebook", "questionnaire", ""] as const).map((t) => {
                      const on = cur === t;
                      const lblT = t === "youtube" ? "📺 YouTube" : t === "tiktok" ? "🎵 TikTok" : t === "instagram" ? "📸 IG" : t === "facebook" ? "📘 FB" : t === "questionnaire" ? "📝 Quiz" : "— Aucun";
                      return (
                        <TouchableOpacity
                          key={`${idx}-${t || "none"}`}
                          onPress={() => setSchedule({ ...schedule, schedule: { ...(schedule?.schedule || {}), day_type_map: { ...(schedule?.schedule?.day_type_map || {}), [key]: t } } })}
                          style={[styles.typeChip, on && styles.typeChipOn]}
                          testID={`sched-type-${idx}-${t || "none"}`}
                        >
                          <Text style={[styles.typeChipTxt, on && { color: "#fff" }]}>{lblT}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
              );
            })}

            <View style={styles.schedInfo}>
              <Ionicons name="information-circle" size={14} color={theme.colors.primary} />
              <Text style={styles.schedInfoTxt}>
                Chaque utilisateur ne peut effectuer chaque mission qu'UNE seule fois. La file de rotation est sans fin : importez 100 missions par catégorie et le système servira automatiquement la prochaine mission non vue le jour programmé.
              </Text>
            </View>

            <TouchableOpacity
              style={[styles.btn, { backgroundColor: theme.colors.success, marginTop: 14 }]}
              onPress={saveSchedule}
              disabled={savingSched}
              testID="sched-save"
            >
              <Text style={styles.btnTxt}>{savingSched ? "Enregistrement…" : "💾 Enregistrer la programmation"}</Text>
            </TouchableOpacity>
          </View>
        )}

        {tab === "payout" && (
          <View>
            <View style={styles.schedBanner}>
              <Ionicons name="cash" size={20} color="#fff" />
              <View style={{ flex: 1, marginLeft: 8 }}>
                <Text style={{ color: "#fff", fontWeight: "800", fontSize: 13 }}>
                  💸 Configuration des retraits Missions
                </Text>
                <Text style={{ color: "#fff", fontSize: 11, opacity: 0.9, marginTop: 2 }}>
                  Minimum actuel : {payout?.config?.min_withdrawal ?? "…"} FCFA • Frais : {payout?.config?.fee_percent ?? "…"}%
                </Text>
              </View>
            </View>

            {payout?.stats ? (
              <View style={styles.statsRow}>
                <View style={styles.stat}>
                  <Text style={styles.statN}>{payout.stats.total_count}</Text>
                  <Text style={styles.statL}>Total demandes</Text>
                </View>
                <View style={styles.stat}>
                  <Text style={[styles.statN, { color: theme.colors.warning }]}>{payout.stats.pending_count}</Text>
                  <Text style={styles.statL}>🟡 En attente</Text>
                </View>
                <View style={styles.stat}>
                  <Text style={[styles.statN, { color: theme.colors.success }]}>{payout.stats.validated_count}</Text>
                  <Text style={styles.statL}>🟢 Validés</Text>
                </View>
                <View style={styles.stat}>
                  <Text style={[styles.statN, { color: theme.colors.danger }]}>{payout.stats.rejected_count}</Text>
                  <Text style={styles.statL}>🔴 Rejetés</Text>
                </View>
              </View>
            ) : null}

            {payout?.stats ? (
              <View style={{ padding: 10, borderRadius: 12, backgroundColor: "#F0FDF4", borderWidth: 1, borderColor: "#BBF7D0", marginTop: 6 }}>
                <Text style={{ color: theme.colors.success, fontWeight: "800", fontSize: 12 }}>💰 Total validé brut : {Math.round(payout.stats.validated_amount).toLocaleString("fr-FR")} FCFA</Text>
                <Text style={{ color: theme.colors.success, fontSize: 11, marginTop: 2 }}>💵 Total payé net : {Math.round(payout.stats.validated_net).toLocaleString("fr-FR")} FCFA</Text>
                <Text style={{ color: theme.colors.warning, fontSize: 11, marginTop: 2 }}>🟡 En attente : {Math.round(payout.stats.pending_amount).toLocaleString("fr-FR")} FCFA</Text>
              </View>
            ) : null}

            <Text style={styles.schedSection}>💰 Retrait minimum (FCFA)</Text>
            <Text style={styles.schedHelp}>Montant minimum autorisé pour faire une demande de retrait.</Text>
            <TextInput
              style={styles.input}
              keyboardType="numeric"
              value={payoutMin}
              onChangeText={setPayoutMin}
              placeholder="500"
              placeholderTextColor={theme.colors.textSecondary}
              testID="payout-min"
            />

            <Text style={styles.schedSection}>💸 Frais de retrait (%)</Text>
            <Text style={styles.schedHelp}>Pourcentage prélevé sur le montant demandé. Le client reçoit (montant − frais).</Text>
            <TextInput
              style={styles.input}
              keyboardType="numeric"
              value={payoutFee}
              onChangeText={setPayoutFee}
              placeholder="10"
              placeholderTextColor={theme.colors.textSecondary}
              testID="payout-fee"
            />

            <View style={styles.schedInfo}>
              <Ionicons name="information-circle" size={14} color={theme.colors.primary} />
              <Text style={styles.schedInfoTxt}>
                Exemple : minimum 500 FCFA, frais 10% → un utilisateur qui demande 1 000 FCFA recevra 900 FCFA après prélèvement de 100 FCFA de frais. Les paramètres s'appliquent à TOUS les portefeuilles missions (YouTube, TikTok, Instagram, Facebook, Questionnaire).
              </Text>
            </View>

            <TouchableOpacity
              style={[styles.btn, { backgroundColor: theme.colors.success, marginTop: 14 }]}
              onPress={savePayout}
              disabled={savingPayout}
              testID="payout-save"
            >
              <Text style={styles.btnTxt}>{savingPayout ? "Enregistrement…" : "💾 Enregistrer la configuration"}</Text>
            </TouchableOpacity>
          </View>
        )}

        {tab === "withdrawals" && (
          <>
            <View style={styles.filterRow}>
              {(["pending", "validated", "rejected", ""] as const).map((f) => (
                <TouchableOpacity
                  key={f || "all"}
                  style={[styles.fchip, wdFilter === f && styles.fchipOn]}
                  onPress={() => setWdFilter(f)}
                  testID={`mwd-filter-${f || "all"}`}
                >
                  <Text style={[styles.fchipTxt, wdFilter === f && { color: "#fff" }]}>
                    {f === "" ? "Toutes" : f === "pending" ? "En attente" : f === "validated" ? "Validées" : "Rejetées"}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {withdrawals.length === 0 ? (
              <Text style={styles.empty}>Aucune demande de retrait.</Text>
            ) : withdrawals.map((w: any) => (
              <View key={w.id} style={styles.wdRow} testID={`mwd-row-${w.id}`}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.title}>{w.username || w.user_id}</Text>
                  <Text style={styles.meta}>
                    {TYPE_LABEL[w.wallet] || w.wallet} • {new Date(w.created_at).toLocaleString("fr-FR")}
                  </Text>
                </View>
                <View style={{ alignItems: "flex-end" }}>
                  <Text style={styles.amt}>{Math.round(w.amount)} FCFA</Text>
                  <View style={[styles.badge, w.status === "pending" ? styles.bgPending : w.status === "validated" ? styles.bgValid : styles.bgRejected]}>
                    <Text style={styles.badgeTxt}>{w.status === "pending" ? "En attente" : w.status === "validated" ? "Validé" : "Rejeté"}</Text>
                  </View>
                </View>
                {w.status === "pending" && (
                  <View style={{ flexDirection: "column", gap: 6, marginLeft: 6 }}>
                    <TouchableOpacity style={[styles.actBtn, { backgroundColor: theme.colors.success, opacity: busyWithdrawalId === w.id ? 0.65 : 1 }]} onPress={() => decide(w, "validate")} disabled={busyWithdrawalId === w.id} testID={`mwd-validate-${w.id}`}>
                      <Ionicons name="checkmark" size={14} color="#fff" />
                      {busyWithdrawalId === w.id ? <Text style={styles.btnTxt}>Traitement…</Text> : null}
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.actBtn, { backgroundColor: theme.colors.danger, opacity: busyWithdrawalId === w.id ? 0.65 : 1 }]} onPress={() => decide(w, "reject")} disabled={busyWithdrawalId === w.id} testID={`mwd-reject-${w.id}`}>
                      <Ionicons name="close" size={14} color="#fff" />
                      {busyWithdrawalId === w.id ? <Text style={styles.btnTxt}>Traitement…</Text> : null}
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            ))}
          </>
        )}

        {tab === "stats" && stats && (
          <>
            <View style={styles.statsRow}>
              <View style={styles.stat}><Text style={styles.statN}>{stats.total_missions}</Text><Text style={styles.statL}>Missions</Text></View>
              <View style={styles.stat}><Text style={styles.statN}>{stats.active_missions}</Text><Text style={styles.statL}>Actives</Text></View>
              <View style={styles.stat}><Text style={styles.statN}>{stats.completions}</Text><Text style={styles.statL}>Validées</Text></View>
            </View>
            <View style={styles.statsRow}>
              <View style={styles.stat}><Text style={styles.statN}>{stats.active_users}</Text><Text style={styles.statL}>Utilisateurs actifs</Text></View>
              <View style={[styles.stat, { flex: 2 }]}>
                <Text style={[styles.statN, { color: theme.colors.success }]}>{Math.round(stats.total_rewards)} FCFA</Text>
                <Text style={styles.statL}>Total versé</Text>
              </View>
            </View>

            <Text style={[styles.formTitle, { marginTop: 14 }]}>📊 Récompenses par type</Text>
            {TYPES.map((t) => {
              const row = (stats.by_type || {})[t] || { rewards: 0, count: 0 };
              return (
                <View key={t} style={styles.row}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.title}>{TYPE_LABEL[t]}</Text>
                    <Text style={styles.meta}>{row.count} validation(s)</Text>
                  </View>
                  <Text style={[styles.amt, { color: theme.colors.success }]}>{Math.round(row.rewards)} FCFA</Text>
                </View>
              );
            })}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 14, paddingVertical: 12 },
  hTitle: { color: "#fff", fontWeight: "800", fontSize: 16 },
  loadError: { color: theme.colors.danger, backgroundColor: theme.colors.dangerBg, borderRadius: 10, padding: 10, marginBottom: 10, fontSize: 12, fontWeight: "700" },
  tabRow: { flexDirection: "row", gap: 6, padding: 10, paddingBottom: 0 },
  tab: { flex: 1, paddingVertical: 9, borderRadius: 22, backgroundColor: theme.colors.surfaceSecondary, alignItems: "center", borderWidth: 1, borderColor: theme.colors.border },
  tabOn: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  tabTxt: { color: theme.colors.textPrimary, fontWeight: "700", fontSize: 12 },
  statsRow: { flexDirection: "row", gap: 8, marginBottom: 8 },
  stat: { flex: 1, padding: 10, borderRadius: 14, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border, alignItems: "center" },
  statN: { color: theme.colors.textPrimary, fontWeight: "800", fontSize: 16 },
  statL: { color: theme.colors.textSecondary, fontSize: 10, marginTop: 2 },
  searchBox: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 12, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border, marginBottom: 12 },
  searchI: { flex: 1, color: theme.colors.textPrimary, fontSize: 13 },
  empty: { color: theme.colors.textSecondary, textAlign: "center", marginTop: 30 },
  row: { flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderRadius: 14, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border, marginBottom: 8 },
  title: { color: theme.colors.textPrimary, fontWeight: "700", fontSize: 13 },
  meta: { color: theme.colors.textSecondary, fontSize: 11, marginTop: 2 },
  amt: { color: theme.colors.textPrimary, fontWeight: "800", fontSize: 13 },
  editBtn: { padding: 8, borderRadius: 10, backgroundColor: theme.colors.primary },
  delBtn: { padding: 8, borderRadius: 10, backgroundColor: theme.colors.danger },
  formCard: { marginTop: 16, padding: 14, borderRadius: 16, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border },
  formTitle: { color: theme.colors.textPrimary, fontWeight: "800", fontSize: 14, marginBottom: 8 },
  lbl: { color: theme.colors.textPrimary, fontSize: 12, fontWeight: "600", marginTop: 8, marginBottom: 3 },
  help: { color: theme.colors.textSecondary, fontSize: 11, marginBottom: 6, fontStyle: "italic" },
  input: { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, color: theme.colors.textPrimary, backgroundColor: theme.colors.background },
  typeRow: { flexDirection: "row", flexWrap: "wrap", gap: 5 },
  tchip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 16, backgroundColor: theme.colors.surfaceSecondary, borderWidth: 1, borderColor: theme.colors.border },
  tchipOn: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  tchipTxt: { color: theme.colors.textPrimary, fontSize: 11, fontWeight: "700" },
  toggleRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 22, alignSelf: "flex-start", marginTop: 12 },
  togOn: { backgroundColor: theme.colors.success },
  togOff: { backgroundColor: theme.colors.danger },
  togTxt: { color: "#fff", fontWeight: "700", fontSize: 12 },
  btn: { flex: 1, paddingVertical: 11, borderRadius: 22, alignItems: "center" },
  btnTxt: { color: "#fff", fontWeight: "800", fontSize: 13 },
  filterRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 10 },
  fchip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, backgroundColor: theme.colors.surfaceSecondary, borderWidth: 1, borderColor: theme.colors.border },
  fchipOn: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  fchipTxt: { color: theme.colors.textPrimary, fontSize: 11, fontWeight: "700" },
  wdRow: { flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderRadius: 14, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border, marginBottom: 8 },
  badge: { marginTop: 4, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 12 },
  badgeTxt: { color: "#fff", fontSize: 10, fontWeight: "700" },
  bgPending: { backgroundColor: theme.colors.warning },
  bgValid: { backgroundColor: theme.colors.success },
  bgRejected: { backgroundColor: theme.colors.danger },
  actBtn: { padding: 8, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  schedBanner: { flexDirection: "row", alignItems: "center", padding: 12, borderRadius: 14, backgroundColor: theme.colors.primary, marginBottom: 14 },
  schedSection: { color: theme.colors.textPrimary, fontSize: 13, fontWeight: "800", marginTop: 14, marginBottom: 4 },
  schedHelp: { color: theme.colors.textSecondary, fontSize: 11, marginBottom: 8 },
  daysGrid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  dayChip: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 16, backgroundColor: theme.colors.surfaceSecondary, borderWidth: 1, borderColor: theme.colors.border },
  dayChipOn: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  dayChipTxt: { color: theme.colors.textPrimary, fontSize: 11, fontWeight: "700" },
  schedInfo: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginTop: 14, padding: 10, borderRadius: 10, backgroundColor: "#EFF6FF" },
  schedInfoTxt: { color: theme.colors.primary, fontSize: 11, flex: 1, lineHeight: 16 },
  dayMapRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  dayMapLbl: { width: 90, color: theme.colors.textPrimary, fontSize: 12, fontWeight: "700" },
  typeChips: { flex: 1, flexDirection: "row", flexWrap: "wrap", gap: 4 },
  typeChip: { paddingHorizontal: 8, paddingVertical: 5, borderRadius: 16, backgroundColor: theme.colors.surfaceSecondary, borderWidth: 1, borderColor: theme.colors.border },
  typeChipOn: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  typeChipTxt: { color: theme.colors.textPrimary, fontSize: 10, fontWeight: "700" },
});
