import React, { useEffect, useRef, useState } from "react";
import {
  Modal,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { useAuth } from "@/src/auth";
import { useI18n } from "@/src/i18n";
import { theme } from "@/src/theme";
import {
  getInstallState,
  getInstalledVersion,
  getPlatform,
  installApp,
  onInstallChange,
  setInstalledVersion,
  type InstallState,
} from "@/src/pwaInstall";
import { CLIENT_VERSION } from "@/src/version";

// Keep the same login success from reopening the modal if Expo Router remounts
// this layout while the authenticated session remains active.
let handledAuthSuccessId = 0;

export function PwaLoginInstallPrompt() {
  const { authSuccessId } = useAuth();
  const { t } = useI18n();
  const [installState, setInstallState] = useState<InstallState>(getInstallState());
  const [visible, setVisible] = useState(false);
  const [showInstructions, setShowInstructions] = useState(false);
  const [busy, setBusy] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const platform = installState.platform === "unknown"
    ? getPlatform()
    : installState.platform;
  const isIos = platform === "ios";

  useEffect(() => onInstallChange(setInstallState), []);

  useEffect(() => {
    if (Platform.OS !== "web" || process.env.EXPO_PUBLIC_CAPACITOR_NATIVE === "1") {
      return;
    }
    if (authSuccessId <= 0 || authSuccessId <= handledAuthSuccessId) return;

    handledAuthSuccessId = authSuccessId;
    if (installState.isStandalone || getInstalledVersion()) return;

    timerRef.current = setTimeout(() => setVisible(true), 350);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [authSuccessId, installState.isStandalone]);

  useEffect(() => {
    if (installState.isStandalone) {
      setVisible(false);
      setShowInstructions(false);
    }
  }, [installState.isStandalone]);

  const close = () => {
    setVisible(false);
    setShowInstructions(false);
  };

  const startInstall = async () => {
    setBusy(true);
    try {
      const result = await installApp();
      if (result === "installed") {
        setInstalledVersion(CLIENT_VERSION);
        setVisible(false);
        return;
      }
      if (result === "ios-instructions" || result === "manual-instructions" || result === "dismissed") {
        setShowInstructions(true);
        return;
      }
      setShowInstructions(true);
    } finally {
      setBusy(false);
    }
  };

  if (Platform.OS !== "web" || process.env.EXPO_PUBLIC_CAPACITOR_NATIVE === "1") {
    return null;
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={close}
    >
      <View style={styles.backdrop} accessibilityViewIsModal>
        <View style={styles.card} testID="pwa-login-install-prompt">
          <TouchableOpacity
            onPress={close}
            style={styles.closeButton}
            accessibilityRole="button"
            accessibilityLabel={t("common.close")}
            testID="pwa-install-close"
          >
            <Ionicons name="close" size={20} color={theme.colors.textSecondary} />
          </TouchableOpacity>

          <View style={styles.logoCircle}>
            <Ionicons name="phone-portrait-outline" size={30} color="#fff" />
            <View style={styles.downloadBadge}>
              <Ionicons name="arrow-down" size={13} color="#0B2D6F" />
            </View>
          </View>
          <Text style={styles.title}>
            {showInstructions ? t("pwa.login.instructions_title") : t("pwa.login.title")}
          </Text>
          <Text style={styles.description}>
            {showInstructions
              ? (isIos ? t("pwa.login.ios.note") : t("pwa.login.android.note"))
              : t("pwa.login.description")}
          </Text>

          {showInstructions ? (
            <View style={styles.steps}>
              {(isIos
                ? [t("pwa.login.ios.step1"), t("pwa.login.ios.step2")]
                : [t("pwa.login.android.step1"), t("pwa.login.android.step2")]
              ).map((step, index) => (
                <View key={step} style={styles.step}>
                  <View style={styles.stepNumber}>
                    <Text style={styles.stepNumberText}>{index + 1}</Text>
                  </View>
                  <Text style={styles.stepText}>{step}</Text>
                </View>
              ))}
            </View>
          ) : (
            <View style={styles.platformNote}>
              <Ionicons
                name={isIos ? "information-circle-outline" : "shield-checkmark-outline"}
                size={18}
                color={theme.colors.primary}
              />
              <Text style={styles.platformNoteText}>
                {isIos ? t("pwa.login.ios.note") : t("pwa.login.android.note")}
              </Text>
            </View>
          )}

          <View style={styles.actions}>
            <TouchableOpacity
              onPress={close}
              style={styles.secondaryButton}
              accessibilityRole="button"
              testID="pwa-install-later"
            >
              <Text style={styles.secondaryLabel}>{t("pwa.login.later")}</Text>
            </TouchableOpacity>
            {showInstructions ? (
              <TouchableOpacity
                onPress={() => {
                  setInstalledVersion(CLIENT_VERSION);
                  close();
                }}
                style={styles.primaryButton}
                accessibilityRole="button"
                testID="pwa-install-done"
              >
                <Text style={styles.primaryLabel}>{t("pwa.login.completed")}</Text>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                onPress={() => void startInstall()}
                disabled={busy}
                style={[styles.primaryButton, busy && styles.disabledButton]}
                accessibilityRole="button"
                testID="pwa-install-start"
              >
                <Ionicons name="download-outline" size={18} color="#fff" />
                <Text style={styles.primaryLabel}>{t("pwa.login.install")}</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(5, 17, 43, 0.62)",
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  card: {
    width: "100%",
    maxWidth: 420,
    borderRadius: 24,
    backgroundColor: "#fff",
    paddingHorizontal: 24,
    paddingTop: 28,
    paddingBottom: 22,
    alignItems: "center",
    shadowColor: "#001A4D",
    shadowOffset: { width: 0, height: 16 },
    shadowOpacity: 0.2,
    shadowRadius: 30,
    elevation: 12,
  },
  closeButton: {
    position: "absolute",
    top: 14,
    right: 14,
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#F1F5F9",
    alignItems: "center",
    justifyContent: "center",
  },
  logoCircle: {
    width: 68,
    height: 68,
    borderRadius: 22,
    backgroundColor: "#0B2D6F",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 18,
  },
  downloadBadge: {
    position: "absolute",
    right: -5,
    bottom: -5,
    width: 25,
    height: 25,
    borderRadius: 13,
    borderWidth: 2,
    borderColor: "#fff",
    backgroundColor: "#E6B84A",
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    color: "#11223D",
    textAlign: "center",
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "800",
    marginBottom: 8,
  },
  description: {
    color: "#64748B",
    textAlign: "center",
    fontSize: 14,
    lineHeight: 21,
    marginBottom: 18,
  },
  platformNote: {
    width: "100%",
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    padding: 13,
    borderRadius: 14,
    backgroundColor: "#F1F6FF",
    marginBottom: 20,
  },
  platformNoteText: {
    flex: 1,
    color: "#40516A",
    fontSize: 12,
    lineHeight: 18,
  },
  steps: {
    width: "100%",
    gap: 13,
    paddingVertical: 2,
    marginBottom: 20,
  },
  step: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 11,
  },
  stepNumber: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: "#EAF1FF",
    alignItems: "center",
    justifyContent: "center",
  },
  stepNumberText: {
    color: "#0B2D6F",
    fontSize: 12,
    fontWeight: "800",
  },
  stepText: {
    flex: 1,
    color: "#334155",
    fontSize: 13,
    lineHeight: 19,
    paddingTop: 2,
  },
  actions: {
    width: "100%",
    flexDirection: "row",
    gap: 10,
  },
  primaryButton: {
    flex: 1,
    minHeight: 48,
    borderRadius: 14,
    backgroundColor: "#0B2D6F",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 12,
  },
  disabledButton: { opacity: 0.6 },
  primaryLabel: {
    color: "#fff",
    fontWeight: "800",
    fontSize: 14,
  },
  secondaryButton: {
    minHeight: 48,
    borderRadius: 14,
    backgroundColor: "#F1F5F9",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
  },
  secondaryLabel: {
    color: "#475569",
    fontWeight: "700",
    fontSize: 13,
  },
});
