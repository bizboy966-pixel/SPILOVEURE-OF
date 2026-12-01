import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Linking,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import { api } from "@/src/api";
import { theme } from "@/src/theme";
import { splitAnnouncementMessage } from "@/src/components/announcementLinks";

type Announcement = {
  id: string;
  title?: string;
  message: string;
  priority?: "normale" | "importante" | "urgente" | string;
};

type Props = {
  userId: string;
  onDone: () => void;
};

export function LoginAnnouncementPopup({ userId, onDone }: Props) {
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [linkFeedback, setLinkFeedback] = useState("");
  const doneRef = useRef(false);
  const requestRef = useRef(0);
  const onDoneRef = useRef(onDone);
  const feedbackTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  onDoneRef.current = onDone;

  useEffect(() => () => {
    if (feedbackTimeoutRef.current) clearTimeout(feedbackTimeoutRef.current);
  }, []);

  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    setCompleted(true);
    onDoneRef.current();
  }, []);

  const loadAnnouncements = useCallback(async () => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setError(false);
    try {
      const result = await api.get<Announcement[]>("/announcements");
      if (requestRef.current !== requestId) return;
      if (!Array.isArray(result)) {
        throw new Error("La liste des annonces reçue est invalide.");
      }
      setAnnouncements(result);
      setCurrentIndex(0);
      if (result.length === 0) finish();
    } catch {
      if (requestRef.current === requestId) setError(true);
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }, [finish]);

  useEffect(() => {
    void loadAnnouncements();
    return () => {
      requestRef.current += 1;
    };
  }, [userId, loadAnnouncements]);

  const acknowledge = () => {
    if (currentIndex + 1 < announcements.length) {
      setCurrentIndex((index) => index + 1);
      return;
    }
    finish();
  };

  const showLinkFeedback = (message: string) => {
    setLinkFeedback(message);
    if (feedbackTimeoutRef.current) clearTimeout(feedbackTimeoutRef.current);
    feedbackTimeoutRef.current = setTimeout(() => setLinkFeedback(""), 2500);
  };

  const openAnnouncementLink = (url: string) => {
    try {
      const parsed = new URL(url);
      if (
        (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
        !parsed.hostname
      ) {
        showLinkFeedback("Lien invalide.");
        return;
      }

      if (Platform.OS === "web" && typeof window !== "undefined") {
        window.open(parsed.href, "_blank", "noopener,noreferrer");
        return;
      }
      void Linking.openURL(parsed.href).catch(() => {
        showLinkFeedback("Impossible d’ouvrir ce lien.");
      });
    } catch {
      showLinkFeedback("Lien invalide.");
    }
  };

  const copyAnnouncementLink = async (url: string) => {
    try {
      await Clipboard.setStringAsync(url);
      showLinkFeedback("Lien copié dans le presse-papiers.");
    } catch {
      showLinkFeedback("Impossible de copier ce lien.");
    }
  };

  const announcement = announcements[currentIndex];
  const visible = !completed;
  const priority = announcement?.priority || "normale";
  const priorityBadgeStyle =
    priority === "urgente" ? styles.urgentBadge :
    priority === "importante" ? styles.importantBadge :
    styles.normalBadge;
  const priorityTextStyle =
    priority === "urgente" ? styles.urgentText :
    priority === "importante" ? styles.importantText :
    styles.normalText;
  const priorityLabel =
    priority === "urgente" ? "Urgente" :
    priority === "importante" ? "Important" :
    "Information";

  return (
    <Modal
      transparent
      animationType="fade"
      visible={visible}
      onRequestClose={() => {}}
      statusBarTranslucent
    >
      <View style={styles.backdrop} accessibilityViewIsModal>
        <View style={styles.card} testID="login-announcement-popup">
          {loading ? (
            <View style={styles.loadingState} testID="login-announcement-loading">
              <ActivityIndicator size="large" color={theme.colors.primary} />
              <Text style={styles.loadingText}>Chargement des annonces…</Text>
            </View>
          ) : error ? (
            <View style={styles.errorState} testID="login-announcement-error">
              <View style={styles.errorIcon}>
                <Ionicons name="cloud-offline-outline" size={26} color={theme.colors.danger} />
              </View>
              <Text style={styles.title}>Annonce indisponible</Text>
              <Text style={styles.errorText}>
                Impossible de charger les annonces pour le moment. Réessayez ou continuez et elles seront vérifiées à votre prochaine connexion.
              </Text>
              <TouchableOpacity
                style={styles.primaryButton}
                onPress={loadAnnouncements}
                activeOpacity={0.85}
                testID="login-announcement-retry"
                accessibilityRole="button"
              >
                <Ionicons name="refresh" size={18} color={theme.colors.textInverse} />
                <Text style={styles.primaryButtonText}>Réessayer</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.continueButton}
                onPress={finish}
                activeOpacity={0.75}
                testID="login-announcement-continue"
                accessibilityRole="button"
              >
                <Text style={styles.continueButtonText}>Continuer</Text>
              </TouchableOpacity>
            </View>
          ) : announcement ? (
            <>
              <View style={styles.header}>
                <View style={styles.headerIconSlot}>
                  <View style={styles.headerIcon}>
                    <Ionicons
                      name="megaphone-outline"
                      size={22}
                      color={theme.colors.primary}
                    />
                  </View>
                </View>
                <Text style={styles.headerLabel}>Annonce SPILOVEURE</Text>
                <View style={styles.headerCounter}>
                  {announcements.length > 1 ? (
                    <Text style={styles.counter} testID="login-announcement-counter">
                      {currentIndex + 1} / {announcements.length}
                    </Text>
                  ) : null}
                </View>
              </View>

              <View style={styles.heading}>
                <View style={[styles.priorityBadge, priorityBadgeStyle]}>
                  <Text style={[styles.priorityText, priorityTextStyle]}>{priorityLabel}</Text>
                </View>
                <Text style={styles.title} testID="login-announcement-title">
                  {announcement.title?.trim() || "Annonce"}
                </Text>
              </View>

              <ScrollView
                style={styles.messageScroll}
                contentContainerStyle={styles.messageContent}
                showsVerticalScrollIndicator
                persistentScrollbar
                testID="login-announcement-message-scroll"
              >
                <Text style={styles.message} testID="login-announcement-message">
                  {splitAnnouncementMessage(announcement.message).map((part, index) =>
                    part.type === "link" ? (
                      <Text
                        key={`announcement-link-${index}`}
                        style={styles.messageLink}
                        onPress={() => openAnnouncementLink(part.value)}
                        onLongPress={() => void copyAnnouncementLink(part.value)}
                        accessibilityRole="link"
                        accessibilityLabel={part.value}
                        accessibilityHint="Appuyez pour ouvrir ou maintenez pour copier"
                        testID={`login-announcement-link-${index}`}
                      >
                        {part.value}
                      </Text>
                    ) : (
                      <React.Fragment key={`announcement-text-${index}`}>
                        {part.value}
                      </React.Fragment>
                    ),
                  )}
                </Text>
                {linkFeedback ? (
                  <Text
                    style={styles.linkFeedback}
                    accessibilityLiveRegion="polite"
                    testID="login-announcement-link-feedback"
                  >
                    {linkFeedback}
                  </Text>
                ) : null}
              </ScrollView>

              <View style={styles.footer}>
                <TouchableOpacity
                  style={styles.primaryButton}
                  onPress={acknowledge}
                  activeOpacity={0.85}
                  testID="login-announcement-thanks"
                  accessibilityRole="button"
                  accessibilityLabel="Merci"
                >
                  <Text style={styles.primaryButtonText}>Merci</Text>
                  <Ionicons name="checkmark" size={19} color={theme.colors.textInverse} />
                </TouchableOpacity>
              </View>
            </>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(8, 13, 36, 0.68)",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 18,
    paddingVertical: 16,
  },
  card: {
    width: "100%",
    maxWidth: 480,
    maxHeight: "100%",
    minHeight: 0,
    flexDirection: "column",
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radius.xl,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: theme.colors.border,
    ...theme.shadow.lifted,
  },
  header: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  headerCounter: {
    width: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  headerIconSlot: {
    width: 40,
    alignItems: "center",
  },
  headerIcon: {
    width: 36,
    height: 36,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.primaryBg,
    alignItems: "center",
    justifyContent: "center",
  },
  headerLabel: {
    flex: 1,
    color: theme.colors.textPrimary,
    fontSize: 14,
    fontWeight: "700",
    textAlign: "center",
  },
  counter: {
    color: theme.colors.textSecondary,
    fontSize: 11,
    fontWeight: "700",
    textAlign: "center",
  },
  heading: {
    alignItems: "center",
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 6,
  },
  priorityBadge: {
    borderRadius: theme.radius.round,
    paddingHorizontal: 9,
    paddingVertical: 3,
    marginBottom: 5,
  },
  urgentBadge: { backgroundColor: theme.colors.dangerBg },
  importantBadge: { backgroundColor: theme.colors.warningBg },
  normalBadge: { backgroundColor: theme.colors.infoBg },
  urgentText: { color: theme.colors.danger },
  importantText: { color: theme.colors.warning },
  normalText: { color: theme.colors.primary },
  priorityText: { fontSize: 11, fontWeight: "700" },
  title: {
    color: theme.colors.textPrimary,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: "800",
    letterSpacing: theme.font.tightTitle,
    textAlign: "center",
  },
  messageScroll: {
    flexGrow: 1,
    flexShrink: 1,
    minHeight: 0,
    maxHeight: 440,
    marginHorizontal: 22,
    marginBottom: 10,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceMuted,
  },
  messageContent: {
    padding: 16,
  },
  message: {
    color: theme.colors.textSecondary,
    fontSize: 15,
    lineHeight: 23,
  },
  messageLink: {
    color: theme.colors.primary,
    fontWeight: "700",
    textDecorationLine: "underline",
  },
  linkFeedback: {
    color: theme.colors.primary,
    fontSize: 13,
    fontWeight: "700",
    marginTop: 10,
  },
  footer: {
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 12,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  primaryButton: {
    minHeight: 50,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 20,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.primary,
    ...theme.shadow.button,
  },
  primaryButtonText: {
    color: theme.colors.textInverse,
    fontSize: 16,
    fontWeight: "800",
  },
  loadingState: {
    minHeight: 210,
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
    padding: 24,
  },
  loadingText: {
    color: theme.colors.textSecondary,
    fontSize: 14,
    fontWeight: "600",
  },
  errorState: {
    alignItems: "center",
    padding: 22,
    gap: 12,
  },
  errorIcon: {
    width: 54,
    height: 54,
    borderRadius: theme.radius.round,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.dangerBg,
  },
  errorText: {
    color: theme.colors.textSecondary,
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
    marginBottom: 4,
  },
  continueButton: {
    minHeight: 42,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 18,
  },
  continueButtonText: {
    color: theme.colors.textSecondary,
    fontSize: 14,
    fontWeight: "700",
  },
});
