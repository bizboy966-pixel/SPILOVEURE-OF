import React from "react";
import { SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { theme } from "../../src/theme";
import { useI18n } from "@/src/i18n";
import { FeatureGuard } from "@/src/components/FeatureGuard";

function AdvertisingScreenInner() {
  const router = useRouter();
  const { t } = useI18n();
  const options = [
    {
      key: "video",
      icon: "videocam-outline",
      title: t("ad_campaign.video_title"),
      sub: t("ad_campaign.video_description"),
    },
    {
      key: "poster",
      icon: "image-outline",
      title: t("ad_campaign.poster_title"),
      sub: t("ad_campaign.poster_description"),
    },
    {
      key: "special-task",
      icon: "clipboard-outline",
      title: t("ad_campaign.task_title"),
      sub: t("ad_campaign.task_description"),
    },
  ] as const;

  const onPress = (key: (typeof options)[number]["key"]) => {
    switch (key) {
      case "video":
        router.push("/(app)/ad-create" as any);
        break;
      case "poster":
        router.push("/(app)/ad-create?type=poster" as any);
        break;
      case "special-task":
        router.push("/(app)/special-task-create" as any);
        break;
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn} testID="adv-back">
          <Ionicons name="arrow-back" size={22} color="#fff" />
        </TouchableOpacity>
        <View style={styles.headerTitle}>
          <View style={styles.headerIcon}>
            <Ionicons name="megaphone-outline" size={19} color="#fff" />
          </View>
          <Text style={styles.title}>{t("ad_campaign.title")}</Text>
        </View>
      </View>
      <ScrollView contentContainerStyle={styles.list} showsVerticalScrollIndicator={false}>
        <View style={styles.introCard}>
          <View style={styles.introIcon}>
            <Ionicons name="trending-up-outline" size={21} color={theme.colors.primary} />
          </View>
          <View style={styles.introCopy}>
            <Text style={styles.introEyebrow}>{t("ad_campaign.eyebrow")}</Text>
            <Text style={styles.introTitle}>{t("ad_campaign.intro_title")}</Text>
            <Text style={styles.introBody}>{t("ad_campaign.intro_body")}</Text>
          </View>
        </View>

        <View style={styles.sectionHeading}>
          <Text style={styles.sectionTitle}>{t("ad_campaign.choose_format")}</Text>
          <View style={styles.countBadge}>
            <Text style={styles.countBadgeText}>{t("ad_campaign.format_count")}</Text>
          </View>
        </View>

        {options.map((o) => (
          <TouchableOpacity
            key={o.key}
            style={styles.card}
            onPress={() => onPress(o.key)}
            activeOpacity={0.78}
            testID={`adv-option-${o.key}`}
            accessibilityRole="button"
            accessibilityLabel={o.title}
          >
            <View style={styles.iconBox}>
              <Ionicons name={o.icon} size={23} color={theme.colors.primary} />
            </View>
            <View style={styles.cardCopy}>
              <Text style={styles.cardTitle}>{o.title}</Text>
              <Text style={styles.cardSub}>{o.sub}</Text>
            </View>
            <Ionicons name="chevron-forward" size={19} color={theme.colors.textMuted} />
          </TouchableOpacity>
        ))}
        <TouchableOpacity
          style={styles.historyLink}
          onPress={() => router.push("/(app)/campaign-history" as any)}
          activeOpacity={0.8}
          testID="adv-campaign-history"
        >
          <View style={styles.historyIcon}>
            <Ionicons name="time-outline" size={18} color={theme.colors.primary} />
          </View>
          <Text style={styles.historyText}>Voir mes campagnes lancées</Text>
          <Ionicons name="chevron-forward" size={18} color={theme.colors.textMuted} />
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.colors.background },
  header: {
    flexDirection: "row", alignItems: "center", gap: 12,
    paddingHorizontal: 16, paddingTop: 12, paddingBottom: 14,
    backgroundColor: theme.colors.primary,
  },
  backBtn: {
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.16)",
    alignItems: "center", justifyContent: "center",
  },
  headerTitle: { flex: 1, flexDirection: "row", alignItems: "center", gap: 11 },
  headerIcon: {
    width: 34, height: 34, borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.16)",
    alignItems: "center", justifyContent: "center",
  },
  title: { color: "#fff", fontWeight: "800", fontSize: 19, letterSpacing: -0.3 },
  list: { padding: 18, gap: 14, paddingBottom: 28 },
  introCard: {
    flexDirection: "row", alignItems: "flex-start", gap: 13,
    padding: 17, borderRadius: 20,
    backgroundColor: theme.colors.surface,
    borderWidth: 1, borderColor: theme.colors.border,
    ...theme.shadow.card,
  },
  introIcon: {
    width: 42, height: 42, borderRadius: 14,
    backgroundColor: theme.colors.primaryBg,
    alignItems: "center", justifyContent: "center",
  },
  introCopy: { flex: 1 },
  introEyebrow: {
    color: theme.colors.primary, fontSize: 10, fontWeight: "800",
    letterSpacing: 0.7, textTransform: "uppercase", marginBottom: 4,
  },
  introTitle: { color: theme.colors.textPrimary, fontSize: 16, fontWeight: "800", letterSpacing: -0.2 },
  introBody: { color: theme.colors.textSecondary, fontSize: 12, lineHeight: 18, marginTop: 5 },
  sectionHeading: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    marginTop: 3, marginBottom: 1,
  },
  sectionTitle: { color: theme.colors.textPrimary, fontSize: 14, fontWeight: "800" },
  countBadge: {
    paddingHorizontal: 9, paddingVertical: 5, borderRadius: 999,
    backgroundColor: theme.colors.primaryBg,
  },
  countBadgeText: { color: theme.colors.primary, fontSize: 10, fontWeight: "800", letterSpacing: 0.25 },
  card: {
    flexDirection: "row", alignItems: "center", gap: 14,
    padding: 16, borderRadius: 20,
    backgroundColor: theme.colors.surface,
    borderWidth: 1, borderColor: theme.colors.border,
    ...theme.shadow.card,
  },
  iconBox: {
    width: 50, height: 50, borderRadius: 16,
    backgroundColor: theme.colors.primaryBg,
    alignItems: "center", justifyContent: "center",
  },
  cardCopy: { flex: 1 },
  cardTitle: { color: theme.colors.textPrimary, fontWeight: "800", fontSize: 14, lineHeight: 19 },
  cardSub: { color: theme.colors.textSecondary, fontSize: 12, lineHeight: 18, marginTop: 5 },
  historyLink: {
    minHeight: 54, flexDirection: "row", alignItems: "center", gap: 10,
    backgroundColor: theme.colors.primaryBg, borderRadius: 16, paddingHorizontal: 13,
  },
  historyIcon: {
    width: 31, height: 31, borderRadius: 10, backgroundColor: "#fff",
    alignItems: "center", justifyContent: "center",
  },
  historyText: { flex: 1, color: theme.colors.primaryDark, fontSize: 13, fontWeight: "800" },
});

export default function AdvertisingScreen() {
  const { t } = useI18n();
  return (
    <FeatureGuard featureKey="ads" title={t("ad_campaign.disabled_title")}>
      <AdvertisingScreenInner />
    </FeatureGuard>
  );
}
