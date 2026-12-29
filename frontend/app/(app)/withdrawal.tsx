import { leaveWithdrawal } from "@/src/openWithdrawal";
import React, { useCallback, useRef, useState } from "react";
import { ActivityIndicator, Alert, Platform, ScrollView, StyleSheet, Text, View, TouchableOpacity, RefreshControl } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useRouter } from "expo-router";

import { Card } from "@/src/components/Card";
import { Input } from "@/src/components/Input";
import { Button } from "@/src/components/Button";
import { PasswordConfirmModal } from "@/src/components/PasswordConfirmModal";
import { api, peek } from "@/src/api";
import { useLiveRefresh } from "@/src/hooks/use-live-refresh";
import { useAuth } from "@/src/auth";
import { theme } from "@/src/theme";
import { formatFCFA, formatDateTime } from "@/src/utils/format";
import { useI18n } from "@/src/i18n";

const CRYPTO_STATUS_LABEL: Record<string, string> = {
  pending: "En attente",
  processing: "En cours",
  dispatched: "En cours",
  unknown: "Vérification en cours",
  settling_completed: "Finalisation",
  settling_rejected: "Remboursement en cours",
  completed: "Complété",
  rejected: "Rejeté",
};

const ACTIVE_WITHDRAWAL_STATUSES = new Set([
  "pending", "processing", "dispatched", "unknown",
  "settling_completed", "settling_rejected",
]);

type WithdrawalNotice = {
  tone: "success" | "warning" | "error";
  message: string;
};

type WithdrawalDraft = {
  amount: number;
  method: "mobile" | "crypto";
  asset: string;
  netPreview: number;
  startedAt: number;
};

export default function Withdrawal() {
  const router = useRouter();
  const { user, refresh } = useAuth();
  const { t, lang } = useI18n();
  const [wallet, setWallet] = useState<any>(() => peek("/wallet"));
  const [selectedMethod, setSelectedMethod] = useState<"mobile" | "crypto">(() => peek("/wallet")?.method === "crypto" ? "crypto" : "mobile");
  const [cryptoWithdrawalBalance, setCryptoWithdrawalBalance] = useState(
    () => Number(peek("/wallet-exchange/catalog")?.crypto_balance || 0),
  );
  const [amount, setAmount] = useState("");
  const [history, setHistory] = useState<any[]>(() => peek<any[]>("/withdrawals/mine") || peek<any[]>("/withdrawals/mine?refresh_provider=false") || []);
  const [refreshing, setRefreshing] = useState(false);
  const [showPwd, setShowPwd] = useState(false);
  const [submitNotice, setSubmitNotice] = useState<WithdrawalNotice | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submissionDraft, setSubmissionDraft] = useState<WithdrawalDraft | null>(null);
  const cryptoRequestId = useRef("");
  const submissionPollTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const hasPendingHistory = useRef(false);
  const [wdSettings, setWdSettings] = useState<{ fee_percent: number; fee_flat: number; min_amount: number; max_amount: number | null; enabled: boolean; allowed_days?: number[]; open_time?: string; close_time?: string; timezone?: string; crypto_fee_percent?: number; crypto_fee_flat?: number; crypto_min_amount?: number; crypto_payout_available?: boolean; crypto_payout_unavailable_reason?: string }>(() => peek("/settings/withdrawal") || {
    fee_percent: 0, fee_flat: 0, min_amount: 0, max_amount: null, enabled: true,
    crypto_fee_percent: 0, crypto_fee_flat: 0, crypto_min_amount: 0,
    crypto_payout_available: false,
    crypto_payout_unavailable_reason: "Le contrat officiel de retrait crypto Biz-transPay n’est pas vérifié.",
    allowed_days: [0,1,2,3,4,5,6], open_time: "07:00", close_time: "20:00", timezone: "Africa/Lome",
  });

  const applyHistory = useCallback((h: unknown) => {
    const rows = Array.isArray(h) ? h : [];
    setHistory(rows);
    hasPendingHistory.current = rows.some((item) =>
      !["completed", "rejected", "validated", "failed"].includes(String(item.status || "").toLowerCase()),
    );
  }, []);

  const load = useCallback(async () => {
    await Promise.all([
      api.get<any>("/wallet").then((w) => {
        setWallet(w);
        setSelectedMethod(w?.method === "crypto" ? "crypto" : "mobile");
      }).catch(() => {}),
      // Show the stored history first; the slower provider status check follows.
      api.get<any[]>("/withdrawals/mine?refresh_provider=false").then(applyHistory).catch(() => {})
        .then(() => api.get<any[]>("/withdrawals/mine")).then(applyHistory).catch(() => {}),
      api.get<any>("/settings/withdrawal", { auth: false }).then(setWdSettings).catch(() => {}),
      api.get<{ crypto_balance?: number }>("/wallet-exchange/catalog")
        .then((exchange) => setCryptoWithdrawalBalance(Number(exchange?.crypto_balance || 0)))
        .catch(() => setCryptoWithdrawalBalance(0)),
    ]);
  }, [applyHistory]);

  const refreshHistory = useCallback(async () => {
    try {
      const h = await api.get<any[]>("/withdrawals/mine?refresh_provider=false");
      const rows = Array.isArray(h) ? h : [];
      setHistory(rows);
      hasPendingHistory.current = rows.some((item) =>
        !["completed", "rejected", "validated", "failed"].includes(String(item.status || "").toLowerCase()),
      );
    } catch {}
  }, []);

  useFocusEffect(useCallback(() => {
    void load();
    const timer = setInterval(() => {
      if (hasPendingHistory.current) void refreshHistory();
    }, 5000);
    return () => {
      clearInterval(timer);
      if (submissionPollTimer.current) {
        clearInterval(submissionPollTimer.current);
        submissionPollTimer.current = null;
      }
    };
  }, [load, refreshHistory]));

  // Never touches the selected method or what the member is typing.
  useLiveRefresh(() => Promise.all([
    api.get<any>("/wallet").then(setWallet),
    refreshHistory(),
    api.get<any>("/settings/withdrawal", { auth: false }).then(setWdSettings),
    api.get<{ crypto_balance?: number }>("/wallet-exchange/catalog")
      .then((exchange) => setCryptoWithdrawalBalance(Number(exchange?.crypto_balance || 0))),
    refresh(),
  ]));

  const walletProfiles = wallet?.profiles || {};
  const activeWallet = walletProfiles[selectedMethod]
    || (wallet?.method === selectedMethod ? wallet : null);
  const cryptoAsset = activeWallet?.asset_code || activeWallet?.network || "USDT.BEP20";
  const cryptoBalance = cryptoWithdrawalBalance;
  const amt = selectedMethod === "crypto"
    ? Number(String(amount).replace(",", ".")) || 0
    : parseInt(amount, 10) || 0;
  const feePercent = selectedMethod === "crypto"
    ? Number(wdSettings.crypto_fee_percent || 0)
    : Number(wdSettings.fee_percent || 0);
  const feeFlat = selectedMethod === "crypto"
    ? Number(wdSettings.crypto_fee_flat || 0)
    : Number(wdSettings.fee_flat || 0);
  const feePreviewRaw = Math.min(amt, amt * feePercent / 100 + feeFlat);
  const feePreview = selectedMethod === "crypto"
    ? Number(feePreviewRaw.toFixed(6))
    : Math.round(feePreviewRaw);
  const netPreview = Math.max(0, selectedMethod === "crypto"
    ? Number((amt - feePreview).toFixed(6))
    : amt - feePreview);
  const minimumAmount = selectedMethod === "crypto"
    ? Number(wdSettings.crypto_min_amount || 0)
    : Number(wdSettings.min_amount || 0);
  const cryptoUnavailable = selectedMethod === "crypto" && !wdSettings.crypto_payout_available;
  const draftAlreadyInHistory = submissionDraft
    ? history.some((item) => {
        const itemTime = new Date(item.created_at || 0).getTime();
        const sameAmount = Math.abs(
          Number(item.amount || 0) - submissionDraft.amount,
        ) < (submissionDraft.method === "crypto" ? 0.000001 : 0.5);
        return item.method === submissionDraft.method
          && sameAmount
          && itemTime >= submissionDraft.startedAt - 5000;
      })
    : false;

  const formatWalletAmount = (value: number, asset: string) => {
    const formatted = new Intl.NumberFormat("fr-FR", {
      maximumFractionDigits: asset === "XOF" ? 0 : 6,
    }).format(value || 0);
    return `${formatted} ${asset}`;
  };

  const showSubmitFeedback = (
    tone: WithdrawalNotice["tone"],
    title: string,
    message: string,
  ) => {
    setSubmitNotice({ tone, message });
    if (Platform.OS !== "web") Alert.alert(title, message);
  };

  // Withdrawal window helpers (Africa/Lome — UTC+0)
  const DAY_NAMES_FULL = lang === "en"
    ? ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"]
    : ["Lundi","Mardi","Mercredi","Jeudi","Vendredi","Samedi","Dimanche"];
  const allowedDays = wdSettings.allowed_days || [0,1,2,3,4,5,6];
  const openTime = wdSettings.open_time || "07:00";
  const closeTime = wdSettings.close_time || "20:00";
  const prettyDays = (() => {
    if (allowedDays.length === 7) return t("withdrawal.open_days_all");
    return [...allowedDays].sort().map((i) => DAY_NAMES_FULL[i]).join(", ");
  })();
  const now = new Date();
  const lomeNow = new Date(now.getTime() + now.getTimezoneOffset() * 60000); // shift to UTC (Lome = UTC+0)
  const weekday = (lomeNow.getUTCDay() + 6) % 7; // 0=Mon..6=Sun
  const curMin = lomeNow.getUTCHours() * 60 + lomeNow.getUTCMinutes();
  const parseHM = (s: string) => {
    const [h, m] = s.split(":").map((x) => parseInt(x, 10) || 0);
    return h * 60 + m;
  };
  const openMin = parseHM(openTime);
  const closeMin = parseHM(closeTime);
  const dayOk = allowedDays.includes(weekday);
  const timeOk = openMin <= closeMin ? (curMin >= openMin && curMin < closeMin) : (curMin >= openMin || curMin < closeMin);
  const windowOpen = wdSettings.enabled !== false && dayOk && timeOk;

  const performSubmission = async (token: string, draft: WithdrawalDraft) => {
    try {
      const result = await api.post<any>("/withdrawals", {
        amount: draft.amount,
        method: draft.method,
        ...(draft.method === "crypto" ? {
          asset_code: draft.asset,
          request_id: cryptoRequestId.current,
        } : {}),
      }, { pwdConfirm: token });
      if (draft.method === "crypto" && result?.status !== "unknown") {
        cryptoRequestId.current = "";
      }
      if (result?.status === "rejected") {
        showSubmitFeedback(
          "error",
          t("common.error"),
          result.message || t("withdrawal.dispatch_failed"),
        );
      } else if (draft.method === "crypto") {
        const uncertain = result?.status === "unknown" || !result?.status;
        showSubmitFeedback(
          uncertain ? "warning" : "success",
          uncertain ? t("withdrawal.crypto_unknown_title") : t("withdrawal.request_sent_title"),
          uncertain
            ? t("withdrawal.crypto_unknown_message")
            : t("withdrawal.crypto_sent_message", {
                status: CRYPTO_STATUS_LABEL[result.status] || result.status,
                amount: formatWalletAmount(result.net_payout ?? draft.netPreview, draft.asset),
              }),
        );
      } else {
        const dispatched = result?.auto_dispatched === true;
        showSubmitFeedback(
          dispatched ? "success" : "warning",
          dispatched ? t("withdrawal.mobile_transmitted_title") : t("withdrawal.dispatch_unconfirmed_title"),
          dispatched
            ? t("withdrawal.mobile_transmitted_message", {
                amount: formatFCFA(result?.net_payout ?? draft.netPreview),
              })
            : t("withdrawal.dispatch_unconfirmed_message"),
        );
      }
      setAmount("");
      if (result?.id) {
        const row = {
          id: result.id,
          amount: result.amount ?? draft.amount,
          fee: result.fee,
          net_payout: result.net_payout,
          status: result.status || "pending",
          method: draft.method,
          asset_code: draft.method === "crypto" ? draft.asset : undefined,
          created_at: new Date().toISOString(),
        };
        setHistory((current) => [row, ...current.filter((item) => item.id !== row.id)]);
      }
      void refresh().catch(() => {});
      void load().catch(() => {});
    } catch (e: any) {
      if (e?.status === 409) {
        await Promise.all([
          refresh().catch(() => {}),
          load().catch(() => {}),
        ]);
      }
      const responseIsDefinitive = typeof e?.status === "number" && e.status < 500;
      showSubmitFeedback(
        responseIsDefinitive ? "error" : "warning",
        responseIsDefinitive ? t("common.error") : t("withdrawal.result_uncertain_title"),
        responseIsDefinitive
          ? e?.detail || t("common.error")
          : t("withdrawal.result_uncertain_message"),
      );
      void refreshHistory();
    } finally {
      if (submissionPollTimer.current) {
        clearInterval(submissionPollTimer.current);
        submissionPollTimer.current = null;
      }
      setSubmitting(false);
      setSubmissionDraft(null);
    }
  };

  const submit = (token: string) => {
    if (selectedMethod === "crypto") {
      if (cryptoUnavailable) {
        showSubmitFeedback(
          "error",
          "Retrait crypto indisponible",
          wdSettings.crypto_payout_unavailable_reason || "Aucun montant n’a été débité.",
        );
        return;
      }
      if (!amt || amt <= 0) {
        showSubmitFeedback("error", t("common.error"), t("withdrawal.crypto_invalid_amount"));
        return;
      }
      if (amt > cryptoBalance) {
        showSubmitFeedback("error", t("common.error"), t("withdrawal.crypto_insufficient_balance"));
        return;
      }
    }
    if (!amt || amt <= 0) {
      showSubmitFeedback("error", t("common.error"), t("withdrawal.invalid_amount"));
      return;
    }
    const draft: WithdrawalDraft = {
      amount: amt,
      method: selectedMethod,
      asset: cryptoAsset,
      netPreview,
      startedAt: Date.now(),
    };
    if (draft.method === "crypto" && !cryptoRequestId.current) {
      cryptoRequestId.current = `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
    }
    setSubmitting(true);
    setSubmissionDraft(draft);
    setSubmitNotice({ tone: "warning", message: t("withdrawal.initiating") });
    void refreshHistory();
    submissionPollTimer.current = setInterval(() => {
      void refreshHistory();
    }, 3000);
    void performSubmission(token, draft);
  };

  return (
    <SafeAreaView style={styles.container}>
      <LinearGradient colors={theme.colors.primaryGradient} style={styles.header}>
        <TouchableOpacity onPress={() => leaveWithdrawal(router)} style={styles.back} testID="withdrawal-back">
          <Ionicons name="chevron-back" size={22} color="#fff" />
        </TouchableOpacity>
        <Text style={styles.title}>{t("withdrawal.title")}</Text>
        <Text style={styles.sub}>
          {t("withdrawal.available")} {selectedMethod === "crypto"
            ? formatWalletAmount(cryptoBalance, cryptoAsset || "crypto")
            : formatFCFA(user?.balance_profit)}
        </Text>
      </LinearGradient>

      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 60 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await refresh(); await load(); setRefreshing(false); }} />}
      >
        <Card>
          <Text style={styles.section}>{t("withdrawal.wallet")}</Text>
          <View style={styles.methodRow}>
            {([
              ["mobile", "Portefeuille CFA", "phone-portrait-outline"],
              ["crypto", "Portefeuille crypto", "logo-bitcoin"],
            ] as const).map(([method, label, icon]) => {
              const active = selectedMethod === method;
              return (
                <TouchableOpacity
                  key={method}
                  style={[styles.methodChoice, active && styles.methodChoiceActive]}
                  disabled={submitting}
                  onPress={() => {
                    setSelectedMethod(method);
                    setAmount("");
                    setSubmitNotice(null);
                    cryptoRequestId.current = "";
                  }}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                  testID={`withdrawal-method-${method}`}
                >
                  <Ionicons name={icon} size={18} color={active ? "#fff" : theme.colors.primary} />
                  <Text style={[styles.methodChoiceText, active && styles.methodChoiceTextActive]}>{label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </Card>

        {!activeWallet ? (
          <Card>
            <View style={{ alignItems: "center", padding: 16 }}>
              <Ionicons name="alert-circle" size={40} color={theme.colors.warning} />
              <Text style={{ marginTop: 8, fontWeight: "700", color: theme.colors.textPrimary }}>
                {selectedMethod === "crypto" ? "Aucun portefeuille crypto enregistré" : t("withdrawal.no_wallet")}
              </Text>
              <Text style={{ color: theme.colors.textSecondary, textAlign: "center", marginTop: 4 }}>
                {selectedMethod === "crypto"
                  ? "Enregistrez d’abord l’adresse et le réseau crypto de retrait."
                  : t("withdrawal.wallet_required")}
              </Text>
              <Button title={t("withdrawal.setup_wallet")} onPress={() => router.push("/(app)/wallet")} style={{ marginTop: 12 }} testID="wd-config-wallet" />
            </View>
          </Card>
        ) : (
          <>
            <Card>
              <Text style={styles.section}>{selectedMethod === "crypto" ? "Portefeuille crypto enregistré" : t("withdrawal.wallet")}</Text>
              <Row label={t("withdrawal.country")} value={activeWallet.country || "—"} />
              {selectedMethod === "mobile" ? (
                <>
                  <Row label={t("withdrawal.operator")} value={activeWallet.operator || "—"} />
                  <Row label={t("withdrawal.phone")} value={activeWallet.phone || "—"} />
                </>
              ) : (
                <>
                  <Row label="Actif / réseau" value={activeWallet.asset_code || activeWallet.network || "—"} />
                  <Row label="Adresse" value={activeWallet.wallet_address || "—"} />
                </>
              )}
              <Row label={t("withdrawal.full_name")} value={activeWallet.full_name || "—"} />
              <Text style={{ color: theme.colors.textSecondary, fontSize: 11, marginTop: 8 }}>
                Pour corriger ces informations, contactez le service client.
              </Text>
            </Card>

            {selectedMethod === "crypto" ? (
              <View style={styles.cryptoUnavailableBanner} testID="wd-crypto-unavailable">
                <Ionicons name={cryptoUnavailable ? "lock-closed-outline" : "shield-checkmark-outline"} size={18} color={theme.colors.warning} />
                <Text style={styles.cryptoUnavailableText}>
                  {cryptoUnavailable
                    ? (wdSettings.crypto_payout_unavailable_reason || "Le retrait crypto est indisponible. Aucun montant ne sera débité.")
                    : "Le montant sera débité une seule fois et recrédité si le transfert échoue définitivement."}
                </Text>
              </View>
            ) : null}

            <Card style={{ marginTop: 12 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 }}>
                <Ionicons name="time-outline" size={18} color={theme.colors.primary} />
                <Text style={styles.section}>{t("withdrawal.schedule")}</Text>
              </View>
              <View style={styles.scheduleRow}>
                <Ionicons name="calendar-outline" size={14} color={theme.colors.textSecondary} />
                <Text style={styles.scheduleTxt}>📅 {prettyDays}</Text>
              </View>
              <View style={styles.scheduleRow}>
                <Ionicons name="time-outline" size={14} color={theme.colors.textSecondary} />
                <Text style={styles.scheduleTxt}>🕒 {openTime} - {closeTime} (Africa/Lomé)</Text>
              </View>
              <View style={[styles.statusPill, windowOpen ? styles.statusOpen : styles.statusClosed]} testID="wd-window-status">
                <Ionicons
                  name={windowOpen ? "checkmark-circle" : "lock-closed"}
                  size={14}
                  color={windowOpen ? "#10B981" : theme.colors.danger}
                />
                <Text style={[styles.statusTxt, { color: windowOpen ? "#10B981" : theme.colors.danger }]}>
                  {windowOpen ? t("withdrawal.open_now") : t("withdrawal.closed_now")}
                </Text>
              </View>
            </Card>

            <Card style={{ marginTop: 12 }}>
              <Text style={styles.section}>
                {selectedMethod === "crypto" ? `Montant à retirer (${cryptoAsset || "crypto"})` : t("withdrawal.amount_fcfa")}
              </Text>
              <Input
                icon="cash-outline"
                placeholder={selectedMethod === "crypto" ? "Ex. 12,50" : "Ex: 50000"}
                value={amount}
                editable={!submitting}
                onChangeText={(value) => {
                  setAmount(value);
                  setSubmitNotice(null);
                }}
                keyboardType={selectedMethod === "crypto" ? "decimal-pad" : "numeric"}
                testID="wd-amount"
              />
              <Text style={{ color: theme.colors.textSecondary, fontSize: 12, marginBottom: 8 }}>
                {selectedMethod === "crypto"
                  ? `Solde disponible : ${formatWalletAmount(cryptoBalance, cryptoAsset || "crypto")}`
                  : t("withdrawal.profit_only")}
              </Text>

              {(feePercent > 0 || feeFlat > 0 || minimumAmount > 0) && (
                <View style={styles.feeBox}>
                  <View style={styles.feeRow}>
                    <Text style={styles.feeLbl}>{t("withdrawal.fee")}</Text>
                    <Text style={styles.feeVal}>
                      {feePercent > 0 ? `${feePercent}% ` : ""}
                      {feeFlat > 0 ? `+ ${formatWalletAmount(feeFlat, selectedMethod === "crypto" ? cryptoAsset || "crypto" : "XOF")}` : ""}
                    </Text>
                  </View>
                  {minimumAmount > 0 && (
                    <View style={styles.feeRow}>
                      <Text style={styles.feeLbl}>{t("withdrawal.minimum")}</Text>
                      <Text style={styles.feeVal}>
                        {formatWalletAmount(minimumAmount, selectedMethod === "crypto" ? cryptoAsset || "crypto" : "XOF")}
                      </Text>
                    </View>
                  )}
                  {amt > 0 && (
                    <>
                      <View style={[styles.feeRow, { marginTop: 6 }]}>
                        <Text style={styles.feeLbl}>{t("withdrawal.fee_this")}</Text>
                        <Text style={[styles.feeVal, { color: theme.colors.danger }]}>− {formatWalletAmount(feePreview, selectedMethod === "crypto" ? cryptoAsset || "crypto" : "XOF")}</Text>
                      </View>
                      <View style={[styles.feeRow, styles.feeTotal]}>
                        <Text style={[styles.feeLbl, { color: theme.colors.textPrimary, fontWeight: "800" }]}>{t("withdrawal.you_receive")}</Text>
                        <Text style={{ color: theme.colors.success, fontWeight: "800", fontSize: 16 }}>
                          {formatWalletAmount(netPreview, selectedMethod === "crypto" ? cryptoAsset || "crypto" : "XOF")}
                        </Text>
                      </View>
                    </>
                  )}
                </View>
              )}

              {!windowOpen && (
                <View style={styles.closedBanner} testID="wd-closed-banner">
                  <Text style={styles.closedTitle}>{t("withdrawal.closed_title")}</Text>
                  <Text style={styles.closedBody}>{t("withdrawal.allowed")}</Text>
                  <Text style={styles.closedBody}>📅 {prettyDays}</Text>
                  <Text style={styles.closedBody}>🕒 De {openTime} à {closeTime}</Text>
                  <Text style={[styles.closedBody, { marginTop: 6, fontStyle: "italic" }]}>
                    {t("withdrawal.closed_note")}
                  </Text>
                </View>
              )}

              <Button
                title={selectedMethod === "crypto"
                  ? cryptoUnavailable ? "RETRAIT CRYPTO INDISPONIBLE" : "CONFIRMER LE RETRAIT CRYPTO"
                  : windowOpen ? t("withdrawal.submit_button") : t("withdrawal.closed_button")}
                icon={<Ionicons name={(selectedMethod === "crypto" && cryptoUnavailable) || !windowOpen ? "lock-closed" : "arrow-up-circle"} size={18} color="#fff" />}
                onPress={() => {
                  if (submitting) return;
                  if (selectedMethod === "crypto") {
                    if (cryptoUnavailable) {
                      Alert.alert("Retrait crypto indisponible", wdSettings.crypto_payout_unavailable_reason || "Aucun montant n’a été débité.");
                      return;
                    }
                  }
                  if (!windowOpen) {
                    if (typeof window !== "undefined") window.alert(`${t("withdrawal.closed_title")}\n\n${t("withdrawal.allowed")}\n📅 ${prettyDays}\n🕒 ${t("withdrawal.open_time", { open: openTime, close: closeTime })}\n\n${t("withdrawal.closed_note")}`);
                    else Alert.alert(t("withdrawal.closed_alert_title"), t("withdrawal.closed_alert", { days: prettyDays, open: openTime, close: closeTime }));
                    return;
                  }
                  setShowPwd(true);
                }}
                loading={submitting}
                disabled={!windowOpen || cryptoUnavailable || submitting}
                testID="wd-submit"
              />
              {submitNotice ? (
                <View
                  accessibilityRole="alert"
                  style={[
                    styles.submitNotice,
                    submitNotice.tone === "success" ? styles.submitNoticeSuccess : null,
                    submitNotice.tone === "warning" ? styles.submitNoticeWarning : null,
                    submitNotice.tone === "error" ? styles.submitNoticeError : null,
                  ]}
                  testID="withdrawal-submit-feedback"
                >
                  <Text
                    style={[
                      styles.submitNoticeText,
                      submitNotice.tone === "success" ? { color: theme.colors.success } : null,
                      submitNotice.tone === "warning" ? { color: theme.colors.warning } : null,
                      submitNotice.tone === "error" ? { color: theme.colors.danger } : null,
                    ]}
                  >
                    {submitNotice.message}
                  </Text>
                </View>
              ) : null}
            </Card>
          </>
        )}

        <Card style={{ marginTop: 12 }}>
          <Text style={styles.section}>{t("withdrawal.history")}</Text>
          {submissionDraft && !draftAlreadyInHistory ? (
            <View style={styles.submittingRow} testID="withdrawal-submitting-row">
              <View style={{ flex: 1 }}>
                <Text style={{ fontWeight: "700", color: theme.colors.textPrimary }}>
                  {submissionDraft.method === "crypto"
                    ? formatWalletAmount(submissionDraft.amount, submissionDraft.asset)
                    : formatFCFA(submissionDraft.amount)}
                </Text>
                <Text style={{ color: theme.colors.textSecondary, fontSize: 12, marginTop: 3 }}>
                  {t("withdrawal.initiating")}
                </Text>
              </View>
              <ActivityIndicator size="small" color={theme.colors.primary} />
            </View>
          ) : null}
          {history.length === 0 ? (
            <Text style={{ color: theme.colors.textSecondary, textAlign: "center", padding: 16 }}>
              {t("withdrawal.empty")}
            </Text>
          ) : (
            history.map((h) => (
              <View key={h.id} style={styles.hist}>
                <View style={{ flex: 1 }}>
                    <Text style={{ fontWeight: "700", color: theme.colors.textPrimary }}>
                      {h.method === "crypto"
                        ? formatWalletAmount(h.amount, h.asset_code || h.network || "USDT.BEP20")
                        : formatFCFA(h.amount)}
                    </Text>
                    <Text style={{ color: theme.colors.textSecondary, fontSize: 12 }}>
                      {h.method === "crypto" ? "Retrait crypto" : `${h.operator} • ${h.phone}`}
                    </Text>
                  {h.reconciliation_required ? (
                    <Text style={{ color: theme.colors.warning, fontSize: 11, fontWeight: "700", marginTop: 3 }}>
                      {h.reconciliation_message || "Vérification manuelle requise."}
                    </Text>
                  ) : null}
                  <Text style={{ color: theme.colors.textSecondary, fontSize: 11 }}>{formatDateTime(h.created_at)}</Text>
                </View>
                {ACTIVE_WITHDRAWAL_STATUSES.has(String(h.status || "").toLowerCase()) ? (
                  <ActivityIndicator size="small" color={theme.colors.primary} />
                ) : null}
                <StatusBadge status={h.reconciliation_required ? "reconciliation_required" : h.status} />
              </View>
            ))
          )}
        </Card>
      </ScrollView>

      <PasswordConfirmModal visible={showPwd} onClose={() => setShowPwd(false)} onConfirm={submit} title={t("withdrawal.confirm")} />
    </SafeAreaView>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: 12, paddingVertical: 6 }}>
      <Text style={{ color: theme.colors.textSecondary }}>{label}</Text>
      <Text style={{ flex: 1, textAlign: "right", color: theme.colors.textPrimary, fontWeight: "600" }} numberOfLines={2}>{value}</Text>
    </View>
  );
}

function StatusBadge({ status }: { status: string }) {
  const { t } = useI18n();
  const cfg: any = {
    pending: { bg: theme.colors.warningBg, color: theme.colors.warning, label: t("status.pending") },
    processing: { bg: theme.colors.warningBg, color: theme.colors.warning, label: "En cours" },
    dispatched: { bg: theme.colors.warningBg, color: theme.colors.warning, label: "En cours" },
    unknown: { bg: theme.colors.warningBg, color: theme.colors.warning, label: "Vérification en cours" },
    reconciliation_required: { bg: theme.colors.warningBg, color: theme.colors.warning, label: "Vérification requise" },
    settling_completed: { bg: theme.colors.warningBg, color: theme.colors.warning, label: "Finalisation" },
    settling_rejected: { bg: theme.colors.warningBg, color: theme.colors.warning, label: "Remboursement en cours" },
    validated: { bg: theme.colors.successBg, color: theme.colors.success, label: t("status.validated") },
    completed: { bg: theme.colors.successBg, color: theme.colors.success, label: "Complété" },
    rejected: { bg: theme.colors.dangerBg, color: theme.colors.danger, label: t("status.rejected") },
  }[status] || { bg: "#eee", color: "#666", label: status };
  return (
    <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, backgroundColor: cfg.bg }}>
      <Text style={{ color: cfg.color, fontWeight: "700", fontSize: 11 }}>{cfg.label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background },
  header: { padding: 16, paddingTop: 24, paddingBottom: 20 },
  back: { width: 36, height: 36, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.2)", alignItems: "center", justifyContent: "center", marginBottom: 8 },
  title: { color: "#fff", fontSize: 20, fontWeight: "700", letterSpacing: -0.3 },
  sub: { color: "#C7D9FF" },
  section: { fontWeight: "800", color: theme.colors.textPrimary, marginBottom: 8 },
  methodRow: { flexDirection: "row", gap: 8 },
  methodChoice: {
    flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center",
    gap: 7, minHeight: 44, paddingHorizontal: 8, borderRadius: 12,
    borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface,
  },
  methodChoiceActive: { borderColor: theme.colors.primary, backgroundColor: theme.colors.primary },
  methodChoiceText: { color: theme.colors.textPrimary, fontWeight: "700", fontSize: 11 },
  methodChoiceTextActive: { color: "#fff" },
  cryptoUnavailableBanner: {
    flexDirection: "row", alignItems: "flex-start", gap: 8,
    marginTop: 12, padding: 12, borderRadius: 12,
    backgroundColor: theme.colors.warningBg,
  },
  cryptoUnavailableText: { flex: 1, color: theme.colors.textPrimary, fontSize: 12, lineHeight: 17 },
  hist: { flexDirection: "row", alignItems: "center", paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  feeBox: { padding: 12, borderRadius: 14, backgroundColor: theme.colors.surfaceSecondary, marginBottom: 12, borderWidth: 1, borderColor: theme.colors.border },
  feeRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 2 },
  feeLbl: { color: theme.colors.textSecondary, fontSize: 12 },
  feeVal: { color: theme.colors.textPrimary, fontWeight: "700", fontSize: 12 },
  feeTotal: { borderTopWidth: 1, borderTopColor: theme.colors.border, marginTop: 6, paddingTop: 8 },
  scheduleRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 2 },
  scheduleTxt: { color: theme.colors.textPrimary, fontSize: 13, fontWeight: "600" },
  statusPill: { marginTop: 8, alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14, borderWidth: 1 },
  statusOpen: { backgroundColor: "#ECFDF5", borderColor: "#10B981" },
  statusClosed: { backgroundColor: "#FEF2F2", borderColor: theme.colors.danger },
  statusTxt: { fontWeight: "700", fontSize: 12 },
  submitNotice: { marginTop: 12, padding: 12, borderRadius: 12, borderWidth: 1 },
  submitNoticeSuccess: { backgroundColor: theme.colors.successBg, borderColor: theme.colors.success },
  submitNoticeWarning: { backgroundColor: theme.colors.warningBg, borderColor: theme.colors.warning },
  submitNoticeError: { backgroundColor: theme.colors.dangerBg, borderColor: theme.colors.danger },
  submitNoticeText: { fontSize: 13, fontWeight: "600", lineHeight: 19 },
  submittingRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  closedBanner: { padding: 12, borderRadius: 14, backgroundColor: "#FEF2F2", borderWidth: 1, borderColor: theme.colors.danger, marginBottom: 12 },
  closedTitle: { color: theme.colors.danger, fontWeight: "800", fontSize: 14, marginBottom: 4 },
  closedBody: { color: theme.colors.textPrimary, fontSize: 12, marginTop: 2 },
});
