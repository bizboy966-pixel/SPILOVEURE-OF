import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator, Modal, Platform, Text, TextInput, TouchableOpacity, View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { setAdminOperationTotpPrompt } from "@/src/api";
import { theme } from "@/src/theme";

export function AdminOperationTotpPrompt({ children }: { children: React.ReactNode }) {
  const [visible, setVisible] = useState(false);
  const [message, setMessage] = useState("");
  const [code, setCode] = useState("");
  const [resolveCode, setResolveCode] = useState<((value: string | null) => void) | null>(null);
  const [busy, setBusy] = useState(false);

  const prompt = useCallback((description: string) => new Promise<string | null>((resolve) => {
    setMessage(description);
    setCode("");
    setBusy(false);
    setResolveCode(() => resolve);
    setVisible(true);
  }), []);

  useEffect(() => {
    setAdminOperationTotpPrompt(prompt);
    return () => setAdminOperationTotpPrompt(null);
  }, [prompt]);

  const finish = (value: string | null) => {
    if (!resolveCode || busy) return;
    setBusy(true);
    setVisible(false);
    setResolveCode(null);
    resolveCode(value);
    setBusy(false);
  };

  return (
    <>
      {children}
      <Modal
        visible={visible}
        transparent
        animationType="fade"
        onRequestClose={() => finish(null)}
      >
        <SafeAreaView
          style={{
            flex: 1, justifyContent: "center", padding: 20,
            backgroundColor: "rgba(15, 23, 42, 0.62)",
          }}
          testID="admin-operation-totp-overlay"
        >
          <View style={{
            width: "100%", maxWidth: 420, alignSelf: "center", padding: 22,
            borderRadius: 18, backgroundColor: theme.colors.surface,
          }}>
            <Text style={{ fontSize: 19, fontWeight: "900", color: theme.colors.textPrimary }}>
              Confirmer cette action
            </Text>
            <Text style={{ marginTop: 8, lineHeight: 20, color: theme.colors.textSecondary }}>
              {message || "Saisissez un code TOTP à six chiffres."}
            </Text>
            <TextInput
              value={code}
              onChangeText={(value) => setCode(value.replace(/\D/g, "").slice(0, 6))}
              placeholder="Code à six chiffres"
              keyboardType={Platform.OS === "web" ? "numeric" : "number-pad"}
              autoComplete="one-time-code"
              textContentType="oneTimeCode"
              autoFocus
              style={{
                marginTop: 18, borderWidth: 1, borderColor: theme.colors.border,
                borderRadius: 10, paddingHorizontal: 13, paddingVertical: 12,
                color: theme.colors.textPrimary, fontSize: 20, letterSpacing: 6,
                textAlign: "center",
              }}
              accessibilityLabel="Code TOTP pour l’opération"
              testID="admin-operation-totp-code"
            />
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 10, marginTop: 18 }}>
              <TouchableOpacity
                onPress={() => finish(null)}
                disabled={busy}
                style={{ paddingHorizontal: 14, paddingVertical: 11, borderRadius: 9 }}
                accessibilityRole="button"
                testID="admin-operation-totp-cancel"
              >
                <Text style={{ color: theme.colors.textSecondary, fontWeight: "700" }}>Annuler</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => finish(code)}
                disabled={busy || code.length !== 6}
                style={{
                  minWidth: 120, alignItems: "center", paddingHorizontal: 16,
                  paddingVertical: 11, borderRadius: 9,
                  backgroundColor: code.length === 6 ? theme.colors.primary : theme.colors.border,
                }}
                accessibilityRole="button"
                testID="admin-operation-totp-submit"
              >
                {busy ? <ActivityIndicator color="#fff" /> : (
                  <Text style={{ color: "#fff", fontWeight: "800" }}>Confirmer</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </SafeAreaView>
      </Modal>
    </>
  );
}
