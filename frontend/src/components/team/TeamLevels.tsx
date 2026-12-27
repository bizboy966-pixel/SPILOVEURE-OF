import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";

import { Card } from "@/src/components/Card";
import { api, peek } from "@/src/api";
import { useLiveRefresh } from "@/src/hooks/use-live-refresh";
import { theme } from "@/src/theme";
import { formatDate } from "@/src/utils/format";

type Member = {
  id: string; username?: string; full_name?: string; phone?: string; email?: string;
  country?: string; active: boolean; created_at?: string; level?: number;
};
type Level = { level: number; members: Member[]; total: number; active: number; inactive: number };
type Status = "all" | "active" | "inactive";

const STATUS_LABELS: Record<Status, string> = { all: "Tous", active: "Actifs", inactive: "Inactifs" };

/** `details` also lists each member's (masked) contact details. */
export function TeamLevels({ details = false }: { details?: boolean }) {
  const router = useRouter();
  const [levels, setLevels] = useState<Level[] | null>(() => peek("/team/levels")?.levels ?? null);
  const [selected, setSelected] = useState(1);
  const [status, setStatus] = useState<Status>(details ? "active" : "all");
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const fetchLevels = useCallback(
    () => api.get<{ levels: Level[] }>("/team/levels").then((r) => { setLevels(r.levels); setFailed(false); }),
    [],
  );
  const load = useCallback(
    () => fetchLevels().catch(() => setFailed(true)).finally(() => setRefreshing(false)),
    [fetchLevels],
  );
  useEffect(() => { void load(); }, [load]);
  useLiveRefresh(fetchLevels, 15000);

  // The server searches: full e-mails and numbers never reach the screen.
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ query: string; members: Member[] | null } | null>(null);
  const searching = details && !!query.trim();
  useEffect(() => {
    const text = query.trim();
    if (!text) return;
    let live = true;
    const timer = setTimeout(() => {
      api.get<{ members: Member[] }>(`/team/search?q=${encodeURIComponent(text)}`)
        .then((r) => { if (live) setResult({ query: text, members: r.members }); })
        .catch(() => { if (live) setResult({ query: text, members: null }); });
    }, 350);
    return () => { live = false; clearTimeout(timer); };
  }, [query]);
  const answer = result?.query === query.trim() ? result : null;

  const current = levels?.find((row) => row.level === selected);
  // A search looks at the three levels, active or not.
  const visible = searching ? answer?.members || [] : (current?.members || []).filter(
    (member) => status === "all" || member.active === (status === "active"),
  );

  return (
    <SafeAreaView style={styles.screen} testID={details ? "team-details-page" : "team-page"}>
      <LinearGradient colors={theme.colors.primaryGradient} style={styles.header}>
        <TouchableOpacity
          style={styles.back}
          onPress={() => (router.canGoBack() ? router.back() : router.push("/(app)/dashboard"))}
          testID="team-back"
        >
          <Ionicons name="arrow-back" size={22} color="#fff" />
        </TouchableOpacity>
        <Text style={styles.title}>{details ? "Détails d’équipe" : "Mon équipe"}</Text>
        <Text style={styles.subtitle}>Vente sur trois niveaux</Text>
      </LinearGradient>

      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} />}
      >
        {[1, 2, 3].map((number) => {
          const row = levels?.find((item) => item.level === number);
          const on = selected === number;
          return (
            <TouchableOpacity
              key={number}
              style={[styles.level, on && styles.levelOn]}
              onPress={() => setSelected(number)}
              testID={`team-level-${number}`}
            >
              <View style={styles.levelHead}>
                <Text style={styles.levelName}>Vente niveau {number}</Text>
                <Text style={styles.levelTotal}>{row?.total ?? "…"}</Text>
              </View>
              <Text style={styles.levelCounts}>
                <Text style={{ color: theme.colors.success }}>{row?.active ?? "…"} actifs</Text>
                {"   "}
                <Text style={{ color: theme.colors.danger }}>{row?.inactive ?? "…"} inactifs</Text>
              </Text>
            </TouchableOpacity>
          );
        })}

        {details ? (
          <View style={styles.search}>
            <Ionicons name="search" size={18} color={theme.colors.textSecondary} />
            <TextInput
              style={styles.searchInput}
              value={query}
              onChangeText={setQuery}
              placeholder="Nom d’utilisateur, e-mail ou téléphone"
              placeholderTextColor={theme.colors.textSecondary}
              autoCapitalize="none"
              autoCorrect={false}
              testID="team-search"
            />
            {query ? (
              <TouchableOpacity onPress={() => setQuery("")} accessibilityLabel="Effacer la recherche" testID="team-search-clear">
                <Ionicons name="close-circle" size={18} color={theme.colors.textSecondary} />
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}

        {searching ? (
          <>
            {!answer ? <ActivityIndicator color={theme.colors.primary} /> : null}
            {answer && !answer.members ? (
              <Text style={styles.empty}>Recherche impossible. Vérifiez votre connexion.</Text>
            ) : null}
            {answer?.members && !answer.members.length ? (
              <Text style={styles.empty}>
                Aucun membre trouvé. Pour un e-mail ou un téléphone, saisissez-le en entier.
              </Text>
            ) : null}
          </>
        ) : (
          <>
          <View style={styles.filters}>
            {(Object.keys(STATUS_LABELS) as Status[]).map((key) => (
              <TouchableOpacity
                key={key}
                style={[styles.filter, status === key && styles.filterOn]}
                onPress={() => setStatus(key)}
                testID={`team-filter-${key}`}
              >
                <Text style={[styles.filterText, status === key && { color: "#fff" }]}>{STATUS_LABELS[key]}</Text>
              </TouchableOpacity>
            ))}
          </View>

          {!current && !failed ? <ActivityIndicator size="large" color={theme.colors.primary} /> : null}
          {!current && failed ? (
            <Text style={styles.empty}>Impossible de charger votre équipe. Tirez pour réessayer.</Text>
          ) : null}
          {current && !visible.length ? <Text style={styles.empty}>Aucun membre dans cette liste.</Text> : null}
          </>
        )}

        {visible.map((member) => (
          <Card key={member.id} style={styles.member} testID={`team-member-${member.id}`}>
            <View style={styles.levelHead}>
              <Text style={styles.memberName}>
                @{member.username || "—"}{searching && member.level ? ` · Vente niveau ${member.level}` : ""}
              </Text>
              <Text style={{ color: member.active ? theme.colors.success : theme.colors.danger, fontWeight: "700" }}>
                {member.active ? "Actif" : "Inactif"}
              </Text>
            </View>
            {details ? (
              <View>
                {member.full_name ? <Line icon="person-outline" value={member.full_name} /> : null}
                {member.phone ? <Line icon="call-outline" value={member.phone} /> : null}
                {member.email ? <Line icon="mail-outline" value={member.email} /> : null}
                {member.country ? <Line icon="location-outline" value={member.country} /> : null}
                {member.created_at ? <Line icon="calendar-outline" value={`Inscrit le ${formatDate(member.created_at)}`} /> : null}
              </View>
            ) : null}
          </Card>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

function Line({ icon, value }: { icon: keyof typeof Ionicons.glyphMap; value: string }) {
  return (
    <View style={styles.line}>
      <Ionicons name={icon} size={15} color={theme.colors.textSecondary} />
      <Text style={styles.lineText}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.background },
  header: { padding: 16, paddingTop: 24 },
  back: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.2)", marginBottom: 8 },
  title: { color: "#fff", fontSize: 22, fontWeight: "800" },
  subtitle: { color: "#C7D9FF", fontSize: 13, marginTop: 2 },
  body: { padding: 14, paddingBottom: 120, gap: 8 },
  level: { backgroundColor: theme.colors.surface, borderRadius: 14, borderWidth: 1, borderColor: theme.colors.border, padding: 14 },
  levelOn: { borderColor: theme.colors.primary, borderWidth: 2 },
  levelHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  levelName: { fontSize: 15, fontWeight: "800", color: theme.colors.textPrimary },
  levelTotal: { fontSize: 20, fontWeight: "900", color: theme.colors.primary },
  levelCounts: { fontSize: 12, fontWeight: "700", marginTop: 4 },
  filters: { flexDirection: "row", gap: 8, marginVertical: 4 },
  filter: { flex: 1, alignItems: "center", paddingVertical: 9, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface },
  filterOn: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  filterText: { fontSize: 12, fontWeight: "700", color: theme.colors.textPrimary },
  search: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface },
  searchInput: { flex: 1, paddingVertical: 12, fontSize: 13, color: theme.colors.textPrimary },
  empty: { textAlign: "center", color: theme.colors.textSecondary, marginTop: 20 },
  member: { marginBottom: 0 },
  memberName: { fontSize: 14, fontWeight: "800", color: theme.colors.textPrimary },
  line: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 6 },
  lineText: { fontSize: 12, color: theme.colors.textPrimary },
});
