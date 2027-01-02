import React, { useEffect, useRef, useState } from "react";
import {
  Animated,
  ImageBackground,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";

import { theme } from "@/src/theme";

type UnactivatedHomeSectionsProps = {
  onCampaignPress: () => void;
  onSeeAllPress: () => void;
  onMarketplacePress: () => void;
};

const PROMO_DURATION_MS = 4700;
const FADE_DURATION_MS = 360;

const PROMOTION_SLIDES = [
  {
    id: "subscriber-growth",
    eyebrow: "FAITES GRANDIR VOTRE COMMUNAUTÉ",
    title: "Plus d’abonnés,\nplus de portée.",
    description: "Développez votre communauté grâce à SPILOVEURE.",
    image: require("../../assets/images/spiloveure-advertising-platform.jpg"),
    icon: "people-outline" as const,
  },
  {
    id: "post-sharing",
    eyebrow: "VOTRE CONTENU CIRCULE",
    title: "Faites parler\nde vos publications.",
    description: "Faites partager vos publications et augmentez leur visibilité.",
    image: require("../../assets/images/spiloveure-campaign-smartphone.jpg"),
    icon: "share-social-outline" as const,
  },
  {
    id: "groups-and-channels",
    eyebrow: "RASSEMBLEZ VOTRE COMMUNAUTÉ",
    title: "Vos groupes,\nplus vivants.",
    description: "Faites rejoindre vos groupes et vos chaînes.",
    image: require("../../assets/images/spiloveure-campaign-international.jpg"),
    icon: "chatbubbles-outline" as const,
  },
  {
    id: "likes-and-reactions",
    eyebrow: "SUSCITEZ L’INTÉRÊT",
    title: "Plus de likes.\nPlus de réactions.",
    description: "Encouragez les interactions autour de vos contenus.",
    image: require("../../assets/images/spiloveure-campaign-entrepreneur.jpg"),
    icon: "heart-outline" as const,
  },
  {
    id: "business-visibility",
    eyebrow: "FAITES RAYONNER VOTRE ACTIVITÉ",
    title: "Votre entreprise\nà la bonne place.",
    description: "Donnez de la visibilité à vos produits et services.",
    image: require("../../assets/images/spiloveure-campaign-visibility.jpg"),
    icon: "storefront-outline" as const,
  },
  {
    id: "post-comments",
    eyebrow: "OUVREZ LA CONVERSATION",
    title: "Plus de voix\nsous vos posts.",
    description: "Encouragez les échanges et obtenez plus de commentaires.",
    image: require("../../assets/images/spiloveure-advertising-campaign.jpg"),
    icon: "chatbubble-ellipses-outline" as const,
  },
  {
    id: "crypto-to-cfa",
    eyebrow: "ÉCHANGE CRYPTO · À VENIR",
    title: "Crypto vers\nfranc CFA.",
    description: "Préparez la conversion de vos actifs numériques en FCFA.",
    image: require("../../assets/images/spiloveure-crypto-to-xof.jpg"),
    icon: "swap-horizontal" as const,
  },
  {
    id: "cfa-to-crypto",
    eyebrow: "ACHAT CRYPTO · À VENIR",
    title: "Franc CFA vers\ncrypto.",
    description: "Achetez bientôt des actifs numériques avec vos FCFA.",
    image: require("../../assets/images/spiloveure-xof-to-crypto.jpg"),
    icon: "wallet-outline" as const,
  },
] as const;

export function UnactivatedHomeSections({
  onCampaignPress,
  onSeeAllPress,
  onMarketplacePress,
}: UnactivatedHomeSectionsProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const fade = useRef(new Animated.Value(1)).current;
  const currentSlide = PROMOTION_SLIDES[activeIndex];

  useEffect(() => {
    const timer = setTimeout(() => {
      Animated.timing(fade, {
        toValue: 0,
        duration: FADE_DURATION_MS,
        useNativeDriver: false,
      }).start(({ finished }) => {
        if (finished) {
          setActiveIndex((index) => (index + 1) % PROMOTION_SLIDES.length);
        }
      });
    }, PROMO_DURATION_MS);

    return () => clearTimeout(timer);
  }, [activeIndex, fade]);

  useEffect(() => {
    Animated.timing(fade, {
      toValue: 1,
      duration: FADE_DURATION_MS,
      useNativeDriver: false,
    }).start();
  }, [activeIndex, fade]);

  const navigateSlide = (direction: -1 | 1) => {
    const nextIndex =
      (activeIndex + direction + PROMOTION_SLIDES.length) % PROMOTION_SLIDES.length;

    fade.stopAnimation();
    Animated.timing(fade, {
      toValue: 0,
      duration: FADE_DURATION_MS,
      useNativeDriver: false,
    }).start(({ finished }) => {
      if (finished) setActiveIndex(nextIndex);
    });
  };

  return (
    <View>
      <View style={styles.carousel} testID="unactivated-promo-carousel">
        <Animated.View style={[StyleSheet.absoluteFillObject, { opacity: fade }]}>
          <ImageBackground
            source={currentSlide.image}
            resizeMode="cover"
            style={styles.slideImage}
            imageStyle={styles.slideImageCorners}
            testID={`unactivated-promo-slide-${currentSlide.id}`}
            accessibilityLabel={currentSlide.description}
          >
            <LinearGradient
              colors={["rgba(4, 19, 54, 0.08)", "rgba(5, 27, 73, 0.38)", "rgba(4, 24, 66, 0.96)"]}
              locations={[0, 0.42, 1]}
              style={styles.slideShade}
            >
              <View style={styles.slideTopRow}>
                <View style={styles.promoBadge}>
                  <View style={styles.promoBadgeDot} />
                  <Text style={styles.promoBadgeText}>SPILOVEURE • VISIBILITÉ</Text>
                </View>
              </View>

              <View style={styles.slideCopy}>
                <View style={styles.slideEyebrowRow}>
                  <Ionicons name={currentSlide.icon} size={14} color={theme.colors.brandGold} />
                  <Text style={styles.slideEyebrow}>{currentSlide.eyebrow}</Text>
                </View>
                <Text style={styles.slideTitle}>{currentSlide.title}</Text>
                <Text style={styles.slideDescription}>{currentSlide.description}</Text>
              </View>

              <View style={styles.slideBottomRow}>
                <View style={styles.pagination} accessibilityLabel="Progression des promotions">
                  {PROMOTION_SLIDES.map((slide, index) => (
                    <View
                      key={slide.id}
                      style={[styles.paginationDot, index === activeIndex && styles.paginationDotActive]}
                    />
                  ))}
                </View>
                <View style={styles.carouselControls}>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Promotion précédente"
                    onPress={() => navigateSlide(-1)}
                    style={styles.carouselButton}
                    testID="unactivated-promo-previous"
                  >
                    <Ionicons name="chevron-back" size={17} color={theme.colors.textInverse} />
                  </TouchableOpacity>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Promotion suivante"
                    onPress={() => navigateSlide(1)}
                    style={styles.carouselButton}
                    testID="unactivated-promo-next"
                  >
                    <Ionicons name="chevron-forward" size={17} color={theme.colors.textInverse} />
                  </TouchableOpacity>
                </View>
              </View>
            </LinearGradient>
          </ImageBackground>
        </Animated.View>
      </View>

      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel="Découvrir les campagnes"
        activeOpacity={0.88}
        onPress={onCampaignPress}
        style={styles.campaignCard}
        testID="unactivated-campaign-card"
      >
        <LinearGradient
          colors={theme.colors.primaryGradient}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.campaignGradient}
        >
          <View style={styles.campaignCopy}>
            <View style={styles.campaignLabelRow}>
              <View style={styles.campaignIcon}>
                <Ionicons name="megaphone-outline" size={19} color={theme.colors.brandGold} />
              </View>
              <Text style={styles.campaignTitle}>Campagne publicitaire</Text>
            </View>
            <Text style={styles.campaignDescription}>
              Développez votre visibilité et faites connaître vos produits, services et activités.
            </Text>
          </View>
          <View style={styles.campaignArrow}>
            <Ionicons name="arrow-forward" size={18} color={theme.colors.primaryDark} />
          </View>
          <View pointerEvents="none" style={styles.campaignGoldAccent} />
        </LinearGradient>
      </TouchableOpacity>

      <View style={styles.sectionHead}>
        <Text style={styles.sectionTitle}>Nos services</Text>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Voir tous les services"
          onPress={onSeeAllPress}
          style={styles.seeAllButton}
          testID="unactivated-services-see-all"
        >
          <Text style={styles.sectionLink}>Voir tout</Text>
          <Ionicons name="chevron-forward" size={14} color={theme.colors.primary} />
        </TouchableOpacity>
      </View>
      <View style={styles.servicesGrid}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Ouvrir le Marketplace"
          activeOpacity={0.86}
          onPress={onMarketplacePress}
          style={styles.marketplaceCard}
          testID="unactivated-service-marketplace"
        >
          <View style={styles.marketplaceIcon}>
            <Ionicons name="cart" size={22} color="#F59E0B" />
          </View>
          <Text style={styles.marketplaceTitle} numberOfLines={2}>Marketplace</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  carousel: {
    width: "100%",
    aspectRatio: 1.18,
    maxHeight: 380,
    overflow: "hidden",
    borderRadius: theme.radius.xl,
    backgroundColor: theme.colors.primaryDark,
    ...theme.shadow.card,
  },
  slideImage: {
    width: "100%",
    height: "100%",
    justifyContent: "space-between",
  },
  slideImageCorners: {
    borderRadius: theme.radius.xl,
  },
  slideShade: {
    flex: 1,
    justifyContent: "space-between",
    padding: 16,
  },
  slideTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  promoBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: theme.radius.round,
    backgroundColor: "rgba(7, 31, 79, 0.62)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.22)",
  },
  promoBadgeDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: theme.colors.brandGold,
  },
  promoBadgeText: {
    color: theme.colors.textInverse,
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.65,
  },
  slideCopy: {
    maxWidth: 310,
    paddingBottom: 6,
  },
  slideEyebrowRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 8,
  },
  slideEyebrow: {
    color: "#F4D37B",
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 1.05,
  },
  slideTitle: {
    color: theme.colors.textInverse,
    fontSize: 27,
    lineHeight: 31,
    fontWeight: "900",
    letterSpacing: -0.55,
  },
  slideDescription: {
    color: "rgba(255,255,255,0.88)",
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "500",
    marginTop: 7,
    maxWidth: 290,
  },
  slideBottomRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  pagination: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  paginationDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: "rgba(255,255,255,0.48)",
  },
  paginationDotActive: {
    width: 17,
    backgroundColor: theme.colors.brandGold,
  },
  carouselControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  carouselButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.18)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.32)",
  },
  campaignCard: {
    marginTop: 14,
    borderRadius: theme.radius.lg,
    overflow: "hidden",
    ...theme.shadow.card,
  },
  campaignGradient: {
    minHeight: 116,
    paddingVertical: 15,
    paddingHorizontal: 15,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    overflow: "hidden",
  },
  campaignCopy: {
    flex: 1,
    paddingRight: 12,
  },
  campaignLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  campaignIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.14)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.2)",
  },
  campaignTitle: {
    color: theme.colors.textInverse,
    fontSize: 17,
    lineHeight: 21,
    fontWeight: "900",
    letterSpacing: 0.15,
    textTransform: "uppercase",
  },
  campaignDescription: {
    color: "rgba(255,255,255,0.86)",
    fontSize: 11,
    lineHeight: 16,
    marginTop: 9,
    maxWidth: 315,
  },
  campaignArrow: {
    width: 38,
    height: 38,
    borderRadius: 19,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.brandGold,
  },
  campaignGoldAccent: {
    position: "absolute",
    width: 118,
    height: 118,
    borderRadius: 59,
    right: -70,
    top: -73,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.16)",
  },
  sectionHead: {
    marginTop: 19,
    marginBottom: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sectionTitle: {
    color: theme.colors.textPrimary,
    fontSize: 16,
    fontWeight: "900",
    letterSpacing: -0.3,
  },
  seeAllButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    minHeight: 34,
    paddingLeft: 8,
  },
  sectionLink: {
    color: theme.colors.primary,
    fontSize: 12,
    fontWeight: "800",
  },
  servicesGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
  },
  marketplaceCard: {
    width: "23%",
    aspectRatio: 0.9,
    marginBottom: 10,
    backgroundColor: theme.colors.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
    paddingVertical: 8,
    ...theme.shadow.card,
  },
  marketplaceIcon: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FEF3C7",
    marginBottom: 6,
  },
  marketplaceTitle: {
    color: theme.colors.textPrimary,
    fontSize: 10,
    fontWeight: "800",
    textAlign: "center",
  },
});
