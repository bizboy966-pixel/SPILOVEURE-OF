import React, { useEffect, useState } from "react";
import { Alert, StyleSheet, Text, View, TouchableOpacity, Modal } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";

import { Card } from "@/src/components/Card";
import { Input } from "@/src/components/Input";
import { Button } from "@/src/components/Button";
import { KeyboardAwareScrollView } from "@/src/components/KeyboardAwareScrollView";
import { api } from "@/src/api";
import { useAuth } from "@/src/auth";
import { theme } from "@/src/theme";
import { LANG_LABELS, useI18n, type Lang } from "@/src/i18n";

export default function Settings() {
  const router = useRouter();
  const { user, refresh, signOut } = useAuth();
  const { lang, setLang, t } = useI18n();
  const [newPwd, setNewPwd] = useState("");
  const [newPwd2, setNewPwd2] = useState("");
  const [phone, setPhone] = useState(user?.phone || "");
  const [email, setEmail] = useState(user?.email || "");
  const [emailFlowId, setEmailFlowId] = useState("");
  const [emailStep, setEmailStep] = useState<"idle" | "old-code" | "new-code">("idle");
  const [oldEmailCode, setOldEmailCode] = useState("");
  const [newEmailCode, setNewEmailCode] = useState("");
  const [phoneFlowId, setPhoneFlowId] = useState("");
  const [phoneStep, setPhoneStep] = useState<"idle" | "code">("idle");
  const [phoneCode, setPhoneCode] = useState("");
  const [passwordEmail, setPasswordEmail] = useState(user?.email || "");
  const [passwordChallengeId, setPasswordChallengeId] = useState("");
  const [passwordStep, setPasswordStep] = useState<"request" | "code">("request");
  const [passwordCode, setPasswordCode] = useState("");
  const [loadingEmail, setLoadingEmail] = useState(false);
  const [loadingPhone, setLoadingPhone] = useState(false);
  const [loadingPwd, setLoadingPwd] = useState(false);
  const [showLangPicker, setShowLangPicker] = useState(false);
  const [savingLang, setSavingLang] = useState(false);

  const pickLanguage = async (next: Lang) => {
    if (next === lang) { setShowLangPicker(false); return; }
    setSavingLang(true);
    const previous = lang;
    try {
      await setLang(next);
      try {
        await api.put("/auth/language", { language: next });
        await refresh();
        setShowLangPicker(false);
        if (typeof window !== "undefined") window.alert(`✅ ${t("settings.language_saved")}`);
      } catch (e: any) {
        // Revert local language if the DB save failed.
        await setLang(previous);
        if (typeof window !== "undefined") window.alert(`❌ ${t("profile.language_save_failed")} ${e?.detail || ""}`);
      }
    } finally {
      setSavingLang(false);
    }
  };

  // Sync local form state with the loaded user (fixes "Enregistrer" doing nothing
  // when fields weren't pre-filled because user was still loading).
  useEffect(() => {
    if (user?.email) {
      setEmail(user.email);
      setPasswordEmail(user.email);
    }
    if (user?.phone) setPhone(user.phone);
  }, [user?.email, user?.phone]);

  const requestEmailChange = async () => {
    setLoadingEmail(true);
    try {
      const result = await api.post<{ flow_id: string }>("/identity/profile-security/email/request-old", { new_email: email });
      setEmailFlowId(result.flow_id);
      setEmailStep("old-code");
      setOldEmailCode("");
      setNewEmailCode("");
      Alert.alert("✅", t("settings.email_code_sent"));
    } catch (e: any) {
      Alert.alert(t("common.error"), e?.detail || t("profile.save_failed"));
    } finally {
      setLoadingEmail(false);
    }
  };

  const verifyOldEmail = async () => {
    setLoadingEmail(true);
    try {
      await api.post("/identity/profile-security/email/verify-old", { flow_id: emailFlowId, code: oldEmailCode });
      await api.post("/identity/profile-security/email/request-new", { flow_id: emailFlowId });
      setEmailStep("new-code");
      Alert.alert("✅", t("settings.new_email_code_sent"));
    } catch (e: any) {
      Alert.alert(t("common.error"), e?.detail || t("profile.save_failed"));
    } finally {
      setLoadingEmail(false);
    }
  };

  const verifyNewEmail = async () => {
    setLoadingEmail(true);
    try {
      await api.post("/identity/profile-security/email/verify-new", { flow_id: emailFlowId, code: newEmailCode });
      setEmailStep("idle");
      setEmailFlowId("");
      setOldEmailCode("");
      setNewEmailCode("");
      await refresh();
      Alert.alert("✅", t("settings.email_changed"));
    } catch (e: any) {
      Alert.alert(t("common.error"), e?.detail || t("profile.save_failed"));
    } finally {
      setLoadingEmail(false);
    }
  };

  const requestPhoneChange = async () => {
    setLoadingPhone(true);
    try {
      const result = await api.post<{ flow_id: string }>("/identity/profile-security/phone/request", { phone });
      setPhoneFlowId(result.flow_id);
      setPhoneStep("code");
      setPhoneCode("");
      Alert.alert("✅", t("settings.phone_code_sent"));
    } catch (e: any) {
      Alert.alert(t("common.error"), e?.detail || t("profile.save_failed"));
    } finally {
      setLoadingPhone(false);
    }
  };

  const verifyPhoneChange = async () => {
    setLoadingPhone(true);
    try {
      await api.post("/identity/profile-security/phone/verify", { flow_id: phoneFlowId, code: phoneCode });
      setPhoneStep("idle");
      setPhoneFlowId("");
      setPhoneCode("");
      await refresh();
      Alert.alert("✅", t("settings.phone_changed"));
    } catch (e: any) {
      Alert.alert(t("common.error"), e?.detail || t("profile.save_failed"));
    } finally {
      setLoadingPhone(false);
    }
  };

  const requestPasswordReset = async () => {
    setLoadingPwd(true);
    try {
      const result = await api.post<{ challenge_id: string }>("/identity/password-reset/request", { email: passwordEmail });
      setPasswordChallengeId(result.challenge_id);
      setPasswordStep("code");
      setPasswordCode("");
      Alert.alert("✅", t("settings.password_code_sent"));
    } catch (e: any) {
      Alert.alert(t("common.error"), e?.detail || t("profile.save_failed"));
    } finally {
      setLoadingPwd(false);
    }
  };

  const changePwd = async () => {
    if (newPwd !== newPwd2) return Alert.alert(t("common.error"), t("profile.password_mismatch"));
    setLoadingPwd(true);
    try {
      await api.post("/identity/password-reset/confirm", {
        challenge_id: passwordChallengeId,
        code: passwordCode,
        password: newPwd,
        password_confirm: newPwd2,
      });
      setNewPwd("");
      setNewPwd2("");
      setPasswordCode("");
      await signOut();
      router.replace("/(auth)/login");
      Alert.alert("✅", t("profile.password_changed"));
    } catch (e: any) {
      Alert.alert(t("common.error"), e?.detail || t("profile.save_failed"));
    } finally {
      setLoadingPwd(false);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <LinearGradient colors={theme.colors.primaryGradient} style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.back}>
          <Ionicons name="chevron-back" size={22} color="#fff" />
        </TouchableOpacity>
        <Text style={styles.title}>{t("settings.title")}</Text>
      </LinearGradient>
      <KeyboardAwareScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 60 }}
        bottomOffset={60}
        keyboardShouldPersistTaps="handled"
      >
        <Card>
          <Text style={styles.section}>{t("settings.personal_info")}</Text>
          <Text style={styles.hint}>{t("settings.email_change_desc")}</Text>
          <Input label={t("settings.new_email")} icon="mail-outline" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" testID="settings-email" editable={emailStep === "idle"} />
          {emailStep === "idle" ? (
            <Button title={t("settings.email_change")} onPress={requestEmailChange} loading={loadingEmail} testID="settings-request-email-change" />
          ) : emailStep === "old-code" ? (
            <>
              <Text style={styles.hint}>{t("settings.old_email_code_desc")}</Text>
              <Input label={t("settings.verification_code")} icon="key-outline" value={oldEmailCode} onChangeText={setOldEmailCode} keyboardType="number-pad" maxLength={6} testID="settings-old-email-code" />
              <Button title={t("settings.verify_old_email")} onPress={verifyOldEmail} loading={loadingEmail} testID="settings-verify-old-email" />
              <Button title={t("settings.start_over")} variant="outline" onPress={() => { setEmailStep("idle"); setEmailFlowId(""); setOldEmailCode(""); }} testID="settings-cancel-email-change" />
            </>
          ) : (
            <>
              <Text style={styles.hint}>{t("settings.new_email_code_desc")}</Text>
              <Input label={t("settings.verification_code")} icon="key-outline" value={newEmailCode} onChangeText={setNewEmailCode} keyboardType="number-pad" maxLength={6} testID="settings-new-email-code" />
              <Button title={t("settings.verify_new_email")} onPress={verifyNewEmail} loading={loadingEmail} testID="settings-verify-new-email" />
              <Button title={t("settings.start_over")} variant="outline" onPress={() => { setEmailStep("idle"); setEmailFlowId(""); setOldEmailCode(""); setNewEmailCode(""); }} testID="settings-cancel-email-change" />
            </>
          )}
        </Card>

        <Card style={{ marginTop: 12 }}>
          <Text style={styles.section}>{t("settings.phone_change")}</Text>
          <Text style={styles.hint}>{t("settings.phone_change_desc")}</Text>
          <Input label={t("auth.phone")} icon="call-outline" value={phone} onChangeText={setPhone} keyboardType="phone-pad" testID="settings-phone" editable={phoneStep === "idle"} />
          {phoneStep === "idle" ? (
            <Button title={t("settings.phone_change")} onPress={requestPhoneChange} loading={loadingPhone} testID="settings-request-phone-change" />
          ) : (
            <>
              <Input label={t("settings.verification_code")} icon="key-outline" value={phoneCode} onChangeText={setPhoneCode} keyboardType="number-pad" maxLength={6} testID="settings-phone-code" />
              <Button title={t("settings.verify_phone")} onPress={verifyPhoneChange} loading={loadingPhone} testID="settings-verify-phone" />
              <Button title={t("settings.start_over")} variant="outline" onPress={() => { setPhoneStep("idle"); setPhoneFlowId(""); setPhoneCode(""); }} testID="settings-cancel-phone-change" />
            </>
          )}
        </Card>

        {/* LANGUE / LANGUAGE */}
        <Card style={{ marginTop: 12 }}>
          <Text style={styles.section}>🌐 {t("settings.language")}</Text>
          <Text style={{ color: theme.colors.textSecondary, marginBottom: 8 }}>{t("settings.language_desc")}</Text>
          <TouchableOpacity
            style={styles.langRow}
            onPress={() => setShowLangPicker(true)}
            testID="settings-language-btn"
          >
            <Text style={styles.langRowFlag}>{LANG_LABELS[lang].flag}</Text>
            <Text style={styles.langRowName}>{LANG_LABELS[lang].native}</Text>
            <Ionicons name="chevron-forward" size={18} color={theme.colors.textSecondary} />
          </TouchableOpacity>
        </Card>

        <Card style={{ marginTop: 12 }}>
          <Text style={styles.section}>{t("settings.change_password")}</Text>
          <Text style={styles.hint}>{t("settings.password_change_desc")}</Text>
          {passwordStep === "request" ? (
            <>
              <Input label={t("settings.account_email")} icon="mail-outline" value={passwordEmail} onChangeText={setPasswordEmail} autoCapitalize="none" keyboardType="email-address" testID="settings-password-email" />
              <Button title={t("settings.send_code")} onPress={requestPasswordReset} loading={loadingPwd} testID="settings-request-password-code" />
            </>
          ) : (
            <>
              <Input label={t("settings.verification_code")} icon="key-outline" value={passwordCode} onChangeText={setPasswordCode} keyboardType="number-pad" maxLength={6} testID="settings-password-code" />
              <Input label={t("auth.new_password")} icon="lock-closed-outline" secureTextEntry value={newPwd} onChangeText={setNewPwd} testID="settings-new-pwd" />
              <Input label={t("auth.confirm_password")} icon="lock-closed-outline" secureTextEntry value={newPwd2} onChangeText={setNewPwd2} testID="settings-new-pwd-2" />
              <Button title={t("settings.change_password")} onPress={changePwd} loading={loadingPwd} testID="settings-change-pwd" />
              <Button title={t("settings.request_another_code")} variant="outline" onPress={() => { setPasswordStep("request"); setPasswordChallengeId(""); setPasswordCode(""); }} testID="settings-retry-password-reset" />
            </>
          )}
        </Card>

        <Card style={{ marginTop: 12 }}>
          <Text style={styles.section}>{t("settings.wallet")}</Text>
          <Text style={{ color: theme.colors.textSecondary, marginBottom: 8 }}>
            {t("settings.wallet_desc")}
          </Text>
          <Button title={t("settings.manage_wallet")} variant="outline" onPress={() => router.push("/(app)/wallet")} testID="settings-wallet" />
        </Card>

        <TouchableOpacity style={styles.dangerBtn} onPress={async () => { await signOut(); router.replace("/(auth)/login"); }} testID="settings-signout">
          <Ionicons name="log-out-outline" size={20} color={theme.colors.danger} />
          <Text style={styles.dangerBtnT}>{t("settings.signout")}</Text>
        </TouchableOpacity>
      </KeyboardAwareScrollView>

      {/* LANGUAGE PICKER MODAL */}
      <Modal visible={showLangPicker} transparent animationType="fade" onRequestClose={() => setShowLangPicker(false)}>
        <View style={styles.langModalBg} testID="language-picker-modal">
          <View style={styles.langModalCard}>
            <Text style={styles.langModalTitle}>🌐 {t("settings.language")}</Text>
            <Text style={styles.langModalSub}>{t("settings.language_desc")}</Text>
            {(["fr", "en"] as Lang[]).map((l) => {
              const on = l === lang;
              return (
                <TouchableOpacity
                  key={l}
                  style={[styles.langOpt, on && styles.langOptOn]}
                  onPress={() => pickLanguage(l)}
                  disabled={savingLang}
                  testID={`language-option-${l}`}
                >
                  <Text style={styles.langOptFlag}>{LANG_LABELS[l].flag}</Text>
                  <Text style={[styles.langOptName, on && { color: "#fff" }]}>{LANG_LABELS[l].native}</Text>
                  {on ? <Ionicons name="checkmark-circle" size={20} color="#fff" /> : null}
                </TouchableOpacity>
              );
            })}
            <TouchableOpacity style={styles.langCancel} onPress={() => setShowLangPicker(false)} testID="language-picker-close">
              <Text style={styles.langCancelT}>{t("common.cancel")}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background },
  header: { padding: 16, paddingTop: 24, paddingBottom: 20 },
  back: { width: 36, height: 36, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.2)", alignItems: "center", justifyContent: "center", marginBottom: 8 },
  title: { color: "#fff", fontSize: 24, fontWeight: "800" },
  section: { fontWeight: "800", color: theme.colors.textPrimary, marginBottom: 12 },
  hint: { color: theme.colors.textSecondary, marginBottom: 10, lineHeight: 19 },
  dangerBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, marginTop: 24, padding: 14, borderRadius: 14, borderWidth: 1, borderColor: theme.colors.danger },
  dangerBtnT: { color: theme.colors.danger, fontWeight: "800" },
  langRow: { flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderRadius: 12, backgroundColor: theme.colors.surfaceSecondary, borderWidth: 1, borderColor: theme.colors.border },
  langRowFlag: { fontSize: 22 },
  langRowName: { flex: 1, fontWeight: "700", color: theme.colors.textPrimary, fontSize: 14 },
  langModalBg: { flex: 1, backgroundColor: "rgba(0,0,0,0.65)", justifyContent: "center", alignItems: "center", padding: 16 },
  langModalCard: { backgroundColor: theme.colors.surface, borderRadius: 16, padding: 18, width: "100%", maxWidth: 420 },
  langModalTitle: { fontSize: 18, fontWeight: "900", color: theme.colors.textPrimary, marginBottom: 4 },
  langModalSub: { fontSize: 12, color: theme.colors.textSecondary, marginBottom: 14 },
  langOpt: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 12, backgroundColor: theme.colors.surfaceSecondary, borderWidth: 1, borderColor: theme.colors.border, marginBottom: 8 },
  langOptOn: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  langOptFlag: { fontSize: 22 },
  langOptName: { flex: 1, fontWeight: "700", color: theme.colors.textPrimary, fontSize: 14 },
  langCancel: { marginTop: 6, padding: 12, borderRadius: 12, alignItems: "center", backgroundColor: theme.colors.surfaceSecondary },
  langCancelT: { color: theme.colors.textPrimary, fontWeight: "700" },
});
