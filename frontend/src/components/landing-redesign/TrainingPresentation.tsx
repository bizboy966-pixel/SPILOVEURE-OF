import React, { useEffect, useRef } from "react";
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { SafeAreaView } from "react-native-safe-area-context";

import { theme } from "@/src/theme";
import { styles } from "./trainingPresentationStyles";

type IconName = React.ComponentProps<typeof Ionicons>["name"];
type CourseKey = "aiVideo" | "aiVisuals" | "graphicDesign" | "ecommerce" | "digitalProducts";

type TrainingPresentationProps = {
  t: (key: string) => string;
  onBack: () => void;
  onLogin: () => void;
  onRegister: () => void;
  reduceMotion: boolean;
};

const COURSES: { key: CourseKey; icon: IconName }[] = [
  { key: "aiVideo", icon: "videocam-outline" },
  { key: "aiVisuals", icon: "color-wand-outline" },
  { key: "graphicDesign", icon: "color-palette-outline" },
  { key: "ecommerce", icon: "cart-outline" },
  { key: "digitalProducts", icon: "cloud-download-outline" },
];

const COURSE_IMAGES: Record<CourseKey, number> = {
  aiVideo: require("@/assets/images/spiloveure-training-ai-video.jpg"),
  aiVisuals: require("@/assets/images/spiloveure-training-ai-visuals.jpg"),
  graphicDesign: require("@/assets/images/spiloveure-training-graphic-design.jpg"),
  ecommerce: require("@/assets/images/spiloveure-training-ecommerce.jpg"),
  digitalProducts: require("@/assets/images/spiloveure-training-digital-products.jpg"),
};

function FeaturedLearningArt({
  reduceMotion,
  t,
}: {
  reduceMotion: boolean;
  t: (key: string) => string;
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
        Animated.timing(motion, {
          toValue: 1,
          duration: 2800,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: Platform.OS !== "web",
        }),
        Animated.timing(motion, {
          toValue: 0,
          duration: 2800,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: Platform.OS !== "web",
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [motion, reduceMotion]);

  const scale = motion.interpolate({ inputRange: [0, 1], outputRange: [1, 1.045] });
  const translateY = motion.interpolate({ inputRange: [0, 1], outputRange: [0, -4] });

  return (
    <View
      style={styles.featuredArt}
      accessible
      accessibilityLabel={t("landingTraining.hero.artLabel")}
      testID="landing-training-hero-art"
    >
      <Animated.Image
        source={require("@/assets/images/landing-training-clean.jpg")}
        resizeMode="cover"
        style={[styles.featuredImage, { transform: [{ scale }, { translateY }] }]}
      />
      <LinearGradient
        pointerEvents="none"
        colors={["rgba(4,22,63,0.01)", "rgba(4,22,63,0.78)"]}
        locations={[0.38, 1]}
        style={styles.featuredGradient}
      />
      <View style={styles.featuredBadge}>
        <Ionicons name="sparkles-outline" size={16} color={theme.colors.brandGold} />
        <Text style={styles.featuredBadgeText}>{t("landingTraining.hero.artBadge")}</Text>
      </View>
    </View>
  );
}

function CourseCard({
  course,
  index,
  t,
  reduceMotion,
  wide,
}: {
  course: (typeof COURSES)[number];
  index: number;
  t: (key: string) => string;
  reduceMotion: boolean;
  wide: boolean;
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
        Animated.delay(index * 140),
        Animated.timing(motion, {
          toValue: 1,
          duration: 2500,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: Platform.OS !== "web",
        }),
        Animated.timing(motion, {
          toValue: 0,
          duration: 2500,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: Platform.OS !== "web",
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [index, motion, reduceMotion]);

  const scale = motion.interpolate({ inputRange: [0, 1], outputRange: [1, 1.05] });
  const badgeY = motion.interpolate({ inputRange: [0, 1], outputRange: [0, -5] });

  return (
    <View
      style={[styles.courseCard, wide && styles.courseCardWide]}
      accessible
      accessibilityLabel={`${t(`landingTraining.courses.${course.key}.title`)}. ${t(`landingTraining.courses.${course.key}.body`)}`}
      testID={`landing-training-course-${course.key}`}
    >
      <View style={styles.courseArt}>
        <Animated.Image
          source={COURSE_IMAGES[course.key]}
          resizeMode="cover"
          style={[styles.courseImage, { transform: [{ scale }] }]}
        />
        <LinearGradient
          pointerEvents="none"
          colors={["rgba(5,20,59,0.01)", "rgba(5,20,59,0.62)"]}
          locations={[0.35, 1]}
          style={styles.courseImageGradient}
        />
        <Animated.View style={[styles.courseIconBadge, { transform: [{ translateY: badgeY }] }]}>
          <Ionicons name={course.icon} size={18} color={theme.colors.primaryDark} />
        </Animated.View>
        <Text style={styles.courseNumber}>{`0${index + 1}`}</Text>
      </View>
      <View style={styles.courseCopy}>
        <Text accessibilityRole="header" style={styles.courseTitle}>
          {t(`landingTraining.courses.${course.key}.title`)}
        </Text>
        <Text style={styles.courseBody}>
          {t(`landingTraining.courses.${course.key}.body`)}
        </Text>
      </View>
    </View>
  );
}

export default function TrainingPresentation({
  t,
  onBack,
  onLogin,
  onRegister,
  reduceMotion,
}: TrainingPresentationProps) {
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
          colors={["#082A78", "#1249B8", "#1766D8"]}
          locations={[0, 0.6, 1]}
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
                accessibilityLabel={t("landingTraining.back")}
                testID="landing-training-back"
              >
                <Ionicons name="arrow-back" size={18} color="#FFFFFF" />
                <Text style={styles.backLabel}>{t("landingTraining.back")}</Text>
              </Pressable>
              <View style={styles.eyebrow}>
                <Ionicons name="school-outline" size={15} color={theme.colors.brandGold} />
                <Text style={styles.eyebrowText}>{t("landingTraining.eyebrow")}</Text>
              </View>
              <Text
                accessibilityRole="header"
                style={[styles.title, compact && styles.titleCompact, tablet && styles.titleTablet]}
              >
                {t("landingTraining.heading")}
              </Text>
              <View style={styles.goldRule} />
              <Text style={[styles.tagline, compact && styles.taglineCompact]}>
                {t("landingTraining.tagline")}
              </Text>
              <Text style={styles.heroDescription}>{t("landingTraining.intro")}</Text>
            </View>
            <FeaturedLearningArt reduceMotion={reduceMotion} t={t} />
          </View>
        </LinearGradient>

        <View style={styles.content}>
          <View style={[styles.sectionHeading, desktop && styles.sectionHeadingWide]}>
            <Text style={styles.kicker}>{t("landingTraining.catalog.kicker")}</Text>
            <Text accessibilityRole="header" style={[styles.sectionTitle, desktop && styles.sectionTitleLarge]}>
              {t("landingTraining.catalog.title")}
            </Text>
            <Text style={styles.sectionIntro}>{t("landingTraining.catalog.body")}</Text>
          </View>

          <View style={[styles.courseGrid, tablet && styles.courseGridWide]}>
            {COURSES.map((course, index) => (
              <CourseCard
                key={course.key}
                course={course}
                index={index}
                t={t}
                reduceMotion={reduceMotion}
                wide={tablet}
              />
            ))}
          </View>

          <View style={[styles.stepsBand, desktop && styles.stepsBandWide]}>
            <View style={styles.stepsHeading}>
              <Text style={styles.kicker}>{t("landingTraining.steps.kicker")}</Text>
              <Text accessibilityRole="header" style={styles.stepsTitle}>{t("landingTraining.steps.title")}</Text>
            </View>
            <View style={[styles.stepList, tablet && styles.stepListWide]}>
              {(["choose", "learn", "apply"] as const).map((step, index) => (
                <View key={step} style={[styles.stepItem, tablet && styles.stepItemWide]}>
                  <View style={styles.stepIcon}>
                    <Text style={styles.stepIndex}>{`0${index + 1}`}</Text>
                  </View>
                  <View style={styles.stepCopy}>
                    <Text style={styles.stepTitle}>{t(`landingTraining.steps.${step}.title`)}</Text>
                    <Text style={styles.stepBody}>{t(`landingTraining.steps.${step}.body`)}</Text>
                  </View>
                </View>
              ))}
            </View>
          </View>

          <View style={styles.closingCard}>
            <View style={styles.closingIcon}>
              <Ionicons name="school-outline" size={22} color={theme.colors.primaryDark} />
            </View>
            <Text accessibilityRole="header" style={styles.closingTitle}>
              {t("landingTraining.closing.title")}
            </Text>
            <Text style={styles.closingBody}>{t("landingTraining.closing.body")}</Text>
            <View style={[styles.actions, tablet && styles.actionsWide]}>
              <Pressable
                onPress={onLogin}
                style={({ pressed }) => [styles.loginButton, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel={t("landingTraining.actions.login")}
                testID="landing-training-login"
              >
                <Ionicons name="person-outline" size={17} color={theme.colors.primaryDark} />
                <Text style={styles.loginButtonText}>{t("landingTraining.actions.login")}</Text>
              </Pressable>
              <Pressable
                onPress={onRegister}
                style={({ pressed }) => [styles.registerButton, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel={t("landingTraining.actions.register")}
                testID="landing-training-register"
              >
                <Ionicons name="rocket-outline" size={17} color={theme.colors.textPrimary} />
                <Text style={styles.registerButtonText}>{t("landingTraining.actions.register")}</Text>
                <Ionicons name="arrow-forward" size={15} color={theme.colors.textPrimary} />
              </Pressable>
            </View>
            <Text style={styles.signature}>{t("landingTraining.signature")}</Text>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
