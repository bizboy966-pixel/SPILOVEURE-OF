import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator, Linking, Modal, Platform, SafeAreaView, ScrollView, StyleSheet,
  Text, TextInput, TouchableOpacity, View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import { api } from "@/src/api";
import { useAuth } from "@/src/auth";
import { theme } from "@/src/theme";
import { useI18n } from "@/src/i18n";

type Operator = {
  code: string;
  label: string;
  gateway: string;
  amount?: number;
  amount_label?: string;
  currency?: string;
  requires_otp?: boolean;
  otp_ussd_template?: string;
  steps?: string[];
};
type Country = { code: string; name: string; operators: Operator[] };
type Catalog = { amount_fcfa: number; countries: Country[] };

const cryptoGateway = (gateway?: string) =>
  gateway === "izichange" || gateway === "biztranspay_crypto";

function showMessage(title: string, message: string) {
  if (Platform.OS === "web") window.alert(`${title}\n\n${message}`);
  else (require("react-native") as any).Alert.alert(title, message);
}

export default function PurchasePaymentScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const params = useLocalSearchParams<{
    kind?: string; target_id?: string; amount?: string; title?: string; return_to?: string;
    reference?: string;
  }>();
  const { refresh } = useAuth();
  const kind = String(params.kind || "");
  const targetId = String(params.target_id || "");
  const returnTo = String(params.return_to || "/(app)/dashboard");
  const title = String(params.title || (
    kind === "lottery_entry" ? "Ticket Jackpot" :
    kind === "special_task" ? t("purchase.payment_task") : t("purchase.payment_ad")
  ));

  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogError, setCatalogError] = useState("");
  const [countryCode, setCountryCode] = useState("");
  const [operatorCode, setOperatorCode] = useState("");
  const [picker, setPicker] = useState<"country" | "operator" | null>(null);
  const [countryQuery, setCountryQuery] = useState("");
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [otpRequested, setOtpRequested] = useState(false);
  const [otpUssd, setOtpUssd] = useState("");
  const [ussdAccepted, setUssdAccepted] = useState(false);
  const [providerMessage, setProviderMessage] = useState("");
  const [session, setSession] = useState<any>(
    params.reference ? { reference: String(params.reference), status: "pending" } : null,
  );
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"form" | "waiting" | "review" | "done" | "failed" | "refund">(
    params.reference ? "waiting" : "form",
  );

  useEffect(() => {
    if (!params.reference && (!["ads", "special_task", "lottery_entry"].includes(kind) || !targetId)) {
      setCatalogError("Informations de paiement manquantes.");
      return;
    }
    api.get<Catalog>("/payments/activation-catalog")
      .then((c) => {
        setCatalog(c);
        const first = c.countries?.[0];
        if (first) {
          setCountryCode(first.code);
          setOperatorCode(first.operators?.[0]?.code || "");
        }
      })
      .catch((e: any) => setCatalogError(e?.detail || "Impossible de charger les moyens de paiement."));
  }, [kind, targetId]);

  const country = useMemo(
    () => catalog?.countries.find((c) => c.code === countryCode) || null,
    [catalog, countryCode],
  );
  const operator = useMemo(
    () => country?.operators.find((o) => o.code === operatorCode) || null,
    [country, operatorCode],
  );
  const isCrypto = cryptoGateway(operator?.gateway);
  const isBurkinaOrangeMoney = country?.code === "BF" && /orange/i.test(operator?.label || "");
  const amountToPay = Number(params.amount) || 0;
  const ussdCode = otpUssd || (operator?.otp_ussd_template || "").replace(
    "{amount}", String(amountToPay),
  );
  const filteredCountries = useMemo(() => {
    const query = countryQuery.trim().toLocaleLowerCase();
    if (!query) return catalog?.countries || [];
    return (catalog?.countries || []).filter((item) =>
      `${item.name} ${item.code}`.toLocaleLowerCase().includes(query),
    );
  }, [catalog, countryQuery]);

  function openCountryPicker() {
    setCountryQuery("");
    setPicker("country");
  }

  function selectCountry(selected: Country) {
    setCountryCode(selected.code);
    setOperatorCode(selected.operators?.[0]?.code || "");
    setPhone("");
    setOtp("");
    setOtpRequested(false);
    setOtpUssd("");
    setUssdAccepted(false);
    setProviderMessage("");
    setPicker(null);
  }

  function selectOperator(selected: Operator) {
    setOperatorCode(selected.code);
    setOtp("");
    setOtpRequested(false);
    setOtpUssd("");
    setUssdAccepted(false);
    setProviderMessage("");
    setPicker(null);
  }

  async function startPayment() {
    if (!operator || !country) {
      showMessage(t("purchase.choice_required_title"), t("purchase.choice_required"));
      return;
    }
    if (!isCrypto && !phone.trim()) {
      showMessage(t("purchase.phone_required_title"), t("purchase.phone_required"));
      return;
    }
    if (!isCrypto && (operator.requires_otp || otpRequested) && !otp.trim()) {
      showMessage(t("purchase.sms_code"), "Saisissez le code OTP obtenu en suivant les instructions affichées.");
      return;
    }
    if (!isCrypto && ussdCode && !ussdAccepted) {
      showMessage("Confirmation Mobile Money", "Composez le code USSD et autorisez le paiement avant de continuer.");
      return;
    }
    setBusy(true);
    setProviderMessage("");
    try {
      const result = await api.post<any>("/payments/purchase", {
        kind, target_id: targetId,
        method: isCrypto ? "crypto" : "mobile_money",
        provider: isCrypto ? operator.gateway : undefined,
        country_code: country.code,
        operator: isCrypto ? undefined : operator.code,
        phone: isCrypto ? undefined : phone.trim(),
        otp: otp.trim() || undefined,
        ussd_authorized: ussdAccepted,
      });
      setSession(result);
      setStatus("waiting");
      if (result.message) setProviderMessage(result.message);
      const checkout = result.redirect_url || result.url;
      if (checkout) {
        if (Platform.OS === "web") {
          const opened = window.open(checkout, "_blank", "noopener,noreferrer");
          if (!opened) window.location.assign(checkout);
        } else {
          await Linking.openURL(checkout);
        }
      }
    } catch (e: any) {
      const detail = e?.detail;
      const message = typeof detail === "string" ? detail
        : detail?.message || e?.message || t("purchase.start_failed");
      if (detail?.code === "OTP_REQUIRED" || detail?.code === "OTP_SENT") {
        setOtpRequested(true);
        if (detail?.ussd) setOtpUssd(String(detail.ussd));
        setProviderMessage(message);
        setStatus("form");
        showMessage(t("purchase.sms_code"), message);
      } else if (detail?.code === "USSD_AUTHORIZATION_REQUIRED") {
        if (detail?.ussd) setOtpUssd(String(detail.ussd));
        setUssdAccepted(false);
        setProviderMessage(message);
        showMessage("Autorisation USSD", message);
      } else {
        showMessage(t("payment.failed"), message);
      }
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if ((status !== "waiting" && status !== "review") || !session?.reference) return;
    let stopped = false;
    const poll = async () => {
      try {
        const result = await api.get<any>(`/payments/${encodeURIComponent(session.reference)}/status`);
        if (stopped) return;
        if (result.kind === "activation" && result.activation_done === true) {
          setStatus("done");
          try { await refresh(); } catch {}
          setTimeout(() => router.replace("/(app)/dashboard" as any), 700);
          return;
        }
        if (result.status === "review" ||
            (result.kind === "activation" &&
             ["paid", "success", "validated", "completed"].includes(String(result.status).toLowerCase()) &&
             result.activation_done !== true)) {
          setProviderMessage(
            result.message ||
            "Paiement reçu, mais l’activation n’est pas encore confirmée. Ne payez pas une seconde fois.",
          );
          setStatus("review");
          return;
        }
        if (result.status === "refund_required" || result.manual_refund_required) {
          setStatus("refund");
          return;
        }
        if (result.status === "pending_admin_review" ||
            result.registered === true || result.already_registered === true ||
            (result.status === "paid" && result.activation_done === true)) {
          setStatus("done");
          try { await refresh(); } catch {}
          return;
        }
        if (["failed", "rejected", "expired", "underpaid"].includes(result.status)) {
          setProviderMessage(result.error || t("purchase.provider_refused"));
          setStatus("failed");
        }
      } catch {}
    };
    poll();
    const timer = setInterval(poll, 5000);
    return () => { stopped = true; clearInterval(timer); };
  }, [status, session?.reference, refresh, router]);

  function finish() {
    router.replace(returnTo as any);
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content}>
        <TouchableOpacity onPress={() => router.back()} style={styles.back}>
          <Ionicons name="chevron-back" size={20} color="#fff" />
          <Text style={styles.backText}>Retour</Text>
        </TouchableOpacity>
        <View style={styles.heading}>
          <View style={styles.icon}><Ionicons name="card" size={24} color="#fff" /></View>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.subtitle}>
            Sélectionnez votre pays et votre mode de paiement. Le paiement sera vérifié avant confirmation.
          </Text>
          {amountToPay ? <Text style={styles.amount}>{amountToPay.toLocaleString("fr-FR")} FCFA</Text> : null}
        </View>

        {status === "form" && (
          <View style={styles.card}>
            {catalogError ? <Text style={styles.error}>{catalogError}</Text> : null}
            {!catalog && !catalogError ? <ActivityIndicator color={theme.colors.primary} /> : null}
            {catalog && catalog.countries.length === 0 ? (
              <Text style={styles.error}>{t("purchase.no_methods")}</Text>
            ) : null}
            {catalog && catalog.countries.length > 0 && (
              <>
                <Text style={styles.label}>{t("purchase.country")}</Text>
                <TouchableOpacity
                  style={styles.selectField}
                  onPress={openCountryPicker}
                  testID="purchase-country-picker-open"
                  accessibilityRole="button"
                >
                  <View style={styles.selectFieldText}>
                    <Text style={styles.selectValue}>{country?.name || "Sélectionner un pays"}</Text>
                    <Text style={styles.selectSub}>Pays disposant d’un moyen de paiement actif</Text>
                  </View>
                  <Ionicons name="chevron-down" size={20} color={theme.colors.textSecondary} />
                </TouchableOpacity>
                <Text style={styles.label}>{t("purchase.provider")}</Text>
                <TouchableOpacity
                  style={styles.selectField}
                  onPress={() => setPicker("operator")}
                  disabled={!country?.operators?.length}
                  testID="purchase-operator-picker-open"
                  accessibilityRole="button"
                >
                  <View style={styles.selectFieldText}>
                    <Text style={styles.selectValue}>{operator?.label || "Sélectionner un opérateur"}</Text>
                    <Text style={styles.selectSub}>
                      {operator ? (isCrypto ? "Paiement en crypto" : "Paiement Mobile Money") : "Choisissez un mode disponible"}
                    </Text>
                  </View>
                  <Ionicons name="chevron-down" size={20} color={theme.colors.textSecondary} />
                </TouchableOpacity>
                {operator && !isCrypto && (
                  <>
                    {(operator.requires_otp || otpRequested || operator.steps?.length || ussdCode) ? (
                      <View style={styles.instructionsCard} testID="purchase-otp-instructions">
                        <View style={styles.instructionsHeading}>
                          <Ionicons name="shield-checkmark-outline" size={18} color={theme.colors.primary} />
                          <Text style={styles.instructionsTitle}>Instructions Mobile Money</Text>
                        </View>
                        {operator.requires_otp ? (
                          <Text style={styles.instructionsText}>
                            {isBurkinaOrangeMoney
                              ? "Orange Money au Burkina Faso : suivez ces étapes pour générer votre code OTP, puis saisissez-le ci-dessous."
                              : "Suivez les étapes du menu Mobile Money pour générer le code OTP, puis saisissez-le ci-dessous."}
                          </Text>
                        ) : null}
                        {Array.isArray(operator.steps) && operator.steps.map((item, index) => (
                          <View key={`${index}-${item}`} style={styles.instructionStep}>
                            <Text style={styles.instructionNumber}>{index + 1}</Text>
                            <Text style={styles.instructionsText}>{item}</Text>
                          </View>
                        ))}
                        {ussdCode ? (
                          <View style={styles.ussdCodeBox}>
                            <Text style={styles.ussdLabel}>Code USSD à composer</Text>
                            <Text selectable style={styles.ussdCode}>{ussdCode}</Text>
                          </View>
                        ) : null}
                        {ussdCode ? (
                          <TouchableOpacity style={styles.checkRow} onPress={() => setUssdAccepted((v) => !v)}>
                            <Ionicons name={ussdAccepted ? "checkbox" : "square-outline"} size={22} color={theme.colors.primary} />
                            <Text style={styles.hint}>{t("purchase.ussd_authorized", { code: ussdCode })}</Text>
                          </TouchableOpacity>
                        ) : null}
                      </View>
                    ) : null}
                    <Text style={styles.label}>{t("purchase.mobile_number")}</Text>
                    <TextInput style={styles.input} value={phone} onChangeText={setPhone}
                      keyboardType="phone-pad" placeholder={t("purchase.phone_number")} testID="purchase-phone" />
                    {(operator.requires_otp || otpRequested) && (
                      <>
                        <Text style={styles.label}>{t("purchase.sms_code")}</Text>
                        <TextInput style={styles.input} value={otp} onChangeText={setOtp}
                          keyboardType="number-pad" placeholder="Code OTP" testID="purchase-otp" />
                      </>
                    )}
                  </>
                )}
                {operator && isCrypto && (
                  <Text style={styles.hint}>{t("purchase.usdt_note")}</Text>
                )}
                {providerMessage ? <Text style={styles.hint}>{providerMessage}</Text> : null}
                <TouchableOpacity
                  style={[styles.primary, (busy || !operator || (!isCrypto && !phone.trim()) || (!isCrypto && !!(operator?.requires_otp || otpRequested) && !otp.trim()) || (!isCrypto && !!ussdCode && !ussdAccepted)) && { opacity: 0.55 }]}
                  disabled={busy || !operator || (!isCrypto && !phone.trim()) || (!isCrypto && !!(operator?.requires_otp || otpRequested) && !otp.trim()) || (!isCrypto && !!ussdCode && !ussdAccepted)}
                  onPress={startPayment}
                  testID="purchase-start-payment"
                >
                  {busy ? <ActivityIndicator color="#fff" /> :
                    <><Text style={styles.primaryText}>Continuer le paiement</Text><Ionicons name="arrow-forward" size={18} color="#fff" /></>}
                </TouchableOpacity>
              </>
            )}
          </View>
        )}

        {status === "waiting" && (
          <View style={styles.card}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={styles.waitTitle}>{t("purchase.waiting")}</Text>
            <Text style={styles.hint}>{providerMessage || t("purchase.validate_payment")}</Text>
            {session?.deposit_address ? (
              <>
                <Text style={styles.label}>{t("purchase.address")}</Text>
                <Text selectable style={styles.address}>{session.deposit_address}</Text>
                <Text style={styles.hint}>
                  {t("purchase.amount_network", { amount: session.amount_to_send || session.amount, asset: session.asset_code || "USDT", network: session.network || "BEP20" })}
                </Text>
              </>
            ) : null}
            <Text style={styles.hint}>{t("purchase.reference", { reference: session?.reference || "" })}</Text>
            <TouchableOpacity style={styles.secondary} onPress={finish}>
              <Text style={styles.secondaryText}>{t("purchase.later")}</Text>
            </TouchableOpacity>
          </View>
        )}

        {status === "review" && (
          <View style={styles.card}>
            <Ionicons name="alert-circle" size={52} color="#D97706" />
            <Text style={styles.waitTitle}>Paiement reçu — activation à finaliser</Text>
            <Text accessibilityRole="alert" style={styles.error}>
              {providerMessage || "Le paiement est reçu, mais le compte n’est pas encore activé."}
            </Text>
            <Text style={styles.hint}>
              Ne relancez pas le paiement. La vérification continue automatiquement.
            </Text>
            <Text style={styles.hint}>{t("purchase.reference", { reference: session?.reference || "" })}</Text>
          </View>
        )}

        {status === "done" && (
          <View style={styles.card}>
            <Ionicons name="checkmark-circle" size={56} color="#16A34A" />
            <Text style={styles.waitTitle}>{t("purchase.confirmed")}</Text>
            <Text style={styles.hint}>
              {kind === "lottery_entry"
                ? t("purchase.jackpot_confirmed")
                : t("purchase.submitted_review")}
            </Text>
            <TouchableOpacity style={styles.primary} onPress={finish}>
              <Text style={styles.primaryText}>{t("purchase.close")}</Text>
            </TouchableOpacity>
          </View>
        )}

        {status === "refund" && (
          <View style={styles.card}>
            <Ionicons name="alert-circle" size={52} color="#D97706" />
            <Text style={styles.waitTitle}>{t("purchase.review_required")}</Text>
            <Text style={styles.hint}>{t("purchase.manual_refund")}</Text>
            <TouchableOpacity style={styles.primary} onPress={finish}>
              <Text style={styles.primaryText}>{t("purchase.close")}</Text>
            </TouchableOpacity>
          </View>
        )}

        {status === "failed" && (
          <View style={styles.card}>
            <Ionicons name="close-circle" size={52} color="#DC2626" />
            <Text style={styles.waitTitle}>{t("purchase.not_confirmed")}</Text>
            <Text style={styles.error}>{providerMessage || t("purchase.failed")}</Text>
            <TouchableOpacity style={styles.secondary} onPress={() => { setSession(null); setStatus("form"); }}>
              <Text style={styles.secondaryText}>{t("purchase.retry")}</Text>
            </TouchableOpacity>
          </View>
        )}
      </ScrollView>
      <Modal
        visible={picker === "country"}
        transparent
        animationType="slide"
        onRequestClose={() => setPicker(null)}
      >
        <View style={styles.pickerOverlay}>
          <TouchableOpacity style={StyleSheet.absoluteFill} onPress={() => setPicker(null)} accessibilityLabel="Fermer" />
          <View style={styles.pickerSheet} testID="purchase-country-picker">
            <View style={styles.pickerHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.pickerTitle}>Choisir un pays</Text>
                <Text style={styles.pickerSubtitle}>Pays avec un moyen de paiement disponible</Text>
              </View>
              <TouchableOpacity style={styles.pickerClose} onPress={() => setPicker(null)} accessibilityLabel="Fermer la liste des pays">
                <Ionicons name="close" size={20} color={theme.colors.textPrimary} />
              </TouchableOpacity>
            </View>
            <View style={styles.searchBox}>
              <Ionicons name="search-outline" size={18} color={theme.colors.textSecondary} />
              <TextInput
                value={countryQuery}
                onChangeText={setCountryQuery}
                placeholder="Rechercher un pays"
                style={styles.searchInput}
                autoCapitalize="none"
                testID="purchase-country-search"
              />
            </View>
            <ScrollView style={styles.pickerList} keyboardShouldPersistTaps="handled">
              {filteredCountries.map((item) => {
                const selected = item.code === countryCode;
                return (
                  <TouchableOpacity
                    key={item.code}
                    style={styles.pickerRow}
                    onPress={() => selectCountry(item)}
                    testID={`purchase-country-${item.code}`}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.pickerRowTitle}>{item.name}</Text>
                      <Text style={styles.pickerRowSub}>{item.operators.length} moyen{item.operators.length > 1 ? "s" : ""} disponible{item.operators.length > 1 ? "s" : ""}</Text>
                    </View>
                    <Ionicons
                      name={selected ? "radio-button-on" : "radio-button-off"}
                      size={22}
                      color={selected ? theme.colors.primary : theme.colors.textSecondary}
                    />
                  </TouchableOpacity>
                );
              })}
              {filteredCountries.length === 0 ? <Text style={styles.pickerEmpty}>Aucun pays correspondant.</Text> : null}
            </ScrollView>
          </View>
        </View>
      </Modal>
      <Modal
        visible={picker === "operator"}
        transparent
        animationType="slide"
        onRequestClose={() => setPicker(null)}
      >
        <View style={styles.pickerOverlay}>
          <TouchableOpacity style={StyleSheet.absoluteFill} onPress={() => setPicker(null)} accessibilityLabel="Fermer" />
          <View style={styles.pickerSheet} testID="purchase-operator-picker">
            <View style={styles.pickerHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.pickerTitle}>Mode de paiement</Text>
                <Text style={styles.pickerSubtitle}>{country?.name || ""}</Text>
              </View>
              <TouchableOpacity style={styles.pickerClose} onPress={() => setPicker(null)} accessibilityLabel="Fermer la liste des modes de paiement">
                <Ionicons name="close" size={20} color={theme.colors.textPrimary} />
              </TouchableOpacity>
            </View>
            <ScrollView style={styles.pickerList} keyboardShouldPersistTaps="handled">
              {(country?.operators || []).map((item) => {
                const selected = item.code === operatorCode;
                const crypto = cryptoGateway(item.gateway);
                return (
                  <TouchableOpacity
                    key={`${item.gateway}-${item.code}`}
                    style={styles.pickerRow}
                    onPress={() => selectOperator(item)}
                    testID={`purchase-operator-${item.code}`}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.pickerRowTitle}>{item.label}</Text>
                      <Text style={styles.pickerRowSub}>{crypto ? "Paiement en crypto" : "Paiement Mobile Money"}</Text>
                    </View>
                    <Ionicons
                      name={selected ? "radio-button-on" : "radio-button-off"}
                      size={22}
                      color={selected ? theme.colors.primary : theme.colors.textSecondary}
                    />
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#F4F7FB" },
  content: { padding: 18, gap: 14, maxWidth: 720, width: "100%", alignSelf: "center" },
  back: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "#132A52", paddingHorizontal: 12, paddingVertical: 9, borderRadius: 20 },
  backText: { color: "#fff", fontWeight: "800" },
  heading: { alignItems: "center", gap: 8, paddingVertical: 10 },
  icon: { width: 52, height: 52, borderRadius: 18, backgroundColor: theme.colors.primary, alignItems: "center", justifyContent: "center" },
  title: { color: "#12284B", fontSize: 21, fontWeight: "900", textAlign: "center" },
  subtitle: { color: "#64748B", textAlign: "center", maxWidth: 480, lineHeight: 20 },
  amount: { color: "#0F2E5D", fontSize: 22, fontWeight: "900" },
  card: { backgroundColor: "#fff", borderRadius: 18, padding: 18, gap: 12, elevation: 2, shadowColor: "#0F172A", shadowOpacity: 0.06, shadowRadius: 12 },
  label: { color: "#1E293B", fontWeight: "800", marginTop: 4 },
  selectField: {
    minHeight: 58, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 13,
    paddingHorizontal: 13, paddingVertical: 10, backgroundColor: theme.colors.surface,
    flexDirection: "row", alignItems: "center", gap: 12,
  },
  selectFieldText: { flex: 1 },
  selectValue: { color: theme.colors.textPrimary, fontWeight: "800", fontSize: 14 },
  selectSub: { color: theme.colors.textSecondary, fontSize: 11, marginTop: 3 },
  input: { borderWidth: 1, borderColor: "#CBD5E1", borderRadius: 12, padding: 13, backgroundColor: "#fff", color: "#0F172A" },
  hint: { color: "#64748B", fontSize: 13, lineHeight: 19, textAlign: "center" },
  checkRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  instructionsCard: { backgroundColor: theme.colors.primaryBg, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 14, padding: 13, gap: 10 },
  instructionsHeading: { flexDirection: "row", alignItems: "center", gap: 8 },
  instructionsTitle: { color: theme.colors.textPrimary, fontWeight: "900", fontSize: 14 },
  instructionsText: { color: theme.colors.textPrimary, fontSize: 12, lineHeight: 18, flex: 1 },
  instructionStep: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  instructionNumber: { width: 21, height: 21, borderRadius: 11, color: "#fff", backgroundColor: theme.colors.primary, textAlign: "center", overflow: "hidden", fontSize: 11, lineHeight: 21, fontWeight: "900" },
  ussdCodeBox: { padding: 10, backgroundColor: theme.colors.surface, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.border },
  ussdLabel: { color: theme.colors.textSecondary, fontSize: 11, fontWeight: "700", marginBottom: 4 },
  ussdCode: { color: theme.colors.textPrimary, fontFamily: Platform.select({ web: "monospace", default: undefined }), fontSize: 18, fontWeight: "900", textAlign: "center" },
  primary: { backgroundColor: "#1D4ED8", borderRadius: 13, padding: 14, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 8, marginTop: 4 },
  primaryText: { color: "#fff", fontWeight: "900" },
  secondary: { backgroundColor: "#EEF2F7", borderRadius: 13, padding: 13, alignItems: "center" },
  secondaryText: { color: "#334155", fontWeight: "800" },
  waitTitle: { color: "#132A52", fontWeight: "900", fontSize: 18, textAlign: "center" },
  address: { color: "#0F172A", backgroundColor: "#F1F5F9", borderRadius: 10, padding: 12, textAlign: "center", fontSize: 12 },
  error: { color: "#B91C1C", textAlign: "center", fontWeight: "700" },
  pickerOverlay: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(5,15,35,0.48)" },
  pickerSheet: {
    maxHeight: "82%", minHeight: 280, backgroundColor: theme.colors.background,
    borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingBottom: Platform.OS === "web" ? 12 : 28,
    overflow: "hidden",
  },
  pickerHeader: {
    flexDirection: "row", alignItems: "center", gap: 12,
    paddingHorizontal: 18, paddingTop: 16, paddingBottom: 13,
    borderBottomWidth: 1, borderBottomColor: theme.colors.border,
  },
  pickerTitle: { color: theme.colors.textPrimary, fontSize: 17, fontWeight: "900" },
  pickerSubtitle: { color: theme.colors.textSecondary, fontSize: 12, marginTop: 4 },
  pickerClose: {
    width: 36, height: 36, borderRadius: 18, backgroundColor: theme.colors.surface,
    borderWidth: 1, borderColor: theme.colors.border, alignItems: "center", justifyContent: "center",
  },
  searchBox: {
    flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44,
    marginHorizontal: 16, marginVertical: 12, paddingHorizontal: 12,
    borderWidth: 1, borderColor: theme.colors.border, borderRadius: 11, backgroundColor: theme.colors.surface,
  },
  searchInput: { flex: 1, color: theme.colors.textPrimary, fontSize: 14, paddingVertical: 8 },
  pickerList: { flexShrink: 1, paddingHorizontal: 16 },
  pickerRow: {
    minHeight: 58, flexDirection: "row", alignItems: "center", gap: 12,
    paddingHorizontal: 5, borderBottomWidth: 1, borderBottomColor: theme.colors.border,
  },
  pickerRowTitle: { color: theme.colors.textPrimary, fontSize: 14, fontWeight: "800" },
  pickerRowSub: { color: theme.colors.textSecondary, fontSize: 11, marginTop: 3 },
  pickerEmpty: { color: theme.colors.textSecondary, fontSize: 13, padding: 20, textAlign: "center" },
});
