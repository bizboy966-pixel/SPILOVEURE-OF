import React, { useEffect, useRef } from "react";
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { SafeAreaView } from "react-native-safe-area-context";

import { theme } from "@/src/theme";

type IconName = React.ComponentProps<typeof Ionicons>["name"];
type IllustrationKind = "produce" | "clothing" | "phones" | "motorcycle";

type MarketplacePresentationProps = {
  t: (key: string) => string;
  onBack: () => void;
  onLogin: () => void;
  onRegister: () => void;
  reduceMotion: boolean;
};

const PANELS: { kind: IllustrationKind; icon: IconName; title: string; body: string }[] = [
  {
    kind: "produce",
    icon: "leaf-outline",
    title: "landingMarketplace.panels.produce.title",
    body: "landingMarketplace.panels.produce.body",
  },
  {
    kind: "clothing",
    icon: "shirt-outline",
    title: "landingMarketplace.panels.clothing.title",
    body: "landingMarketplace.panels.clothing.body",
  },
  {
    kind: "phones",
    icon: "phone-portrait-outline",
    title: "landingMarketplace.panels.phones.title",
    body: "landingMarketplace.panels.phones.body",
  },
  {
    kind: "motorcycle",
    icon: "bicycle-outline",
    title: "landingMarketplace.panels.motorcycle.title",
    body: "landingMarketplace.panels.motorcycle.body",
  },
];

const IMAGES: Record<IllustrationKind, number> = {
  produce: require("@/assets/images/spiloveure-marketplace-produce.jpg"),
  clothing: require("@/assets/images/spiloveure-marketplace-clothing.jpg"),
  phones: require("@/assets/images/spiloveure-marketplace-phones.jpg"),
  motorcycle: require("@/assets/images/spiloveure-marketplace-motorcycle.jpg"),
};

const C = theme.colors;

function MarketplaceIllustration({
  kind,
  index,
  t,
  reduceMotion,
}: {
  kind: IllustrationKind;
  index: number;
  t: (key: string) => string;
  reduceMotion: boolean;
}) {
  const motion = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (reduceMotion) {
      motion.stopAnimation();
      motion.setValue(0);
      return;
    }

    const animation = Animated.loop(
      Animated.sequence([
        Animated.delay(index * 240),
        Animated.timing(motion, {
          toValue: 1,
          duration: 2400,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: Platform.OS !== "web",
        }),
        Animated.timing(motion, {
          toValue: 0,
          duration: 2400,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: Platform.OS !== "web",
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [index, motion, reduceMotion]);

  const scale = motion.interpolate({ inputRange: [0, 1], outputRange: [1, 1.055] });
  const translateY = motion.interpolate({ inputRange: [0, 1], outputRange: [0, -5] });
  const badgeY = motion.interpolate({ inputRange: [0, 1], outputRange: [0, -7] });

  return (
    <View
      style={styles.artboard}
      accessible
      accessibilityLabel={t(`landingMarketplace.panels.${kind}.artLabel`)}
      testID={`landing-marketplace-art-${kind}`}
    >
      <Animated.Image
        source={IMAGES[kind]}
        resizeMode="cover"
        style={[StyleSheet.absoluteFillObject, styles.artboardImage, { transform: [{ scale }, { translateY }] }]}
      />
      <LinearGradient
        pointerEvents="none"
        colors={["rgba(6,28,73,0.02)", "rgba(6,28,73,0.16)"]}
        style={StyleSheet.absoluteFillObject}
      />
      <Animated.View pointerEvents="none" style={[styles.imageBadge, { transform: [{ translateY: badgeY }] }]}>
        <Ionicons name={PANELS[index].icon} size={17} color={C.primary} />
      </Animated.View>
    </View>
  );
}

export default function MarketplacePresentation({
  t,
  onBack,
  onLogin,
  onRegister,
  reduceMotion,
}: MarketplacePresentationProps) {
  const { width } = useWindowDimensions();
  const tablet = width >= 700;
  const desktop = width >= 1040;
  const compact = width < 390;

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        bounces={!reduceMotion}
      >
        <LinearGradient
          colors={[C.primaryDark, C.primary, "#3289F0"]}
          locations={[0, 0.58, 1]}
          start={{ x: 0.02, y: 0 }}
          end={{ x: 0.95, y: 1 }}
          style={styles.hero}
        >
          <View pointerEvents="none" style={styles.heroOrb} />
          <View pointerEvents="none" style={styles.heroOrbit} />
          <View style={[styles.heroInner, desktop && styles.heroInnerWide]}>
            <View style={[styles.heroCopy, desktop && styles.heroCopyWide]}>
              <Pressable
                onPress={onBack}
                style={({ pressed }) => [styles.backButton, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel={t("landingMarketplace.back")}
                testID="landing-marketplace-back"
              >
                <Ionicons name="arrow-back" size={18} color="#FFFFFF" />
                <Text style={styles.backLabel}>{t("landingMarketplace.back")}</Text>
              </Pressable>
              <View style={styles.eyebrow}>
                <Ionicons name="storefront-outline" size={14} color={C.brandGold} />
                <Text style={styles.eyebrowText}>{t("landingMarketplace.eyebrow")}</Text>
              </View>
              <Text
                accessibilityRole="header"
                style={[styles.title, compact && styles.titleCompact, tablet && styles.titleTablet]}
              >
                {t("landingMarketplace.heading")}
              </Text>
              <View style={styles.goldRule} />
              <Text style={[styles.tagline, compact && styles.taglineCompact]}>
                {t("landingMarketplace.tagline")}
              </Text>
              <Text style={styles.heroDescription}>{t("landingMarketplace.intro")}</Text>
            </View>

            <View style={[styles.freeCard, desktop && styles.freeCardWide]}>
              <View style={styles.freeIcon}>
                <Ionicons name="gift-outline" size={23} color={C.primaryDark} />
              </View>
              <Text style={styles.freeCount}>16</Text>
              <Text style={styles.freeTitle}>{t("landingMarketplace.freeTitle")}</Text>
              <Text style={styles.freeBody}>{t("landingMarketplace.freeBody")}</Text>
            </View>
          </View>
        </LinearGradient>

        <View style={styles.content}>
          <View style={[styles.introSection, desktop && styles.introSectionWide]}>
            <View style={styles.sectionHeadingWrap}>
              <Text style={styles.kicker}>{t("landingMarketplace.why.kicker")}</Text>
              <Text accessibilityRole="header" style={[styles.sectionTitle, desktop && styles.sectionTitleLarge]}>
                {t("landingMarketplace.why.title")}
              </Text>
            </View>
            <Text style={[styles.bodyCopy, desktop && styles.bodyCopyWide]}>
              {t("landingMarketplace.why.body")}
            </Text>
          </View>

          <View style={styles.productSection}>
            <View style={styles.sectionHeadingWrap}>
              <Text style={styles.kicker}>{t("landingMarketplace.products.kicker")}</Text>
              <Text accessibilityRole="header" style={styles.sectionTitle}>
                {t("landingMarketplace.products.title")}
              </Text>
              <Text style={styles.sectionSubcopy}>{t("landingMarketplace.products.body")}</Text>
            </View>
            <View style={[styles.panelGrid, tablet && styles.panelGridWide]}>
              {PANELS.map((panel, index) => (
                <View key={panel.kind} style={[styles.panelCard, tablet && styles.panelCardWide]}>
                  <View style={styles.panelTopline}>
                    <Text style={styles.panelIndex}>{`0${index + 1}`}</Text>
                    <View style={styles.panelIndexRule} />
                    <Ionicons name={panel.icon} size={17} color={C.primary} />
                  </View>
                  <MarketplaceIllustration kind={panel.kind} index={index} t={t} reduceMotion={reduceMotion} />
                  <Text accessibilityRole="header" style={styles.panelTitle}>{t(panel.title)}</Text>
                  <Text style={styles.panelBody}>{t(panel.body)}</Text>
                </View>
              ))}
            </View>
          </View>

          <View style={[styles.howSection, tablet && styles.howSectionWide]}>
            <View style={styles.howMark}>
              <Ionicons name="storefront-outline" size={23} color={C.primary} />
            </View>
            <View style={styles.howCopy}>
              <Text accessibilityRole="header" style={styles.howTitle}>{t("landingMarketplace.how.title")}</Text>
              <Text style={styles.howBody}>{t("landingMarketplace.how.body")}</Text>
            </View>
            <View style={styles.howSteps}>
              {[
                ["images-outline", "landingMarketplace.how.step1"],
                ["people-outline", "landingMarketplace.how.step2"],
                ["chatbubble-ellipses-outline", "landingMarketplace.how.step3"],
              ].map(([icon, key]) => (
                <View key={key} style={styles.howStep}>
                  <Ionicons name={icon as IconName} size={18} color={C.primary} />
                  <Text style={styles.howStepText}>{t(key)}</Text>
                </View>
              ))}
            </View>
          </View>

          <View style={styles.closing}>
            <View style={styles.closingMark}>
              <Ionicons name="sparkles" size={17} color={C.brandGold} />
            </View>
            <Text style={styles.closingPromise}>{t("landingMarketplace.closing.promise")}</Text>
            <Text style={styles.closingCall}>{t("landingMarketplace.closing.call")}</Text>
            <View style={[styles.ctaRow, compact && styles.ctaRowCompact]}>
              <Pressable
                onPress={onLogin}
                style={({ pressed }) => [styles.buttonBase, styles.loginButton, pressed && styles.buttonPressed]}
                accessibilityRole="button"
                accessibilityLabel={t("landingMarketplace.actions.login")}
                testID="landing-marketplace-login"
              >
                <Ionicons name="person-outline" size={18} color={C.primaryDark} />
                <Text style={styles.loginButtonText}>{t("landingMarketplace.actions.login")}</Text>
              </Pressable>
              <Pressable
                onPress={onRegister}
                style={({ pressed }) => [styles.buttonBase, styles.registerButton, pressed && styles.buttonPressed]}
                accessibilityRole="button"
                accessibilityLabel={t("landingMarketplace.actions.register")}
                testID="landing-marketplace-register"
              >
                <Text style={styles.registerButtonText}>{t("landingMarketplace.actions.register")}</Text>
                <Ionicons name="arrow-forward" size={17} color={C.primaryDark} />
              </Pressable>
            </View>
            <Text style={styles.signature}>{t("landingMarketplace.signature")}</Text>
            <Text style={styles.motto}>{t("landingMarketplace.motto")}</Text>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.background },
  scroll: { flex: 1, backgroundColor: C.background },
  scrollContent: { flexGrow: 1 },
  hero: { paddingHorizontal: 22, paddingTop: 12, paddingBottom: 40, overflow: "hidden" },
  heroOrb: {
    position: "absolute",
    width: 330,
    height: 330,
    borderRadius: 180,
    top: -190,
    right: -90,
    backgroundColor: "rgba(93,174,255,0.18)",
  },
  heroOrbit: {
    position: "absolute",
    width: 540,
    height: 190,
    borderRadius: 130,
    borderWidth: 1,
    borderColor: "rgba(243,204,89,0.42)",
    right: -250,
    bottom: -105,
    transform: [{ rotate: "-18deg" }],
  },
  heroInner: { width: "100%", maxWidth: 1120, alignSelf: "center" },
  heroInnerWide: { minHeight: 405, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  heroCopy: { maxWidth: 720 },
  heroCopyWide: { flex: 1, paddingRight: 30 },
  backButton: {
    alignSelf: "flex-start",
    minHeight: 42,
    minWidth: 78,
    paddingHorizontal: 13,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: theme.radius.round,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.3)",
    backgroundColor: "rgba(5,36,112,0.28)",
  },
  backLabel: { color: "#FFFFFF", fontSize: 13, fontWeight: "700" },
  eyebrow: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: theme.radius.round,
    paddingHorizontal: 12,
    paddingVertical: 7,
    marginTop: 28,
    backgroundColor: "rgba(255,255,255,0.12)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.16)",
  },
  eyebrowText: { color: "#E9F2FF", fontSize: 10, fontWeight: "800", letterSpacing: 1.05 },
  title: { maxWidth: 690, color: "#FFFFFF", fontSize: 38, lineHeight: 44, fontWeight: "900", letterSpacing: -0.9, marginTop: 17 },
  titleCompact: { fontSize: 31, lineHeight: 36 },
  titleTablet: { fontSize: 48, lineHeight: 55 },
  goldRule: { width: 65, height: 4, borderRadius: 3, backgroundColor: C.brandGold, marginTop: 17 },
  tagline: { color: "#F5D76C", fontSize: 22, lineHeight: 29, fontWeight: "800", marginTop: 16 },
  taglineCompact: { fontSize: 18, lineHeight: 24 },
  heroDescription: { maxWidth: 650, color: "#E0ECFF", fontSize: 15, lineHeight: 24, marginTop: 12 },
  freeCard: {
    alignSelf: "center",
    alignItems: "center",
    width: "100%",
    marginTop: 25,
    padding: 18,
    borderRadius: theme.radius.xl,
    backgroundColor: "rgba(255,255,255,0.96)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.62)",
  },
  freeCardWide: { width: 228, marginTop: 0, marginRight: 28, paddingVertical: 22 },
  freeIcon: {
    width: 42,
    height: 42,
    borderRadius: theme.radius.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: C.warningBg,
  },
  freeCount: { color: C.primaryDark, fontSize: 42, lineHeight: 48, fontWeight: "900", marginTop: 5 },
  freeTitle: { color: C.textPrimary, fontSize: 17, fontWeight: "900", textAlign: "center" },
  freeBody: { maxWidth: 230, color: C.textSecondary, fontSize: 12, lineHeight: 18, textAlign: "center", marginTop: 6 },
  content: { width: "100%", maxWidth: 1120, alignSelf: "center", paddingHorizontal: 20, paddingTop: 42, paddingBottom: 38 },
  introSection: { paddingBottom: 32, borderBottomWidth: 1, borderBottomColor: C.border },
  introSectionWide: { flexDirection: "row", alignItems: "flex-end", gap: 48, paddingBottom: 39 },
  sectionHeadingWrap: { flex: 1 },
  kicker: { color: "#9D7412", fontSize: 10, letterSpacing: 1.5, fontWeight: "900", marginBottom: 9 },
  sectionTitle: { color: C.textPrimary, fontSize: 25, lineHeight: 32, letterSpacing: -0.45, fontWeight: "900" },
  sectionTitleLarge: { fontSize: 31, lineHeight: 38 },
  bodyCopy: { color: C.textSecondary, fontSize: 14, lineHeight: 23, marginTop: 12 },
  bodyCopyWide: { flex: 1, maxWidth: 505, fontSize: 15, lineHeight: 25, marginTop: 0 },
  productSection: { marginTop: 42 },
  sectionSubcopy: { color: C.textSecondary, fontSize: 13, lineHeight: 21, marginTop: 8 },
  panelGrid: { gap: 14, marginTop: 20 },
  panelGridWide: { flexDirection: "row", flexWrap: "wrap", gap: 16 },
  panelCard: {
    overflow: "hidden",
    padding: 15,
    borderRadius: theme.radius.xl,
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    shadowColor: C.primaryDark,
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.055,
    shadowRadius: 14,
    elevation: 2,
  },
  panelCardWide: { width: "48%", flexGrow: 1, flexBasis: "46%", padding: 18 },
  panelTopline: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 12 },
  panelIndex: { color: "#9D7A24", fontSize: 11, fontWeight: "900", letterSpacing: 0.6 },
  panelIndexRule: { height: 1, flex: 1, backgroundColor: C.border },
  artboard: { height: 176, borderRadius: theme.radius.md, backgroundColor: C.primaryBg, borderWidth: 1, borderColor: C.borderStrong, overflow: "hidden", position: "relative" },
  artboardImage: { width: "100%", height: "100%" },
  imageBadge: {
    position: "absolute",
    right: 11,
    bottom: 11,
    width: 36,
    height: 36,
    borderRadius: theme.radius.round,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.96)",
    borderWidth: 2,
    borderColor: C.brandGold,
    shadowColor: C.primaryDark,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.2,
    shadowRadius: 6,
    elevation: 3,
  },
  panelTitle: { color: C.textPrimary, fontSize: 16, lineHeight: 21, fontWeight: "800", marginTop: 15 },
  panelBody: { color: C.textSecondary, fontSize: 12, lineHeight: 19, marginTop: 7 },
  howSection: {
    marginTop: 34,
    padding: 18,
    borderRadius: theme.radius.xl,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 13,
    backgroundColor: C.primaryBg,
    borderWidth: 1,
    borderColor: C.borderStrong,
  },
  howSectionWide: { paddingHorizontal: 22, paddingVertical: 20 },
  howMark: { width: 45, height: 45, borderRadius: theme.radius.md, alignItems: "center", justifyContent: "center", backgroundColor: C.surface },
  howCopy: { flex: 1, minWidth: 190 },
  howTitle: { color: C.textPrimary, fontSize: 16, fontWeight: "800" },
  howBody: { color: C.textSecondary, fontSize: 12, lineHeight: 18, marginTop: 5 },
  howSteps: { width: "100%", flexDirection: "row", flexWrap: "wrap", gap: 8 },
  howStep: { flex: 1, minWidth: 160, minHeight: 40, paddingHorizontal: 10, borderRadius: theme.radius.md, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: C.surface },
  howStepText: { flex: 1, color: C.textPrimary, fontSize: 11, lineHeight: 15, fontWeight: "700" },
  closing: { alignItems: "center", paddingTop: 38, paddingBottom: 10 },
  closingMark: { width: 35, height: 35, borderRadius: theme.radius.round, alignItems: "center", justifyContent: "center", backgroundColor: C.warningBg, marginBottom: 14 },
  closingPromise: { maxWidth: 780, color: C.textPrimary, fontSize: 19, lineHeight: 29, fontWeight: "800", textAlign: "center" },
  closingCall: { maxWidth: 690, color: C.textSecondary, fontSize: 14, lineHeight: 22, textAlign: "center", marginTop: 10 },
  ctaRow: { width: "100%", maxWidth: 560, flexDirection: "row", gap: 11, marginTop: 22 },
  ctaRowCompact: { gap: 8 },
  buttonBase: { minHeight: 50, borderRadius: theme.radius.round, paddingHorizontal: 17, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 9 },
  buttonPressed: { opacity: 0.87, transform: [{ scale: 0.985 }] },
  loginButton: { flex: 1, borderWidth: 1, borderColor: C.borderStrong, backgroundColor: C.surface },
  loginButtonText: { color: C.primaryDark, fontSize: 13, fontWeight: "800" },
  registerButton: { flex: 1.2, backgroundColor: C.brandGold, borderWidth: 1, borderColor: C.brandGold },
  registerButtonText: { color: C.primaryDark, fontSize: 13, fontWeight: "900" },
  signature: { color: C.primary, fontSize: 12, fontWeight: "900", letterSpacing: 0.35, textAlign: "center", marginTop: 28 },
  motto: { color: C.textSecondary, fontSize: 10, fontWeight: "800", letterSpacing: 1.1, textAlign: "center", marginTop: 8 },
});
