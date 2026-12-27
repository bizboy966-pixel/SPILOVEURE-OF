import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, SafeAreaView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useRootNavigationState, useRouter } from "expo-router";
import { AdminTwoFactorGate } from "@/src/components/admin/AdminTwoFactorGate";
import { useAuth } from "@/src/auth";
import { api, getAdminStepUpToken, setAdminStepUpToken } from "@/src/api";
import { isAdminConsoleHost } from "@/src/adminConsoleHost";
import { theme } from "@/src/theme";

export default function AdminEntry() {
  const router = useRouter();
  const { user, loading, adoptSession } = useAuth();
  const handoffTried = useRef(false);
  const [gateVisible, setGateVisible] = useState(false);
  const [denied, setDenied] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const navigationReady = !!useRootNavigationState()?.key;

  useEffect(() => {
    if (!navigationReady) return;
    const hostname = Platform.OS === "web" && typeof window !== "undefined"
      ? window.location.hostname
      : "";
    if (!isAdminConsoleHost(hostname)) {
      router.replace("/" as any);
      return;
    }
    if (loading) return;
    if (!user) {
      if (handoffTried.current) return;
      handoffTried.current = true;
      // A sign-in just started on the main site is completed here, once.
      api.post<{ access_token: string; user: any }>("/auth/admin-handoff", {}, { auth: false })
        .then((r) => adoptSession(r.access_token, r.user))
        .catch(() => router.replace("/(auth)/login" as any));
      return;
    }
    if (user.role !== "admin") {
      setDenied(true);
      return;
    }
    setDenied(false);
    if (getAdminStepUpToken()) {
      router.replace("/(admin)" as any);
      return;
    }
    setGateVisible(true);
  }, [adoptSession, loading, navigationReady, router, user]);

  const returnToMainSite = () => {
    if (Platform.OS === "web" && typeof window !== "undefined") {
      window.location.assign("https://spiloveure.org");
    } else {
      router.replace("/" as any);
    }
  };

  if (loading || !user) {
    return (
      <SafeAreaView style={styles.center}>
        <ActivityIndicator color={theme.colors.primary} />
        <Text style={styles.message}>Ouverture sécurisée du panneau administrateur…</Text>
      </SafeAreaView>
    );
  }

  if (!denied && user.role === "admin" && gateVisible) {
    return (
      <SafeAreaView style={styles.center}>
        <ActivityIndicator color={theme.colors.primary} />
        <Text style={styles.message}>Ouverture sécurisée du panneau administrateur…</Text>
        <AdminTwoFactorGate
          visible
          username={user.username}
          onClose={() => {
            setGateVisible(false);
            setCancelled(true);
          }}
          onSuccess={(token, expiresIn) => {
            setAdminStepUpToken(token, expiresIn);
            router.replace("/(admin)" as any);
          }}
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.center}>
      <View style={styles.card}>
        <Text style={styles.title}>
          {denied ? "Accès réservé à l’administrateur" : "Vérification interrompue"}
        </Text>
        <Text style={styles.message}>
          {denied
            ? "Ce sous-domaine est réservé au panneau administrateur."
            : cancelled
              ? "La vérification est nécessaire pour continuer."
              : "La vérification administrateur n’a pas pu démarrer."}
        </Text>
        {cancelled ? (
          <TouchableOpacity style={styles.button} onPress={() => {
            setCancelled(false);
            setGateVisible(true);
          }}>
            <Text style={styles.buttonText}>Reprendre la vérification</Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity style={[styles.button, styles.secondaryButton]} onPress={returnToMainSite}>
          <Text style={styles.secondaryText}>Retourner au site principal</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
    backgroundColor: theme.colors.background,
  },
  card: {
    width: "100%",
    maxWidth: 440,
    padding: 24,
    borderRadius: 20,
    backgroundColor: theme.colors.surface,
    alignItems: "center",
    gap: 14,
  },
  title: { color: theme.colors.textPrimary, fontSize: 20, fontWeight: "800", textAlign: "center" },
  message: { color: theme.colors.textSecondary, fontSize: 14, textAlign: "center" },
  button: {
    width: "100%",
    minHeight: 48,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    backgroundColor: theme.colors.primary,
  },
  buttonText: { color: theme.colors.textInverse, fontSize: 14, fontWeight: "800" },
  secondaryButton: { backgroundColor: theme.colors.surfaceSecondary },
  secondaryText: { color: theme.colors.textPrimary, fontSize: 14, fontWeight: "700" },
});
