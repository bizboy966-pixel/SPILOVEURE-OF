import React, { useEffect, useRef } from "react";
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  StyleProp,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  ViewStyle,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { SafeAreaView } from "react-native-safe-area-context";

type IconName = React.ComponentProps<typeof Ionicons>["name"];

export type AdvertisingPresentationProps = {
  t: (key: string) => string;
  onBack: () => void;
  onLogin: () => void;
  onRegister: () => void;
  reduceMotion: boolean;
};

type IllustrationProps = {
  kind: "showcase" | "phone" | "world" | "visibility";
  t: (key: string) => string;
  compact: boolean;
  reduceMotion: boolean;
};

const ILLUSTRATIONS: Record<IllustrationProps["kind"], number> = {
  showcase: require("@/assets/images/spiloveure-campaign-entrepreneur.jpg"),
  phone: require("@/assets/images/spiloveure-campaign-smartphone.jpg"),
  world: require("@/assets/images/spiloveure-campaign-international.jpg"),
  visibility: require("@/assets/images/spiloveure-campaign-visibility.jpg"),
};

const ILLUSTRATION_ICONS: Record<IllustrationProps["kind"], IconName> = {
  showcase: "storefront-outline",
  phone: "phone-portrait-outline",
  world: "globe-outline",
  visibility: "trending-up-outline",
};

const PANELS: { kind: IllustrationProps["kind"]; title: string; body: string }[] = [
  { kind: "showcase", title: "landingAds.panels.showcase.title", body: "landingAds.panels.showcase.body" },
  { kind: "phone", title: "landingAds.panels.phone.title", body: "landingAds.panels.phone.body" },
  { kind: "world", title: "landingAds.panels.world.title", body: "landingAds.panels.world.body" },
  { kind: "visibility", title: "landingAds.panels.visibility.title", body: "landingAds.panels.visibility.body" },
];

function IconBadge({
  name,
  color = COLORS.blue,
  size = 18,
  style,
}: {
  name: IconName;
  color?: string;
  size?: number;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.iconBadge, style]}>
      <Ionicons name={name} size={size} color={color} />
    </View>
  );
}

function Illustration({ kind, t, compact, reduceMotion }: IllustrationProps) {
  const label = t(`landingAds.panels.${kind}.artLabel`);
  const motion = useRef(new Animated.Value(0)).current;
  const delay = PANELS.findIndex((panel) => panel.kind === kind) * 260;

  useEffect(() => {
    if (reduceMotion) {
      motion.stopAnimation();
      motion.setValue(0);
      return;
    }

    const animation = Animated.loop(
      Animated.sequence([
        Animated.delay(delay),
        Animated.timing(motion, {
          toValue: 1,
          duration: 2300,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: Platform.OS !== "web",
        }),
        Animated.timing(motion, {
          toValue: 0,
          duration: 2300,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: Platform.OS !== "web",
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [delay, motion, reduceMotion]);

  const scale = motion.interpolate({ inputRange: [0, 1], outputRange: [1, 1.055] });
  const translateY = motion.interpolate({ inputRange: [0, 1], outputRange: [0, -5] });

  return (
    <View
      style={[styles.artboard, compact && styles.artboardCompact]}
      accessible
      accessibilityLabel={label}
      testID={`landing-ads-art-${kind}`}
    >
      <Animated.Image
        source={ILLUSTRATIONS[kind]}
        resizeMode="cover"
        style={[
          StyleSheet.absoluteFillObject,
          styles.artboardImage,
          { transform: [{ scale }, { translateY }] },
        ]}
      />
      <LinearGradient
        pointerEvents="none"
        colors={["rgba(6,28,73,0.02)", "rgba(6,28,73,0.16)"]}
        style={StyleSheet.absoluteFillObject}
      />
      <Animated.View
        pointerEvents="none"
        style={[
          styles.imageIconBadge,
          { transform: [{ translateY: motion.interpolate({ inputRange: [0, 1], outputRange: [0, -7] }) }] },
        ]}
      >
        <Ionicons name={ILLUSTRATION_ICONS[kind]} size={17} color={COLORS.blue} />
      </Animated.View>
    </View>
  );
}

const COLORS = {
  blue: "#1248B8",
  deep: "#082B76",
  navy: "#112448",
  gold: "#D9AA28",
  ink: "#182744",
  muted: "#71809A",
  pale: "#F2F6FD",
  border: "#DCE6F5",
};

export default function AdvertisingPresentation({
  t,
  onBack,
  onLogin,
  onRegister,
  reduceMotion,
}: AdvertisingPresentationProps) {
  const { width } = useWindowDimensions();
  const tablet = width >= 700;
  const desktop = width >= 1040;
  const compact = width < 390;

  const actionStyle = (pressed: boolean) => [
    styles.buttonBase,
    !reduceMotion && pressed && styles.buttonPressed,
  ];

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        bounces={!reduceMotion}
      >
        <LinearGradient
          colors={["#082A78", "#1249B8", "#1A63D0"]}
          locations={[0, 0.58, 1]}
          start={{ x: 0.02, y: 0 }}
          end={{ x: 0.95, y: 1 }}
          style={styles.hero}
        >
          <View pointerEvents="none" style={styles.heroOrb} />
          <View pointerEvents="none" style={styles.heroOrbit} />
          <View style={[styles.heroInner, desktop && styles.heroInnerWide]}>
            <Pressable
              onPress={onBack}
              style={({ pressed }) => [styles.backButton, !reduceMotion && pressed && styles.buttonPressed]}
              accessibilityRole="button"
              accessibilityLabel={t("landingAds.back")}
              testID="landing-ads-back"
            >
              <Ionicons name="arrow-back" size={18} color="#FFFFFF" />
              <Text style={styles.backLabel}>{t("landingAds.back")}</Text>
            </Pressable>
            <View style={[styles.heroCopy, desktop && styles.heroCopyWide]}>
              <View style={styles.eyebrow}>
                <Ionicons name="megaphone-outline" size={14} color={COLORS.gold} />
                <Text style={styles.eyebrowText}>{t("landingAds.eyebrow")}</Text>
              </View>
              <Text accessibilityRole="header" style={[styles.title, compact && styles.titleCompact, tablet && styles.titleTablet]}>
                {t("landingAds.heading")}
              </Text>
              <View style={styles.goldRule} />
              <Text style={[styles.tagline, compact && styles.taglineCompact]}>{t("landingAds.tagline")}</Text>
              <Text style={styles.heroDescription}>{t("landingAds.intro")}</Text>
            </View>
            <View style={[styles.heroSeal, desktop && styles.heroSealWide]} accessible accessibilityLabel={t("landingAds.heroArtLabel")}>
              <View style={styles.sealRingOuter}>
                <View style={styles.sealRingInner}>
                  <Ionicons name="megaphone" size={42} color={COLORS.blue} />
                  <View style={styles.sealStar}><Ionicons name="sparkles" size={16} color="#9D7412" /></View>
                </View>
              </View>
              <View style={styles.sealOrbitDot} />
            </View>
          </View>
        </LinearGradient>

        <View style={styles.content}>
          <View style={[styles.introSection, desktop && styles.introSectionWide]}>
            <View style={styles.sectionHeadingWrap}>
              <Text style={styles.kicker}>{t("landingAds.why.kicker")}</Text>
              <Text accessibilityRole="header" style={[styles.sectionTitle, desktop && styles.sectionTitleLarge]}>{t("landingAds.why.title")}</Text>
            </View>
            <Text style={[styles.bodyCopy, desktop && styles.bodyCopyWide]}>{t("landingAds.why.body")}</Text>
          </View>

          <View style={styles.useCases}>
            <View style={styles.useCaseHeading}>
              <View style={styles.headingAccent} />
              <Text accessibilityRole="header" style={styles.useCaseTitle}>{t("landingAds.useCases.title")}</Text>
            </View>
            <View style={[styles.useCaseList, tablet && styles.useCaseListWide]}>
              {[
                ["bag-handle-outline", "landingAds.useCases.products"],
                ["storefront-outline", "landingAds.useCases.business"],
                ["globe-outline", "landingAds.useCases.platform"],
                ["people-outline", "landingAds.useCases.audience"],
              ].map(([icon, key]) => (
                <View key={key} style={[styles.useCaseItem, tablet && styles.useCaseItemWide]}>
                  <IconBadge name={icon as IconName} color={COLORS.blue} size={18} style={styles.useCaseIcon} />
                  <Text style={styles.useCaseText}>{t(key)}</Text>
                </View>
              ))}
            </View>
          </View>

          <View style={[styles.panelSection, desktop && styles.panelSectionWide]}>
            <View style={styles.sectionHeadingWrap}>
              <Text style={styles.kicker}>{t("landingAds.experience.kicker")}</Text>
              <Text accessibilityRole="header" style={styles.sectionTitle}>{t("landingAds.experience.title")}</Text>
              <Text style={styles.sectionSubcopy}>{t("landingAds.experience.subtitle")}</Text>
            </View>
            <View style={[styles.panelGrid, tablet && styles.panelGridWide]}>
              {PANELS.map((panel, index) => (
                <View key={panel.kind} style={[styles.panelCard, tablet && styles.panelCardWide]}>
                  <View style={styles.panelTopline}>
                    <Text style={styles.panelIndex}>{`0${index + 1}`}</Text>
                    <View style={styles.panelIndexRule} />
                    <Ionicons
                      name={(["storefront-outline", "phone-portrait-outline", "globe-outline", "eye-outline"] as IconName[])[index]}
                      size={17}
                      color={COLORS.blue}
                    />
                  </View>
                  <Illustration kind={panel.kind} t={t} compact={compact} reduceMotion={reduceMotion} />
                  <Text accessibilityRole="header" style={styles.panelTitle}>{t(panel.title)}</Text>
                  <Text style={styles.panelBody}>{t(panel.body)}</Text>
                </View>
              ))}
            </View>
          </View>

          <View style={[styles.offerBand, desktop && styles.offerBandWide]}>
            <View style={styles.offerMark}><Ionicons name="options-outline" size={23} color={COLORS.blue} /></View>
            <View style={styles.offerCopy}>
              <Text accessibilityRole="header" style={styles.offerTitle}>{t("landingAds.offer.title")}</Text>
              <Text style={styles.offerBody}>{t("landingAds.offer.body")}</Text>
            </View>
            <View style={styles.offerPills}>
              <View style={styles.offerPill}><Ionicons name="gift-outline" size={15} color="#8A6811" /><Text style={styles.offerPillText}>{t("landingAds.offer.free")}</Text></View>
              <View style={styles.offerPill}><Ionicons name="wallet-outline" size={15} color="#8A6811" /><Text style={styles.offerPillText}>{t("landingAds.offer.paid")}</Text></View>
            </View>
          </View>

          <View style={[styles.audienceSection, desktop && styles.audienceSectionWide]}>
            <View style={styles.audienceCopy}>
              <Text style={styles.kicker}>{t("landingAds.welcome.kicker")}</Text>
              <Text accessibilityRole="header" style={styles.sectionTitle}>{t("landingAds.welcome.title")}</Text>
              <Text style={styles.bodyCopy}>{t("landingAds.welcome.body")}</Text>
            </View>
            <View style={styles.audienceTypes}>
              {[
                "landingAds.welcome.businesses",
                "landingAds.welcome.entrepreneurs",
                "landingAds.welcome.merchants",
                "landingAds.welcome.individuals",
                "landingAds.welcome.creators",
                "landingAds.welcome.providers",
              ].map((key) => (
                <View key={key} style={styles.audienceType}>
                  <Ionicons name="checkmark-circle" size={17} color={COLORS.blue} />
                  <Text style={styles.audienceTypeText}>{t(key)}</Text>
                </View>
              ))}
            </View>
          </View>

          <View style={styles.reachSection}>
            <View style={styles.reachSectionCopy}>
              <Text style={styles.kicker}>{t("landingAds.stats.kicker")}</Text>
              <Text accessibilityRole="header" style={styles.reachTitle}>{t("landingAds.stats.title")}</Text>
              <Text style={styles.reachDescription}>{t("landingAds.stats.body")}</Text>
            </View>
            <View style={[styles.statsRow, compact && styles.statsRowCompact]}>
              <View style={styles.stat}>
                <Ionicons name="earth-outline" size={22} color={COLORS.gold} />
                <Text style={styles.statValue}>{t("landingAds.stats.countriesValue")}</Text>
                <Text style={styles.statLabel}>{t("landingAds.stats.countriesLabel")}</Text>
              </View>
              <View style={styles.statDivider} />
              <View style={styles.stat}>
                <Ionicons name="people-outline" size={22} color={COLORS.gold} />
                <Text style={styles.statValue}>{t("landingAds.stats.membersValue")}</Text>
                <Text style={styles.statLabel}>{t("landingAds.stats.membersLabel")}</Text>
              </View>
            </View>
            <Text style={styles.statsFootnote}>{t("landingAds.stats.note")}</Text>
          </View>

          <View style={styles.closing}>
            <View style={styles.closingMark}><Ionicons name="sparkles" size={17} color={COLORS.gold} /></View>
            <Text style={styles.closingPromise}>{t("landingAds.closing.promise")}</Text>
            <Text style={styles.closingCall}>{t("landingAds.closing.call")}</Text>
            <View style={styles.ctaRow}>
              <Pressable
                onPress={onLogin}
                style={({ pressed }) => [actionStyle(pressed), styles.loginButton]}
                accessibilityRole="button"
                accessibilityLabel={t("landingAds.actions.login")}
                testID="landing-ads-login"
              >
                <Ionicons name="person-outline" size={18} color={COLORS.deep} />
                <Text style={styles.loginButtonText}>{t("landingAds.actions.login")}</Text>
              </Pressable>
              <Pressable
                onPress={onRegister}
                style={({ pressed }) => [actionStyle(pressed), styles.registerButton]}
                accessibilityRole="button"
                accessibilityLabel={t("landingAds.actions.register")}
                testID="landing-ads-register"
              >
                <Text style={styles.registerButtonText}>{t("landingAds.actions.register")}</Text>
                <Ionicons name="arrow-forward" size={17} color={COLORS.navy} />
              </Pressable>
            </View>
            <Text style={styles.signature}>{t("landingAds.signature")}</Text>
            <Text style={styles.motto}>{t("landingAds.motto")}</Text>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.pale },
  scroll: { flex: 1, backgroundColor: COLORS.pale },
  scrollContent: { flexGrow: 1 },
  hero: { minHeight: 350, paddingHorizontal: 22, paddingTop: 12, paddingBottom: 40, overflow: "hidden" },
  heroOrb: { position: "absolute", width: 330, height: 330, borderRadius: 180, top: -190, right: -90, backgroundColor: "rgba(93,174,255,0.18)" },
  heroOrbit: { position: "absolute", width: 540, height: 190, borderRadius: 130, borderWidth: 1, borderColor: "rgba(243,204,89,0.42)", right: -250, bottom: -105, transform: [{ rotate: "-18deg" }] },
  heroInner: { width: "100%", maxWidth: 1180, alignSelf: "center" },
  heroInnerWide: { minHeight: 376, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  backButton: { alignSelf: "flex-start", minHeight: 42, minWidth: 78, paddingHorizontal: 13, flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 24, borderWidth: 1, borderColor: "rgba(255,255,255,0.3)", backgroundColor: "rgba(5,36,112,0.28)" },
  backLabel: { color: "#FFFFFF", fontSize: 13, fontWeight: "700" },
  heroCopy: { maxWidth: 700, marginTop: 34 },
  heroCopyWide: { flex: 1, marginTop: 0, paddingRight: 24 },
  eyebrow: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 18, paddingHorizontal: 12, paddingVertical: 7, backgroundColor: "rgba(255,255,255,0.12)", borderWidth: 1, borderColor: "rgba(255,255,255,0.16)" },
  eyebrowText: { color: "#E9F2FF", fontSize: 10, fontWeight: "800", letterSpacing: 1.05 },
  title: { maxWidth: 670, color: "#FFFFFF", fontSize: 38, lineHeight: 44, fontWeight: "900", letterSpacing: -0.9, marginTop: 17 },
  titleCompact: { fontSize: 31, lineHeight: 36 },
  titleTablet: { fontSize: 48, lineHeight: 55 },
  goldRule: { width: 65, height: 4, borderRadius: 3, backgroundColor: COLORS.gold, marginTop: 17 },
  tagline: { color: "#F5D76C", fontSize: 22, lineHeight: 29, fontWeight: "800", marginTop: 16 },
  taglineCompact: { fontSize: 18, lineHeight: 24 },
  heroDescription: { maxWidth: 650, color: "#E0ECFF", fontSize: 15, lineHeight: 24, marginTop: 12 },
  heroSeal: { width: 174, height: 174, alignSelf: "center", marginTop: 27, alignItems: "center", justifyContent: "center" },
  heroSealWide: { width: 245, height: 245, marginTop: 18, marginRight: 46 },
  sealRingOuter: { width: "100%", height: "100%", borderRadius: 130, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "rgba(240,202,86,0.62)", backgroundColor: "rgba(255,255,255,0.045)" },
  sealRingInner: { width: "70%", height: "70%", borderRadius: 100, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "rgba(255,255,255,0.4)", backgroundColor: "#F8FBFF" },
  sealStar: { position: "absolute", top: 16, right: 18, width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center", backgroundColor: "#F8E9B8" },
  sealOrbitDot: { position: "absolute", width: 14, height: 14, borderRadius: 7, right: 11, top: 29, backgroundColor: COLORS.gold, borderWidth: 3, borderColor: "#164BB3" },
  content: { width: "100%", maxWidth: 1120, alignSelf: "center", paddingHorizontal: 20, paddingTop: 42, paddingBottom: 38 },
  introSection: { paddingBottom: 32, borderBottomWidth: 1, borderBottomColor: COLORS.border },
  introSectionWide: { flexDirection: "row", alignItems: "flex-end", gap: 48, paddingBottom: 39 },
  sectionHeadingWrap: { flex: 1 },
  kicker: { color: "#A27A16", fontSize: 10, letterSpacing: 1.5, fontWeight: "900", marginBottom: 9 },
  sectionTitle: { color: COLORS.ink, fontSize: 25, lineHeight: 32, letterSpacing: -0.45, fontWeight: "900" },
  sectionTitleLarge: { fontSize: 31, lineHeight: 38 },
  bodyCopy: { color: "#5D6C86", fontSize: 14, lineHeight: 23, marginTop: 12 },
  bodyCopyWide: { flex: 1, maxWidth: 505, fontSize: 15, lineHeight: 25, marginTop: 0 },
  useCases: { marginTop: 28, padding: 18, borderRadius: 19, backgroundColor: "#E8F0FC", borderWidth: 1, borderColor: "#D8E5F7" },
  useCaseHeading: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 15 },
  headingAccent: { width: 4, height: 21, borderRadius: 3, backgroundColor: COLORS.gold },
  useCaseTitle: { color: COLORS.ink, fontSize: 16, fontWeight: "800" },
  useCaseList: { gap: 12 },
  useCaseListWide: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  useCaseItem: { minHeight: 49, flexDirection: "row", alignItems: "center", gap: 11, padding: 10, borderRadius: 13, backgroundColor: "rgba(255,255,255,0.8)" },
  useCaseItemWide: { flexBasis: "48%", flexGrow: 1 },
  iconBadge: { width: 38, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: "#EAF1FD", borderWidth: 1, borderColor: "#DAE5F7" },
  useCaseIcon: { width: 34, height: 34, borderRadius: 11, backgroundColor: "#F0F5FE" },
  useCaseText: { flex: 1, color: "#354560", fontSize: 13, lineHeight: 19, fontWeight: "600" },
  panelSection: { marginTop: 42 },
  panelSectionWide: { marginTop: 52 },
  sectionSubcopy: { color: COLORS.muted, fontSize: 13, lineHeight: 21, marginTop: 8 },
  panelGrid: { gap: 14, marginTop: 20 },
  panelGridWide: { flexDirection: "row", flexWrap: "wrap", gap: 16 },
  panelCard: { overflow: "hidden", padding: 15, borderRadius: 20, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: COLORS.border, shadowColor: "#17396F", shadowOffset: { width: 0, height: 5 }, shadowOpacity: 0.055, shadowRadius: 14, elevation: 2 },
  panelCardWide: { width: "48%", flexGrow: 1, flexBasis: "46%", padding: 18 },
  panelTopline: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 12 },
  panelIndex: { color: "#9D7A24", fontSize: 11, fontWeight: "900", letterSpacing: 0.6 },
  panelIndexRule: { height: 1, flex: 1, backgroundColor: "#E8EDF5" },
  artboard: { height: 176, borderRadius: 15, backgroundColor: "#E8F0FC", borderWidth: 1, borderColor: "#D5E2F4", overflow: "hidden", position: "relative" },
  artboardCompact: { height: 154 },
  artboardImage: { width: "100%", height: "100%" },
  imageIconBadge: { position: "absolute", right: 11, bottom: 11, width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.96)", borderWidth: 2, borderColor: "#E7C65E", shadowColor: "#0B2B69", shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.2, shadowRadius: 6, elevation: 3 },
  panelTitle: { color: COLORS.ink, fontSize: 16, lineHeight: 21, fontWeight: "800", marginTop: 15 },
  panelBody: { color: COLORS.muted, fontSize: 12, lineHeight: 19, marginTop: 7 },
  offerBand: { marginTop: 34, padding: 18, borderRadius: 20, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 13, backgroundColor: "#FFF9E9", borderWidth: 1, borderColor: "#F1E3B7" },
  offerBandWide: { paddingHorizontal: 22, paddingVertical: 20 },
  offerMark: { width: 45, height: 45, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: "#F6E8BC" },
  offerCopy: { flex: 1, minWidth: 190 },
  offerTitle: { color: COLORS.ink, fontSize: 16, fontWeight: "800" },
  offerBody: { color: "#65728A", fontSize: 12, lineHeight: 18, marginTop: 5 },
  offerPills: { flexDirection: "row", flexWrap: "wrap", gap: 8, width: "100%" },
  offerPill: { minHeight: 32, paddingHorizontal: 10, flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 17, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: "#EBDDAD" },
  offerPillText: { color: "#57491F", fontSize: 11, fontWeight: "700" },
  audienceSection: { marginTop: 43, gap: 18 },
  audienceSectionWide: { flexDirection: "row", alignItems: "center", gap: 38, marginTop: 50 },
  audienceCopy: { flex: 1 },
  audienceTypes: { flexDirection: "row", flexWrap: "wrap", gap: 9 },
  audienceType: { minHeight: 39, flexBasis: "48%", flexGrow: 1, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, borderRadius: 12, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: COLORS.border },
  audienceTypeText: { flex: 1, color: "#394966", fontSize: 12, fontWeight: "700" },
  reachSection: { marginTop: 43, padding: 22, borderRadius: 22, backgroundColor: COLORS.deep, overflow: "hidden", borderWidth: 1, borderColor: "#254D9E" },
  reachSectionCopy: { maxWidth: 640 },
  reachTitle: { color: "#FFFFFF", fontSize: 25, lineHeight: 31, fontWeight: "900" },
  reachDescription: { color: "#D8E5FF", fontSize: 13, lineHeight: 21, marginTop: 8 },
  statsRow: { flexDirection: "row", alignItems: "center", marginTop: 23, paddingVertical: 17, borderTopWidth: 1, borderBottomWidth: 1, borderColor: "rgba(219,234,255,0.19)" },
  statsRowCompact: { paddingVertical: 14 },
  stat: { flex: 1, alignItems: "center", gap: 5 },
  statValue: { color: "#FFFFFF", fontSize: 28, lineHeight: 33, fontWeight: "900", letterSpacing: -0.6 },
  statLabel: { color: "#D5E3FF", fontSize: 11, textAlign: "center", fontWeight: "700" },
  statDivider: { width: 1, height: 62, backgroundColor: "rgba(219,234,255,0.24)" },
  statsFootnote: { color: "#B6CBF2", fontSize: 10, lineHeight: 15, marginTop: 10, textAlign: "center" },
  closing: { alignItems: "center", paddingTop: 38, paddingBottom: 10 },
  closingMark: { width: 35, height: 35, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: "#F8EDC9", marginBottom: 14 },
  closingPromise: { maxWidth: 780, color: COLORS.ink, fontSize: 19, lineHeight: 29, fontWeight: "800", textAlign: "center" },
  closingCall: { maxWidth: 690, color: "#5F6E87", fontSize: 14, lineHeight: 22, textAlign: "center", marginTop: 10 },
  ctaRow: { width: "100%", maxWidth: 560, flexDirection: "row", gap: 11, marginTop: 22 },
  buttonBase: { minHeight: 50, borderRadius: 26, paddingHorizontal: 17, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 9 },
  buttonPressed: { opacity: 0.87, transform: [{ scale: 0.985 }] },
  loginButton: { flex: 1, borderWidth: 1, borderColor: "#CFDAEB", backgroundColor: "#FFFFFF" },
  loginButtonText: { color: COLORS.deep, fontSize: 13, fontWeight: "800" },
  registerButton: { flex: 1.2, backgroundColor: "#F1CC55", borderWidth: 1, borderColor: "#E2B932" },
  registerButtonText: { color: COLORS.navy, fontSize: 13, fontWeight: "900" },
  signature: { color: COLORS.blue, fontSize: 12, fontWeight: "900", letterSpacing: 0.35, textAlign: "center", marginTop: 28 },
  motto: { color: "#77839A", fontSize: 10, fontWeight: "800", letterSpacing: 1.1, textAlign: "center", marginTop: 8 },
});
