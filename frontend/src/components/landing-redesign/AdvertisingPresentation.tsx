import React from "react";
import {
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

function Illustration({ kind, t, compact }: IllustrationProps) {
  const label = t(`landingAds.panels.${kind}.artLabel`);

  if (kind === "showcase") {
    return (
      <View style={[styles.artboard, compact && styles.artboardCompact]} accessible accessibilityLabel={label}>
        <View style={styles.showcaseTop}>
          <View style={styles.shopMark}><Ionicons name="storefront-outline" size={17} color={COLORS.blue} /></View>
          <View style={styles.artLines}><View style={styles.artLineLong} /><View style={styles.artLineShort} /></View>
          <Ionicons name="ellipsis-horizontal" size={16} color={COLORS.muted} />
        </View>
        <View style={styles.productRow}>
          <View style={[styles.productTile, styles.productTileBlue]}>
            <Ionicons name="laptop-outline" size={25} color={COLORS.blue} />
            <View style={styles.productBase} />
          </View>
          <View style={[styles.productTile, styles.productTileGold]}>
            <Ionicons name="cube-outline" size={25} color="#A77A08" />
            <View style={styles.productBaseGold} />
          </View>
          <View style={[styles.productTile, styles.productTileLavender]}>
            <Ionicons name="watch-outline" size={25} color="#5B65A8" />
            <View style={styles.productBaseLavender} />
          </View>
        </View>
        <View style={styles.showcaseCaption}>
          <View style={styles.artLineShort} />
          <View style={styles.miniAction}><Ionicons name="arrow-forward" size={12} color="#FFFFFF" /></View>
        </View>
        <View style={styles.artSpark}><Ionicons name="sparkles" size={15} color={COLORS.gold} /></View>
      </View>
    );
  }

  if (kind === "phone") {
    return (
      <View style={[styles.artboard, styles.phoneArtboard, compact && styles.artboardCompact]} accessible accessibilityLabel={label}>
        <View style={styles.phoneShell}>
          <View style={styles.phoneScreen}>
            <View style={styles.phoneTopbar}><View style={styles.phoneDot} /><View style={styles.phoneTopline} /><Ionicons name="ellipsis-horizontal" size={11} color={COLORS.muted} /></View>
            <View style={styles.adPreview}>
              <LinearGradient colors={["#DDEBFF", "#F3F7FF"]} style={styles.adVisual}>
                <View style={styles.adSun} />
                <Ionicons name="headset-outline" size={32} color={COLORS.blue} />
              </LinearGradient>
              <View style={styles.adCopy}>
                <View style={styles.adCopyLong} />
                <View style={styles.adCopyShort} />
                <View style={styles.adButton}><View style={styles.adButtonTextLine} /></View>
              </View>
            </View>
            <View style={styles.phoneNav}>
              <Ionicons name="home-outline" size={12} color={COLORS.blue} />
              <Ionicons name="search-outline" size={12} color="#93A0B6" />
              <Ionicons name="heart-outline" size={12} color="#93A0B6" />
              <Ionicons name="person-outline" size={12} color="#93A0B6" />
            </View>
          </View>
          <View style={styles.phoneSpeaker} />
        </View>
        <View style={styles.notificationCard}>
          <IconBadge name="megaphone-outline" color={COLORS.blue} size={14} style={styles.notificationIcon} />
          <View style={styles.artLines}><View style={styles.notificationLine} /><View style={styles.notificationLineShort} /></View>
        </View>
      </View>
    );
  }

  if (kind === "world") {
    return (
      <View style={[styles.artboard, styles.worldArtboard, compact && styles.artboardCompact]} accessible accessibilityLabel={label}>
        <View style={styles.worldCircle}>
          <Ionicons name="globe-outline" size={92} color="#1C55C7" />
          <View style={[styles.audienceDot, styles.dotOne]}><Ionicons name="person" size={12} color="#FFFFFF" /></View>
          <View style={[styles.audienceDot, styles.dotTwo]}><Ionicons name="person" size={12} color="#FFFFFF" /></View>
          <View style={[styles.audienceDot, styles.dotThree]}><Ionicons name="person" size={12} color="#FFFFFF" /></View>
          <View style={[styles.audienceDot, styles.dotFour]}><Ionicons name="person" size={12} color="#FFFFFF" /></View>
          <View style={styles.orbit} />
        </View>
        <View style={styles.countryTag}><Ionicons name="location-outline" size={13} color={COLORS.blue} /><Text style={styles.countryTagText}>{t("landingAds.stats.countriesValue")}</Text></View>
        <View style={styles.worldSpark}><Ionicons name="sparkles" size={16} color={COLORS.gold} /></View>
      </View>
    );
  }

  return (
    <View style={[styles.artboard, styles.visibilityArtboard, compact && styles.artboardCompact]} accessible accessibilityLabel={label}>
      <View style={styles.visibilityGraph}>
        <View style={styles.graphLabelRow}><View style={styles.graphLabel} /><View style={styles.graphLabelShort} /></View>
        <View style={styles.graphBody}>
          <View style={styles.graphBarOne} />
          <View style={styles.graphBarTwo} />
          <View style={styles.graphBarThree} />
          <View style={styles.graphBarFour} />
          <View style={styles.graphTrend}><Ionicons name="trending-up" size={27} color={COLORS.blue} /></View>
        </View>
        <View style={styles.graphFooter}><View style={styles.graphFooterLine} /><View style={styles.graphFooterLine} /><View style={styles.graphFooterLine} /><View style={styles.graphFooterLine} /></View>
      </View>
      <View style={styles.reachBadge}><Ionicons name="eye-outline" size={17} color={COLORS.blue} /><Text style={styles.reachBadgeText}>{t("landingAds.panels.visibility.badge")}</Text></View>
      <View style={styles.visibilitySpark}><Ionicons name="sparkles" size={16} color={COLORS.gold} /></View>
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
                  <Illustration kind={panel.kind} t={t} compact={compact} />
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
  artboard: { height: 158, borderRadius: 15, backgroundColor: "#F1F6FE", borderWidth: 1, borderColor: "#E3ECFA", overflow: "hidden", padding: 15, justifyContent: "center", position: "relative" },
  artboardCompact: { height: 140 },
  showcaseTop: { flexDirection: "row", alignItems: "center", gap: 9, marginBottom: 13 },
  shopMark: { width: 31, height: 31, alignItems: "center", justifyContent: "center", backgroundColor: "#DCE9FC", borderRadius: 10 },
  artLines: { flex: 1, gap: 5 },
  artLineLong: { width: "68%", height: 5, borderRadius: 3, backgroundColor: "#C2D2E9" },
  artLineShort: { width: 44, height: 4, borderRadius: 3, backgroundColor: "#D4DFEE" },
  productRow: { flexDirection: "row", gap: 8 },
  productTile: { flex: 1, height: 66, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  productTileBlue: { backgroundColor: "#DEEAFE" },
  productTileGold: { backgroundColor: "#F8EECF" },
  productTileLavender: { backgroundColor: "#E7E9F8" },
  productBase: { width: 28, height: 3, marginTop: 3, borderRadius: 3, backgroundColor: "#7A9DD5" },
  productBaseGold: { width: 21, height: 4, marginTop: 3, borderRadius: 4, backgroundColor: "#E4C76F" },
  productBaseLavender: { width: 22, height: 4, marginTop: 3, borderRadius: 4, backgroundColor: "#A6ACD8" },
  showcaseCaption: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 11 },
  miniAction: { width: 25, height: 20, borderRadius: 7, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.blue },
  artSpark: { position: "absolute", right: 17, top: 19 },
  phoneArtboard: { alignItems: "center", backgroundColor: "#EFF4FC" },
  phoneShell: { width: 84, height: 133, padding: 5, borderRadius: 17, borderWidth: 2, borderColor: "#A6B9D8", backgroundColor: "#1B2C4B", shadowColor: "#183968", shadowOffset: { width: 0, height: 5 }, shadowOpacity: 0.18, shadowRadius: 6, elevation: 3 },
  phoneScreen: { flex: 1, overflow: "hidden", borderRadius: 12, backgroundColor: "#FFFFFF" },
  phoneTopbar: { height: 18, paddingHorizontal: 5, flexDirection: "row", alignItems: "center", gap: 4 },
  phoneDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: COLORS.gold },
  phoneTopline: { flex: 1, height: 3, borderRadius: 3, backgroundColor: "#DEE5F0" },
  adPreview: { marginHorizontal: 5, borderRadius: 7, overflow: "hidden", borderWidth: 1, borderColor: "#E4EBF5" },
  adVisual: { height: 47, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  adSun: { position: "absolute", width: 32, height: 32, borderRadius: 16, right: 12, top: 4, backgroundColor: "#F5D978", opacity: 0.65 },
  adCopy: { padding: 5, gap: 4 },
  adCopyLong: { width: "80%", height: 4, borderRadius: 3, backgroundColor: "#72809A" },
  adCopyShort: { width: "55%", height: 3, borderRadius: 3, backgroundColor: "#D1D9E6" },
  adButton: { width: 33, height: 9, marginTop: 2, borderRadius: 5, backgroundColor: COLORS.blue, justifyContent: "center", paddingHorizontal: 5 },
  adButtonTextLine: { width: 20, height: 2, backgroundColor: "#FFFFFF", borderRadius: 2 },
  phoneNav: { flexDirection: "row", justifyContent: "space-around", marginTop: "auto", paddingVertical: 5, borderTopWidth: 1, borderColor: "#EDF1F7" },
  phoneSpeaker: { position: "absolute", width: 19, height: 2, borderRadius: 2, backgroundColor: "#71829E", top: 3, alignSelf: "center" },
  notificationCard: { position: "absolute", bottom: 15, right: "8%", width: 105, minHeight: 43, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 7, borderRadius: 11, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: "#DFE8F5", shadowColor: "#183968", shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.13, shadowRadius: 7, elevation: 3 },
  notificationIcon: { width: 28, height: 28, borderRadius: 9 },
  notificationLine: { width: 43, height: 4, borderRadius: 3, backgroundColor: "#AAB8CE" },
  notificationLineShort: { width: 29, height: 3, borderRadius: 3, backgroundColor: "#D5DDE9" },
  worldArtboard: { alignItems: "center", justifyContent: "center" },
  worldCircle: { width: 128, height: 128, borderRadius: 70, alignItems: "center", justifyContent: "center", backgroundColor: "#E3EDFC", borderWidth: 1, borderColor: "#D2E1F7" },
  orbit: { position: "absolute", width: 154, height: 71, borderRadius: 45, borderWidth: 1, borderColor: "#9AB7E5", transform: [{ rotate: "-23deg" }] },
  audienceDot: { position: "absolute", width: 23, height: 23, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.blue, borderWidth: 2, borderColor: "#FFFFFF" },
  dotOne: { top: 9, left: 28 },
  dotTwo: { top: 26, right: 8, backgroundColor: "#C79621" },
  dotThree: { bottom: 9, left: 50, backgroundColor: "#4C72C5" },
  dotFour: { top: 55, left: 4, backgroundColor: "#304D8B" },
  countryTag: { position: "absolute", right: "8%", bottom: 17, minHeight: 31, paddingHorizontal: 9, flexDirection: "row", alignItems: "center", gap: 5, borderRadius: 16, borderWidth: 1, borderColor: "#DCE6F5", backgroundColor: "#FFFFFF" },
  countryTagText: { color: COLORS.ink, fontSize: 10, fontWeight: "900" },
  worldSpark: { position: "absolute", top: 21, right: "18%" },
  visibilityArtboard: { alignItems: "center", justifyContent: "center" },
  visibilityGraph: { width: "78%", height: 116, padding: 10, borderRadius: 13, borderWidth: 1, borderColor: "#DEE8F6", backgroundColor: "#FFFFFF" },
  graphLabelRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  graphLabel: { width: 47, height: 4, borderRadius: 3, backgroundColor: "#9DACC2" },
  graphLabelShort: { width: 23, height: 4, borderRadius: 3, backgroundColor: "#E1E7F0" },
  graphBody: { flex: 1, flexDirection: "row", alignItems: "flex-end", justifyContent: "space-around", paddingHorizontal: 5, borderBottomWidth: 1, borderColor: "#E5EBF4" },
  graphBarOne: { width: 12, height: 24, borderTopLeftRadius: 4, borderTopRightRadius: 4, backgroundColor: "#D7E4F8" },
  graphBarTwo: { width: 12, height: 38, borderTopLeftRadius: 4, borderTopRightRadius: 4, backgroundColor: "#B6CCEE" },
  graphBarThree: { width: 12, height: 51, borderTopLeftRadius: 4, borderTopRightRadius: 4, backgroundColor: "#8FABDF" },
  graphBarFour: { width: 12, height: 66, borderTopLeftRadius: 4, borderTopRightRadius: 4, backgroundColor: "#5C82CC" },
  graphTrend: { position: "absolute", top: 4, right: 9, transform: [{ rotate: "-8deg" }] },
  graphFooter: { flexDirection: "row", justifyContent: "space-around", paddingTop: 5 },
  graphFooterLine: { width: 12, height: 3, borderRadius: 2, backgroundColor: "#DCE4F0" },
  reachBadge: { position: "absolute", bottom: 16, right: "7%", minHeight: 31, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 9, borderRadius: 16, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: "#DCE6F5" },
  reachBadgeText: { color: COLORS.ink, fontSize: 9, fontWeight: "800" },
  visibilitySpark: { position: "absolute", left: "11%", top: 23 },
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
