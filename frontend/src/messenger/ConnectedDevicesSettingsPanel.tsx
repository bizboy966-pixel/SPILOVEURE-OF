import React, { useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { chatVisual } from "./chatVisualTokens";

export type ConnectedDeviceSession = {
  id: string;
  device: string;
  device_name?: string | null;
  created_at: string;
  last_seen: string;
  expires_at: string;
  current: boolean;
};

export type ConnectedDevicesSettingsPanelProps = {
  sessions: ConnectedDeviceSession[];
  loading: boolean;
  error: string | null;
  busySessionId: string | null;
  closingOthers: boolean;
  onRefresh: () => void | Promise<void>;
  onRevokeSession: (id: string) => void | Promise<void>;
  onCloseOtherSessions: () => void | Promise<void>;
};

type PendingConfirmation =
  | { kind: "revoke"; session: ConnectedDeviceSession }
  | { kind: "close-others" };

const formatDate = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date indisponible";
  return new Intl.DateTimeFormat("fr-FR", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
};

function DeviceGlyph({ device }: { device: string }) {
  const value = device.toLowerCase();
  const iconName = /android|ios|iphone|ipad|mobile/.test(value)
    ? "phone-portrait-outline"
    : /web|browser|desktop|windows|mac|linux|ordinateur/.test(value)
      ? "laptop-outline"
      : "hardware-chip-outline";

  return (
    <View style={styles.deviceGlyph}>
      <Ionicons name={iconName} size={22} color={chatVisual.brandDeep} />
    </View>
  );
}

function LoadingCards() {
  return (
    <View accessibilityLabel="Chargement des appareils" style={styles.loadingStack}>
      <View style={styles.skeletonCard}>
        <View style={[styles.skeleton, styles.skeletonShort]} />
        <View style={styles.skeletonRow}>
          <View style={styles.skeletonCircle} />
          <View style={styles.skeletonCopy}>
            <View style={[styles.skeleton, styles.skeletonLong]} />
            <View style={[styles.skeleton, styles.skeletonMedium]} />
          </View>
        </View>
      </View>
      <View style={styles.skeletonCard}>
        <View style={[styles.skeleton, styles.skeletonShort]} />
        <View style={styles.skeletonRow}>
          <View style={styles.skeletonCircle} />
          <View style={styles.skeletonCopy}>
            <View style={[styles.skeleton, styles.skeletonLong]} />
            <View style={[styles.skeleton, styles.skeletonMedium]} />
          </View>
        </View>
      </View>
    </View>
  );
}

export default function ConnectedDevicesSettingsPanel({
  sessions,
  loading,
  error,
  busySessionId,
  closingOthers,
  onRefresh,
  onRevokeSession,
  onCloseOtherSessions,
}: ConnectedDevicesSettingsPanelProps) {
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);
  const [confirmationSubmitting, setConfirmationSubmitting] = useState(false);
  const currentSession = sessions.find((session) => session.current);
  const otherSessions = sessions.filter((session) => !session.current);
  const isBusy = busySessionId !== null || closingOthers;

  const runAction = async (action: () => void | Promise<void>, successText: string) => {
    setNotice("");
    setActionError("");
    try {
      await action();
      setNotice(successText);
      return true;
    } catch (caught: unknown) {
      const thrownMessage =
        typeof caught === "object" && caught !== null && "message" in caught
          ? (caught as { message?: unknown }).message
          : null;
      const message = typeof thrownMessage === "string" ? thrownMessage.trim() : "";
      setActionError(message || "Cette action n’a pas abouti. Réessayez dans un instant.");
      return false;
    }
  };

  const confirmRevoke = (session: ConnectedDeviceSession) => {
    setPendingConfirmation({ kind: "revoke", session });
  };

  const confirmCloseOthers = () => {
    setPendingConfirmation({ kind: "close-others" });
  };

  const dismissConfirmation = () => {
    if (!confirmationSubmitting) setPendingConfirmation(null);
  };

  const executeConfirmation = async () => {
    if (!pendingConfirmation || confirmationSubmitting) return;
    setConfirmationSubmitting(true);
    if (pendingConfirmation.kind === "revoke") {
      const current = pendingConfirmation.session.current;
      await runAction(
        () => onRevokeSession(pendingConfirmation.session.id),
        current ? "Le compte a été déconnecté de cet appareil." : "La session a été terminée.",
      );
    } else {
      await runAction(
        onCloseOtherSessions,
        "Les autres sessions ont été fermées. Cet appareil reste connecté.",
      );
    }
    setConfirmationSubmitting(false);
    setPendingConfirmation(null);
  };

  return (
    <>
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      testID="connected-devices-scroll"
    >
      <View style={styles.introCard}>
        <View style={styles.qrIllustration}>
          <View style={styles.qrFrame}>
            <Ionicons name="qr-code-outline" size={38} color={chatVisual.brand} />
          </View>
          <View style={styles.linkLine} />
          <Ionicons name="phone-portrait-outline" size={26} color={chatVisual.muted} />
        </View>
        <Text style={styles.introTitle}>Ajouter un appareil</Text>
        <Text style={styles.introCopy}>
          La connexion par code QR n’est pas encore disponible pour le Chat.
          Vos sessions restent privées et indépendantes de votre compte principal.
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Ajouter un appareil, indisponible"
          accessibilityState={{ disabled: true }}
          disabled
          style={({ pressed }) => [styles.addDeviceButton, pressed && styles.pressed]}
          testID="add-device-button"
        >
          <Ionicons name="qr-code-outline" size={19} color={chatVisual.muted} />
          <Text style={styles.addDeviceText}>Ajouter un appareil</Text>
          <Text style={styles.unavailableTag}>Bientôt</Text>
        </Pressable>
      </View>

      <View style={styles.sectionHeading}>
        <View>
          <Text style={styles.eyebrow}>SÉCURITÉ DU CHAT</Text>
          <Text style={styles.sectionTitle}>Appareils connectés</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Actualiser les appareils connectés"
          accessibilityState={{ disabled: loading }}
          disabled={loading}
          onPress={() => {
            setNotice("");
            setActionError("");
            void onRefresh();
          }}
          hitSlop={8}
          style={({ pressed }) => [styles.refreshButton, pressed && !loading && styles.pressed]}
          testID="refresh-devices-button"
        >
          <Ionicons
            name="refresh-outline"
            size={19}
            color={loading ? chatVisual.muted : chatVisual.brand}
          />
          <Text style={[styles.refreshText, loading && styles.disabledText]}>Actualiser</Text>
        </Pressable>
      </View>

      {notice ? (
        <View accessibilityRole="summary" style={styles.noticeBox}>
          <Ionicons name="checkmark-circle-outline" size={19} color={chatVisual.success} />
          <Text style={styles.noticeText}>{notice}</Text>
        </View>
      ) : null}
      {actionError ? (
        <View accessibilityRole="alert" style={styles.errorBox}>
          <Ionicons name="alert-circle-outline" size={19} color={chatVisual.danger} />
          <Text style={styles.errorText}>{actionError}</Text>
        </View>
      ) : null}

      {loading && sessions.length === 0 ? <LoadingCards /> : null}
      {!loading && error ? (
        <View accessibilityRole="alert" style={styles.errorCard}>
          <View style={styles.errorIcon}>
            <Ionicons name="cloud-offline-outline" size={22} color={chatVisual.danger} />
          </View>
          <Text style={styles.cardTitle}>Appareils indisponibles</Text>
          <Text style={styles.cardCopy}>{error}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Réessayer le chargement des appareils"
            onPress={() => void onRefresh()}
            style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}
            testID="retry-devices-button"
          >
            <Ionicons name="refresh-outline" size={17} color={chatVisual.brandDeep} />
            <Text style={styles.retryText}>Réessayer</Text>
          </Pressable>
        </View>
      ) : null}

      {!loading && !error ? (
        <>
          {currentSession ? (
            <View style={styles.currentCard}>
              <View style={styles.cardHeadingRow}>
                <View style={styles.headingMark} />
                <Text style={styles.cardEyebrow}>CET APPAREIL</Text>
                <View style={styles.currentPill}>
                  <View style={styles.onlineDot} />
                  <Text style={styles.currentPillText}>Actif</Text>
                </View>
              </View>
              <View style={styles.sessionRow}>
                <DeviceGlyph device={currentSession.device} />
                <View style={styles.sessionDetails}>
                  <Text style={styles.deviceName} numberOfLines={2}>
                    {currentSession.device_name || currentSession.device || "Appareil inconnu"}
                  </Text>
                  {currentSession.device_name && currentSession.device ? (
                    <Text style={styles.deviceMeta} numberOfLines={1}>
                      {currentSession.device}
                    </Text>
                  ) : null}
                  <Text style={styles.activityLine}>
                    Dernière activité · {formatDate(currentSession.last_seen)}
                  </Text>
                </View>
              </View>
              <View style={styles.cardDivider} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Fermer toutes les autres sessions en conservant cet appareil"
                accessibilityState={{
                  disabled: otherSessions.length === 0 || isBusy,
                  busy: closingOthers,
                }}
                disabled={otherSessions.length === 0 || isBusy}
                onPress={confirmCloseOthers}
                style={({ pressed }) => [
                  styles.closeOthersButton,
                  (otherSessions.length === 0 || isBusy) && styles.closeOthersDisabled,
                  pressed && styles.pressed,
                ]}
                testID="close-other-sessions-button"
              >
                <Ionicons
                  name="hand-left-outline"
                  size={21}
                  color={otherSessions.length > 0 && !isBusy ? chatVisual.danger : chatVisual.muted}
                />
                <View style={styles.closeOthersCopy}>
                  <Text
                    style={[
                      styles.closeOthersTitle,
                      (otherSessions.length === 0 || isBusy) && styles.disabledText,
                    ]}
                  >
                    {closingOthers ? "Fermeture en cours…" : "Fermer toutes les autres sessions"}
                  </Text>
                  <Text style={styles.closeOthersSubtitle}>
                    Cet appareil restera connecté
                  </Text>
                </View>
                {closingOthers ? (
                  <Ionicons name="time-outline" size={18} color={chatVisual.muted} />
                ) : (
                  <Ionicons name="chevron-forward" size={17} color={chatVisual.muted} />
                )}
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Déconnecter le compte de cet appareil"
                accessibilityState={{ disabled: isBusy, busy: busySessionId === currentSession.id }}
                disabled={isBusy}
                onPress={() => confirmRevoke(currentSession)}
                style={({ pressed }) => [
                  styles.closeOthersButton,
                  isBusy && styles.closeOthersDisabled,
                  pressed && styles.pressed,
                ]}
                testID="revoke-current-session-button"
              >
                {busySessionId === currentSession.id ? (
                  <Ionicons name="time-outline" size={20} color={chatVisual.muted} />
                ) : (
                  <Ionicons name="log-out-outline" size={20} color={isBusy ? chatVisual.muted : chatVisual.danger} />
                )}
                <View style={styles.closeOthersCopy}>
                  <Text style={[styles.closeOthersTitle, isBusy && styles.disabledText]}>
                    {busySessionId === currentSession.id ? "Déconnexion en cours…" : "Déconnecter ce compte"}
                  </Text>
                  <Text style={styles.closeOthersSubtitle}>
                    Seul ce compte sera retiré de cet appareil
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={17} color={chatVisual.muted} />
              </Pressable>
              {otherSessions.length === 0 ? (
                <Text style={styles.noOthersHint}>Aucune autre session à fermer.</Text>
              ) : null}
            </View>
          ) : (
            <View style={styles.noticeCard}>
              <Ionicons name="information-circle-outline" size={20} color={chatVisual.brand} />
              <Text style={styles.noticeCardText}>
                Aucun appareil actuel n’est signalé dans la liste des sessions.
              </Text>
            </View>
          )}

          <View style={styles.activeHeader}>
            <Text style={styles.sectionTitle}>Autres appareils</Text>
            <View style={styles.countPill}>
              <Text style={styles.countText}>{otherSessions.length}</Text>
            </View>
          </View>

          {otherSessions.length > 0 ? (
            <View style={styles.devicesCard}>
              {otherSessions.map((session, index) => {
                const isSessionBusy = busySessionId === session.id;
                return (
                  <View
                    key={session.id}
                    style={[
                      styles.otherSession,
                      index < otherSessions.length - 1 && styles.otherSessionBorder,
                    ]}
                  >
                    <DeviceGlyph device={session.device} />
                    <View style={styles.sessionDetails}>
                      <Text style={styles.deviceName} numberOfLines={2}>
                        {session.device_name || session.device || "Appareil inconnu"}
                      </Text>
                      {session.device_name && session.device ? (
                        <Text style={styles.deviceMeta} numberOfLines={1}>
                          {session.device}
                        </Text>
                      ) : null}
                      <Text style={styles.activityLine}>
                        Dernière activité · {formatDate(session.last_seen)}
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Déconnecter le compte sur ${session.device_name || session.device || "cet appareil"}`}
                      accessibilityState={{ disabled: isBusy || closingOthers, busy: isSessionBusy }}
                      disabled={isBusy || closingOthers}
                      onPress={() => confirmRevoke(session)}
                      hitSlop={8}
                      style={({ pressed }) => [
                        styles.revokeButton,
                        (isBusy || closingOthers) && styles.disabledAction,
                        pressed && !isBusy && !closingOthers && styles.pressed,
                      ]}
                      testID={`revoke-session-${session.id}`}
                    >
                      {isSessionBusy ? (
                        <Ionicons name="time-outline" size={18} color={chatVisual.muted} />
                      ) : (
                        <Ionicons
                          name="close-circle-outline"
                          size={20}
                          color={isBusy ? chatVisual.muted : chatVisual.danger}
                        />
                      )}
                      <Text style={[styles.revokeText, isBusy && styles.disabledText]}>
                        {isSessionBusy ? "Déconnexion…" : "Déconnecter"}
                      </Text>
                    </Pressable>
                  </View>
                );
              })}
            </View>
          ) : (
            <View style={styles.emptyCard}>
              <View style={styles.emptyIcon}>
                <Ionicons name="shield-checkmark-outline" size={24} color={chatVisual.success} />
              </View>
              <View style={styles.emptyCopy}>
                <Text style={styles.emptyTitle}>Aucune autre session</Text>
                <Text style={styles.emptyDescription}>
                  Seul cet appareil a actuellement accès à votre Chat.
                </Text>
              </View>
            </View>
          )}

          <Text style={styles.privacyNote}>
            Les sessions du Chat sont séparées de votre session de compte. Seules les sessions
            encore actives apparaissent ici.
          </Text>
        </>
      ) : null}
    </ScrollView>
    <Modal
      visible={pendingConfirmation !== null}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={dismissConfirmation}
    >
      <View style={styles.modalRoot}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Fermer la confirmation"
          disabled={confirmationSubmitting}
          onPress={dismissConfirmation}
          style={styles.modalBackdrop}
          testID="confirmation-backdrop"
        />
        <View
          accessibilityViewIsModal
          style={styles.modalCard}
          testID="session-confirmation-modal"
        >
          <View style={styles.modalTopRow}>
            <View style={styles.modalIcon}>
              <Ionicons name="shield-outline" size={23} color={chatVisual.danger} />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Fermer la confirmation"
              disabled={confirmationSubmitting}
              hitSlop={8}
              onPress={dismissConfirmation}
              style={({ pressed }) => [styles.modalClose, pressed && styles.pressed]}
              testID="confirmation-close-button"
            >
              <Ionicons name="close" size={20} color={chatVisual.muted} />
            </Pressable>
          </View>
          <Text style={styles.modalTitle}>
            {pendingConfirmation?.kind === "revoke"
              ? pendingConfirmation.session.current
                ? "Déconnecter ce compte ?"
                : "Terminer cette session ?"
              : "Fermer les autres sessions ?"}
          </Text>
          <Text style={styles.modalCopy}>
            {pendingConfirmation?.kind === "revoke"
              ? pendingConfirmation.session.current
                ? "Ce compte sera retiré de cet appareil. Si d’autres comptes y sont enregistrés, l’un d’eux prendra le relais ; sinon, le Chat se fermera ici."
                : `L’accès au Chat sera fermé sur ${
                    pendingConfirmation.session.device_name ||
                    pendingConfirmation.session.device ||
                    "cet appareil"
                  }.`
              : "Tous les autres appareils seront déconnectés. Cette session restera ouverte sur cet appareil."}
          </Text>
          <View style={styles.confirmationDetail}>
            <Ionicons
              name={pendingConfirmation?.kind === "revoke" ? "phone-portrait-outline" : "laptop-outline"}
              size={18}
              color={chatVisual.muted}
            />
            <Text style={styles.confirmationDetailText}>
              {pendingConfirmation?.kind === "revoke"
                ? pendingConfirmation.session.device_name ||
                  pendingConfirmation.session.device ||
                  "Appareil inconnu"
                : `${otherSessions.length} autre${otherSessions.length === 1 ? "" : "s"} session${
                    otherSessions.length === 1 ? "" : "s"
                  }`}
            </Text>
          </View>
          {pendingConfirmation?.kind === "close-others" ? (
            <View style={styles.keepCurrentNotice}>
              <Ionicons name="checkmark-circle-outline" size={17} color={chatVisual.success} />
              <Text style={styles.keepCurrentText}>Cet appareil restera connecté.</Text>
            </View>
          ) : null}
          <View style={styles.modalActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Annuler"
              accessibilityState={{ disabled: confirmationSubmitting }}
              disabled={confirmationSubmitting}
              onPress={dismissConfirmation}
              style={({ pressed }) => [styles.cancelButton, pressed && styles.pressed]}
              testID="confirmation-cancel-button"
            >
              <Text style={styles.cancelButtonText}>Annuler</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                pendingConfirmation?.kind === "revoke"
                  ? pendingConfirmation.session.current
                    ? "Confirmer la déconnexion de ce compte"
                    : "Confirmer la fin de cette session"
                  : "Confirmer la fermeture des autres sessions"
              }
              accessibilityState={{ disabled: confirmationSubmitting, busy: confirmationSubmitting }}
              disabled={confirmationSubmitting}
              onPress={() => void executeConfirmation()}
              style={({ pressed }) => [
                styles.destructiveButton,
                confirmationSubmitting && styles.destructiveButtonBusy,
                pressed && !confirmationSubmitting && styles.pressed,
              ]}
              testID="confirmation-confirm-button"
            >
              {confirmationSubmitting ? (
                <Ionicons name="time-outline" size={17} color={chatVisual.paper} />
              ) : null}
              <Text style={styles.destructiveButtonText}>
                {confirmationSubmitting
                  ? "Fermeture…"
                  : pendingConfirmation?.kind === "revoke"
                    ? pendingConfirmation.session.current
                      ? "Déconnecter ce compte"
                      : "Terminer la session"
                    : "Fermer les autres"}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  scroll: {
    flex: 1,
    backgroundColor: chatVisual.canvas,
  },
  content: {
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 124,
  },
  introCard: {
    borderRadius: chatVisual.radiusLg,
    backgroundColor: chatVisual.paper,
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 18,
    borderWidth: 1,
    borderColor: chatVisual.border,
    alignItems: "center",
    marginBottom: 25,
  },
  qrIllustration: {
    minHeight: 74,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 13,
  },
  qrFrame: {
    width: 62,
    height: 62,
    borderRadius: 18,
    backgroundColor: chatVisual.surfaceBlue,
    borderWidth: 1,
    borderColor: chatVisual.border,
    alignItems: "center",
    justifyContent: "center",
  },
  linkLine: {
    width: 33,
    height: 1,
    backgroundColor: chatVisual.borderStrong,
    marginHorizontal: 12,
  },
  introTitle: {
    color: chatVisual.ink,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: "700",
    letterSpacing: -0.25,
    textAlign: "center",
  },
  introCopy: {
    maxWidth: 330,
    color: chatVisual.muted,
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
    marginTop: 7,
  },
  addDeviceButton: {
    minHeight: 50,
    width: "100%",
    borderRadius: 15,
    backgroundColor: chatVisual.surfaceSoft,
    borderWidth: 1,
    borderColor: chatVisual.border,
    marginTop: 16,
    paddingHorizontal: 15,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
  },
  addDeviceText: {
    color: chatVisual.muted,
    fontSize: 15,
    fontWeight: "600",
  },
  unavailableTag: {
    color: chatVisual.muted,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.25,
    backgroundColor: chatVisual.border,
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 4,
    overflow: "hidden",
  },
  sectionHeading: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  eyebrow: {
    color: chatVisual.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.05,
    marginBottom: 4,
  },
  sectionTitle: {
    color: chatVisual.ink,
    fontSize: 19,
    lineHeight: 24,
    fontWeight: "700",
    letterSpacing: -0.35,
  },
  refreshButton: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 8,
    borderRadius: 10,
  },
  refreshText: {
    color: chatVisual.brandDeep,
    fontSize: 13,
    fontWeight: "600",
  },
  currentCard: {
    padding: 16,
    borderRadius: chatVisual.radiusLg,
    backgroundColor: chatVisual.paper,
    borderWidth: 1,
    borderColor: chatVisual.border,
    marginBottom: 24,
  },
  cardHeadingRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 16,
  },
  headingMark: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: chatVisual.success,
    marginRight: 8,
  },
  cardEyebrow: {
    flex: 1,
    color: chatVisual.brandDeep,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.8,
  },
  currentPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 10,
    backgroundColor: chatVisual.sentBubble,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  onlineDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: chatVisual.success,
  },
  currentPillText: {
    color: chatVisual.success,
    fontSize: 11,
    fontWeight: "700",
  },
  sessionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  deviceGlyph: {
    width: 46,
    height: 46,
    borderRadius: 16,
    backgroundColor: chatVisual.surfaceBlue,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  sessionDetails: {
    flex: 1,
    minWidth: 0,
  },
  deviceName: {
    color: chatVisual.ink,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
  deviceMeta: {
    color: chatVisual.muted,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 2,
  },
  activityLine: {
    color: chatVisual.muted,
    fontSize: 11,
    lineHeight: 16,
    marginTop: 5,
  },
  cardDivider: {
    height: 1,
    backgroundColor: chatVisual.border,
    marginTop: 16,
    marginBottom: 4,
  },
  closeOthersButton: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingVertical: 7,
    borderRadius: 11,
  },
  closeOthersDisabled: {
    opacity: 0.65,
  },
  closeOthersCopy: {
    flex: 1,
  },
  closeOthersTitle: {
    color: chatVisual.danger,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "700",
  },
  closeOthersSubtitle: {
    color: chatVisual.muted,
    fontSize: 11,
    lineHeight: 16,
    marginTop: 1,
  },
  noOthersHint: {
    color: chatVisual.muted,
    fontSize: 12,
    marginLeft: 32,
    marginTop: -3,
    marginBottom: 3,
  },
  activeHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    marginBottom: 11,
  },
  countPill: {
    minWidth: 24,
    height: 23,
    borderRadius: 12,
    backgroundColor: chatVisual.surfaceBlue,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 7,
  },
  countText: {
    color: chatVisual.brandDeep,
    fontSize: 12,
    fontWeight: "700",
  },
  devicesCard: {
    borderRadius: chatVisual.radiusLg,
    backgroundColor: chatVisual.paper,
    borderWidth: 1,
    borderColor: chatVisual.border,
    paddingHorizontal: 15,
  },
  otherSession: {
    minHeight: 82,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingVertical: 13,
  },
  otherSessionBorder: {
    borderBottomWidth: 1,
    borderBottomColor: chatVisual.border,
  },
  revokeButton: {
    minHeight: 42,
    minWidth: 42,
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    borderRadius: 10,
    paddingHorizontal: 5,
  },
  revokeText: {
    color: chatVisual.danger,
    fontSize: 10,
    fontWeight: "700",
  },
  disabledAction: {
    opacity: 0.6,
  },
  emptyCard: {
    borderRadius: chatVisual.radiusLg,
    backgroundColor: chatVisual.paper,
    borderWidth: 1,
    borderColor: chatVisual.border,
    padding: 17,
    flexDirection: "row",
    alignItems: "center",
    gap: 13,
  },
  emptyIcon: {
    width: 44,
    height: 44,
    borderRadius: 15,
    backgroundColor: chatVisual.sentBubble,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyCopy: {
    flex: 1,
  },
  emptyTitle: {
    color: chatVisual.ink,
    fontSize: 14,
    fontWeight: "700",
  },
  emptyDescription: {
    color: chatVisual.muted,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 4,
  },
  privacyNote: {
    color: chatVisual.muted,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 15,
    marginBottom: 3,
    paddingHorizontal: 2,
  },
  noticeBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    backgroundColor: chatVisual.sentBubble,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    marginBottom: 12,
  },
  noticeText: {
    flex: 1,
    color: chatVisual.success,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    backgroundColor: chatVisual.surfaceSoft,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    marginBottom: 12,
  },
  errorText: {
    flex: 1,
    color: chatVisual.danger,
    fontSize: 13,
    lineHeight: 18,
  },
  errorCard: {
    borderRadius: chatVisual.radiusLg,
    backgroundColor: chatVisual.paper,
    borderWidth: 1,
    borderColor: chatVisual.border,
    padding: 19,
    alignItems: "center",
  },
  errorIcon: {
    width: 46,
    height: 46,
    borderRadius: 16,
    backgroundColor: chatVisual.surfaceSoft,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 10,
  },
  cardTitle: {
    color: chatVisual.ink,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "700",
    textAlign: "center",
  },
  cardCopy: {
    color: chatVisual.muted,
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
    marginTop: 5,
  },
  retryButton: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingHorizontal: 16,
    borderRadius: 12,
    backgroundColor: chatVisual.surfaceBlue,
    marginTop: 13,
  },
  retryText: {
    color: chatVisual.brandDeep,
    fontSize: 13,
    fontWeight: "700",
  },
  noticeCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 14,
    backgroundColor: chatVisual.surfaceBlue,
    borderRadius: 14,
    marginBottom: 22,
  },
  noticeCardText: {
    flex: 1,
    color: chatVisual.ink,
    fontSize: 13,
    lineHeight: 19,
  },
  loadingStack: {
    gap: 14,
  },
  skeletonCard: {
    borderRadius: chatVisual.radiusLg,
    backgroundColor: chatVisual.paper,
    borderWidth: 1,
    borderColor: chatVisual.border,
    padding: 17,
  },
  skeleton: {
    height: 10,
    borderRadius: 5,
    backgroundColor: chatVisual.surfaceSoft,
  },
  skeletonShort: {
    width: "27%",
  },
  skeletonLong: {
    width: "76%",
  },
  skeletonMedium: {
    width: "52%",
    marginTop: 9,
  },
  skeletonRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: 18,
  },
  skeletonCircle: {
    width: 46,
    height: 46,
    borderRadius: 16,
    backgroundColor: chatVisual.surfaceSoft,
  },
  skeletonCopy: {
    flex: 1,
  },
  disabledText: {
    color: chatVisual.muted,
  },
  pressed: {
    opacity: 0.72,
  },
  modalRoot: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 22,
    paddingVertical: 24,
  },
  modalBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(23, 38, 61, 0.42)",
  },
  modalCard: {
    width: "100%",
    maxWidth: 440,
    borderRadius: 24,
    backgroundColor: chatVisual.paper,
    borderWidth: 1,
    borderColor: chatVisual.border,
    padding: 22,
    shadowColor: chatVisual.ink,
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.16,
    shadowRadius: 24,
    elevation: 12,
  },
  modalTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 16,
  },
  modalIcon: {
    width: 48,
    height: 48,
    borderRadius: 16,
    backgroundColor: chatVisual.surfaceSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  modalClose: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: chatVisual.surfaceSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  modalTitle: {
    color: chatVisual.ink,
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
  modalCopy: {
    color: chatVisual.muted,
    fontSize: 14,
    lineHeight: 21,
    marginTop: 7,
  },
  confirmationDetail: {
    minHeight: 50,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: 13,
    backgroundColor: chatVisual.surfaceSoft,
    paddingHorizontal: 13,
    marginTop: 17,
  },
  confirmationDetailText: {
    flex: 1,
    color: chatVisual.ink,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  keepCurrentNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 12,
  },
  keepCurrentText: {
    flex: 1,
    color: chatVisual.success,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "600",
  },
  modalActions: {
    flexDirection: "row",
    gap: 10,
    marginTop: 22,
  },
  cancelButton: {
    minHeight: 48,
    flex: 1,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: chatVisual.borderStrong,
    backgroundColor: chatVisual.paper,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  cancelButtonText: {
    color: chatVisual.ink,
    fontSize: 14,
    fontWeight: "600",
  },
  destructiveButton: {
    minHeight: 48,
    flex: 1.25,
    borderRadius: 14,
    backgroundColor: chatVisual.danger,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingHorizontal: 12,
  },
  destructiveButtonBusy: {
    opacity: 0.8,
  },
  destructiveButtonText: {
    color: chatVisual.paper,
    fontSize: 13,
    fontWeight: "700",
    textAlign: "center",
  },
});
