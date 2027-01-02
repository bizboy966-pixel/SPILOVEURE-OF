import React, { useEffect, useRef, useState } from "react";
import { Linking, Platform, ScrollView, StyleSheet, Text, View, TouchableOpacity } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";

import { Card } from "@/src/components/Card";
import { api } from "@/src/api";
import { theme } from "@/src/theme";
import { useI18n } from "@/src/i18n";

const PLATFORM_ICONS: any = {
  telegram: { icon: "paper-plane", color: "#26A5E4" },
  whatsapp: { icon: "logo-whatsapp", color: "#25D366" },
  facebook: { icon: "logo-facebook", color: "#1877F2" },
  tiktok: { icon: "musical-notes", color: "#000000" },
  instagram: { icon: "logo-instagram", color: "#E4405F" },
  youtube: { icon: "logo-youtube", color: "#FF0000" },
  x: { icon: "logo-twitter", color: "#1DA1F2" },
};

export default function Community() {
  const { t } = useI18n();
  const router = useRouter();
  const { announcement_id: announcementId } = useLocalSearchParams<{ announcement_id?: string }>();
  const scrollRef = useRef<ScrollView | null>(null);
  const [channels, setChannels] = useState<any[]>([]);
  const [announcements, setAnnouncements] = useState<any[]>([]);

  useEffect(() => {
    (async () => {
      try {
        const a = await api.get<any[]>("/announcements");
        setAnnouncements(a);
      } catch {}
      try {
        const c = await api.get<any[]>("/channels");
        setChannels(c);
      } catch {}
    })();
  }, []);

  useEffect(() => {
    if (!announcementId || !announcements.some((item) => item.id === announcementId)) return;
    const frame = requestAnimationFrame(() => {
      if (Platform.OS === "web" && typeof document !== "undefined") {
        document.getElementById(`official-announcement-${announcementId}`)
          ?.scrollIntoView({ behavior: "smooth", block: "center" });
      } else {
        scrollRef.current?.scrollTo({ y: 0, animated: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [announcementId, announcements]);

  return (
    <SafeAreaView style={styles.container}>
      <LinearGradient colors={theme.colors.primaryGradient} style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.back}>
          <Ionicons name="chevron-back" size={22} color="#fff" />
        </TouchableOpacity>
        <Text style={styles.title}>{t("community.title")}</Text>
        <Text style={styles.sub}>{t("community.subtitle")}</Text>
      </LinearGradient>

      <ScrollView ref={scrollRef} contentContainerStyle={{ padding: 16, paddingBottom: 60 }}>
        {announcements.length > 0 && (
          <Card>
            <Text style={styles.section}>{t("community.announcements")}</Text>
            {announcements.map((a) => (
              <View
                key={a.id}
                nativeID={`official-announcement-${a.id}`}
                style={[styles.annItem, a.id === announcementId && styles.annItemFocused]}
                testID={`official-announcement-${a.id}`}
              >
                <View style={[styles.priority, { backgroundColor: a.priority === "urgente" ? theme.colors.dangerBg : a.priority === "importante" ? theme.colors.warningBg : "#DBEAFE" }]}>
                  <Text style={{ color: a.priority === "urgente" ? theme.colors.danger : a.priority === "importante" ? theme.colors.warning : theme.colors.primary, fontWeight: "700", fontSize: 10 }}>
                    {a.priority === "urgente" ? t("community.priority_urgent") : a.priority === "importante" ? t("community.priority_important") : t("community.priority_normal")}
                  </Text>
                </View>
                <Text style={styles.annTitle}>{a.title}</Text>
                <Text style={styles.annMsg}>{a.message}</Text>
              </View>
            ))}
          </Card>
        )}

        <Card style={{ marginTop: 12 }}>
          <Text style={styles.section}>{t("community.channels")}</Text>
          {channels.length === 0 ? (
            <Text style={{ color: theme.colors.textSecondary, textAlign: "center", padding: 24 }}>
              {t("community.no_channels")}
            </Text>
          ) : (
            channels.map((ch) => {
              const meta = PLATFORM_ICONS[ch.platform] || { icon: "globe", color: theme.colors.primary };
              return (
                <TouchableOpacity key={ch.id} style={styles.chRow} onPress={() => Linking.openURL(ch.url)} testID={`channel-${ch.id}`}>
                  <View style={[styles.chIcon, { backgroundColor: `${meta.color}20` }]}>
                    <Ionicons name={meta.icon} size={22} color={meta.color} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.chName}>{ch.name}</Text>
                    {ch.description ? <Text style={styles.chDesc}>{ch.description}</Text> : null}
                  </View>
                  <View style={styles.joinBtn}><Text style={styles.joinT}>{t("community.join")}</Text></View>
                </TouchableOpacity>
              );
            })
          )}
        </Card>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background },
  header: { padding: 16, paddingTop: 24, paddingBottom: 20 },
  back: { width: 36, height: 36, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.2)", alignItems: "center", justifyContent: "center", marginBottom: 8 },
  title: { color: "#fff", fontSize: 24, fontWeight: "800" },
  sub: { color: "#C7D9FF" },
  section: { fontWeight: "800", color: theme.colors.textPrimary, marginBottom: 8, fontSize: 16 },
  annItem: { backgroundColor: theme.colors.surfaceSecondary, padding: 12, borderRadius: 14, marginBottom: 8 },
  annItemFocused: { borderColor: theme.colors.primary, borderWidth: 2, backgroundColor: theme.colors.primaryBg },
  priority: { alignSelf: "flex-start", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, marginBottom: 6 },
  annTitle: { fontWeight: "800", color: theme.colors.textPrimary, marginBottom: 4 },
  annMsg: { color: theme.colors.textSecondary, fontSize: 13 },
  chRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 },
  chIcon: { width: 44, height: 44, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  chName: { fontWeight: "700", color: theme.colors.textPrimary },
  chDesc: { color: theme.colors.textSecondary, fontSize: 12 },
  joinBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, backgroundColor: theme.colors.primary },
  joinT: { color: "#fff", fontWeight: "700", fontSize: 12 },
});
