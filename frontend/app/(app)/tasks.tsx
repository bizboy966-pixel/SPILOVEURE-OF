import React from "react";
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { theme } from "@/src/theme";
import { BottomNav } from "@/src/components/BottomNav";
import { useActivationGuard } from "@/src/components/ActivationGuard";
import { useI18n } from "@/src/i18n";
import { useBottomNavContentPadding } from "@/src/components/BottomNavClearance";

/**
 * TÂCHES — new v17 landing (2026-02-14).
 *
 * Activated accounts keep the full card list. Before activation, the hub
 * shows unpaid advertising and special tasks, but hides paid missions.
 * Detailed special-task listings remain behind `Voir plus`.
 *
 * No business logic is changed — cards are just new access points to the
 * existing routes.
 */
const MAIN_CARDS = [
  {
    key: "missions",
    title: "Missions rémunérées",
    subtitle: "Complétez des missions quotidiennes et recevez des gains par catégorie.",
    icon: "briefcase",
    color: "#10B981",
    bg: "#D1FAE5",
    route: "/(app)/missions",
  },
  {
    key: "ads-rewards",
    title: "Publicités rémunérées",
    subtitle: "Regardez, aimez et commentez des publicités pour gagner des FCFA.",
    icon: "megaphone",
    color: "#EC4899",
    bg: "#FCE7F3",
    route: "/(app)/ads",
  },
  {
    key: "special-tasks",
    title: "Tâches spéciales",
    subtitle: "Accédez aux tâches spéciales et aux challenges actifs du moment.",
    icon: "flash",
    color: "#7B61FF",
    bg: "#EDE9FE",
    route: "/(app)/tasks-more",
  },
];

export default function TasksScreen() {
  const { t } = useI18n();
  const bottomNavPadding = useBottomNavContentPadding();
  const router = useRouter();
  const { isPending } = useActivationGuard();
  const cards = isPending
    ? MAIN_CARDS.filter((card) => card.key !== "missions")
    : MAIN_CARDS;

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <LinearGradient colors={theme.colors.primaryGradient} style={styles.header}>
        <SafeAreaView edges={["top"]}>
          <View style={styles.headerRow}>
            <TouchableOpacity onPress={() => router.back()} style={styles.back} testID="tasks-back">
              <Ionicons name="chevron-back" size={22} color="#fff" />
            </TouchableOpacity>
            <View>
               <Text style={styles.title}>{t("tasks.title")}</Text>
               <Text style={styles.subtitle}>{t("tasks.choose_category")}</Text>
            </View>
          </View>
        </SafeAreaView>
      </LinearGradient>

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: bottomNavPadding, width: "100%", maxWidth: 760, alignSelf: "center" }} showsVerticalScrollIndicator={false}>
        {cards.map((c) => (
          <TouchableOpacity
            key={c.key}
            style={styles.card}
            onPress={() => router.push(c.route as any)}
            activeOpacity={0.85}
            testID={`tasks-card-${c.key}`}
          >
            <View style={[styles.iconWrap, { backgroundColor: c.bg }]}>
              <Ionicons name={c.icon as any} size={28} color={c.color} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>
                {isPending && c.key === "ads-rewards"
                  ? "Publicités sans rémunération"
                  : t(`tasks.${c.key === "ads-rewards" ? "ads" : c.key === "special-tasks" ? "special" : "missions"}`)}
              </Text>
              <Text style={styles.cardSub} numberOfLines={2}>
                {isPending && c.key === "ads-rewards"
                  ? "Vous pouvez aimer et commenter, sans rémunération avant l’activation."
                  : isPending && c.key === "special-tasks"
                    ? "Envoyez une capture de votre preuve; le paiement suit la validation admin."
                    : t(`tasks.${c.key === "ads-rewards" ? "ads_desc" : c.key === "special-tasks" ? "special_desc" : "missions_desc"}`)}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={22} color={theme.colors.textSecondary} />
          </TouchableOpacity>
        ))}
      </ScrollView>

      <BottomNav />
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 14, paddingBottom: 14 },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 6 },
  back: {
    width: 38, height: 38, borderRadius: 19,
    backgroundColor: "rgba(255,255,255,0.16)",
    alignItems: "center", justifyContent: "center",
  },
  title: { color: "#fff", fontSize: 20, fontWeight: "900", letterSpacing: -0.2 },
  subtitle: { color: "#A5C2FF", fontSize: 11, marginTop: 2 },

  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    padding: 16,
    borderRadius: 20,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    marginBottom: 14,
    ...theme.shadow.card,
  },
  iconWrap: {
    width: 60, height: 60, borderRadius: 20,
    alignItems: "center", justifyContent: "center",
  },
  cardTitle: {
    fontSize: 15, fontWeight: "900",
    color: theme.colors.textPrimary, letterSpacing: -0.2,
  },
  cardSub: {
    fontSize: 12, color: theme.colors.textSecondary,
    marginTop: 4, lineHeight: 18,
  },
  seeMoreBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    marginTop: 10,
    paddingVertical: 14,
    borderRadius: 16,
    backgroundColor: theme.colors.primaryBg,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  seeMoreTxt: {
    color: theme.colors.primary,
    fontWeight: "900",
    fontSize: 14,
  },
});
