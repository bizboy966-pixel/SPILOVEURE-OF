import React, { useCallback, useEffect, useState } from "react";
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";

import { api } from "@/src/api";
import { theme } from "@/src/theme";

type Level = "level1" | "level2" | "level3";
const LEVELS: Level[] = ["level1", "level2", "level3"];

export function ReferralCommissionsCard() {
  const [values, setValues] = useState<Record<Level, string> | null>(null);
  const [pool, setPool] = useState(2000);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.get<Record<Level, number> & { pool: number }>("/admin/settings/commissions");
      setValues({ level1: String(r.level1), level2: String(r.level2), level3: String(r.level3) });
      setPool(r.pool);
      setMessage(null);
    } catch (e: any) {
      setMessage({ ok: false, text: e?.detail || "Impossible de charger les commissions." });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const total = values ? LEVELS.reduce((sum, key) => sum + (Number(values[key]) || 0), 0) : 0;
  const valid = !!values && LEVELS.every((key) => /^\d+$/.test(values[key])) && total <= pool;

  const save = async () => {
    if (!values || !valid) return;
    setSaving(true);
    setMessage(null);
    try {
      await api.put("/admin/settings/commissions", {
        level1: Number(values.level1), level2: Number(values.level2), level3: Number(values.level3),
      });
      setMessage({ ok: true, text: "Enregistré. Appliqué dès la prochaine vente." });
    } catch (e: any) {
      setMessage({ ok: false, text: e?.detail || "Enregistrement impossible." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={styles.card} testID="admin-commissions">
      <Text style={styles.title}>Commissions de parrainage</Text>
      <View style={styles.row}>
        {LEVELS.map((key, index) => (
          <View key={key} style={styles.field}>
            <Text style={styles.label}>Niveau {index + 1} (FCFA)</Text>
            <TextInput
              style={styles.input}
              keyboardType="number-pad"
              editable={!!values && !saving}
              value={values?.[key] ?? ""}
              onChangeText={(text) => setValues((current) => current && { ...current, [key]: text.replace(/\D/g, "") })}
              testID={`commission-${key}`}
            />
          </View>
        ))}
      </View>
      <Text style={[styles.total, total > pool && { color: theme.colors.danger }]}>
        Total : {values ? total : "…"} / {pool} FCFA
      </Text>
      {message ? (
        <Text style={{ color: message.ok ? theme.colors.success : theme.colors.danger, fontSize: 12 }}>{message.text}</Text>
      ) : null}
      <TouchableOpacity
        style={[styles.button, (!valid || saving) && { opacity: 0.5 }]}
        disabled={!valid || saving}
        onPress={save}
        testID="commission-save"
      >
        <Text style={styles.buttonText}>{saving ? "Enregistrement…" : "Enregistrer"}</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: theme.colors.surface, borderRadius: 16, borderWidth: 1, borderColor: theme.colors.border, padding: 14, marginBottom: 14, gap: 10 },
  title: { fontSize: 15, fontWeight: "800", color: theme.colors.textPrimary },
  row: { flexDirection: "row", gap: 8 },
  field: { flex: 1 },
  label: { fontSize: 11, color: theme.colors.textSecondary, marginBottom: 4 },
  input: { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 10, padding: 10, fontSize: 16, fontWeight: "700", color: theme.colors.textPrimary, width: "100%" },
  total: { fontSize: 12, fontWeight: "700", color: theme.colors.textSecondary },
  button: { backgroundColor: theme.colors.primary, borderRadius: 12, paddingVertical: 11, alignItems: "center" },
  buttonText: { color: "#fff", fontWeight: "800" },
});
