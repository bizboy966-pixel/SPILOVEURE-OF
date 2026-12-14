import React, { useMemo, useState } from "react";
import { Ionicons } from "@expo/vector-icons";
import { Keyboard, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { LANG_LABELS, useI18n, type Lang } from "@/src/i18n";
import { chatVisual } from "./chatVisualTokens";

const languages: Lang[] = ["fr", "en"];

const copy = {
  fr: {
    title: "Langue",
    back: "Retour aux paramètres",
    search: "Rechercher une langue",
    translationTitle: "Traduire les messages",
    translateAction: "Afficher le bouton « Traduire »",
    targetLanguage: "Traduire tous les échanges",
    unavailable: "Bientôt disponible",
    note: "La traduction des messages n’est pas encore disponible dans SPILOVEURE Chat.",
    languageSection: "Langue",
    noResults: "Aucune langue correspondante.",
  },
  en: {
    title: "Language",
    back: "Back to settings",
    search: "Search languages",
    translationTitle: "Translate messages",
    translateAction: "Show the “Translate” button",
    targetLanguage: "Translate all chats",
    unavailable: "Coming soon",
    note: "Message translation is not yet available in SPILOVEURE Chat.",
    languageSection: "Language",
    noResults: "No matching languages.",
  },
};

export default function LanguageSettingsPanel({ onBack }: { onBack: () => void }) {
  const { lang, setLang } = useI18n();
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const text = copy[lang];
  const filteredLanguages = useMemo(() => {
    const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
    const normalized = normalize(query.trim());
    if (!normalized) return languages;
    return languages.filter(value =>
      normalize(`${LANG_LABELS[value].native} ${LANG_LABELS[value].english}`).includes(normalized),
    );
  }, [query]);

  const toggleSearch = () => {
    if (searchOpen) {
      setSearchOpen(false);
      setQuery("");
      Keyboard.dismiss();
    } else {
      setSearchOpen(true);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior="padding"
      keyboardVerticalOffset={0}
      testID="profile-language-screen"
    >
      <View style={styles.header}>
        <TouchableOpacity
          onPress={onBack}
          accessibilityRole="button"
          accessibilityLabel={text.back}
          style={styles.headerButton}
          testID="profile-language-back"
        >
          <Ionicons name="arrow-back" size={22} color={chatVisual.ink} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{text.title}</Text>
        <TouchableOpacity
          onPress={toggleSearch}
          accessibilityRole="button"
          accessibilityLabel={text.search}
          accessibilityState={{ expanded: searchOpen }}
          style={styles.headerButton}
          testID="profile-language-toggle-search"
        >
          <Ionicons name={searchOpen ? "close" : "search-outline"} size={22} color={chatVisual.ink} />
        </TouchableOpacity>
      </View>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
        testID="profile-language-content"
      >
        <View style={styles.translationCard}>
          <Text style={styles.sectionTitle}>{text.translationTitle}</Text>
          <View style={styles.disabledControl}>
            <View style={styles.controlCopy}>
              <Text style={styles.controlTitle}>{text.translateAction}</Text>
              <Text style={styles.controlStatus}>{text.unavailable}</Text>
            </View>
            <View style={styles.disabledSwitch}><View style={styles.disabledKnob} /></View>
          </View>
          <View style={[styles.disabledControl, styles.lastControl]}>
            <View style={styles.controlCopy}>
              <Text style={styles.controlTitle}>{text.targetLanguage}</Text>
              <Text style={styles.controlStatus}>{text.unavailable}</Text>
            </View>
            <Ionicons name="lock-closed-outline" size={16} color="#a9b4c2" />
          </View>
        </View>
        <View style={styles.notice}>
          <Ionicons name="information-circle-outline" size={17} color={chatVisual.muted} />
          <Text style={styles.noticeText}>{text.note}</Text>
        </View>

        <View style={styles.languageCard}>
          <Text style={styles.languageSectionTitle}>{text.languageSection}</Text>
          {searchOpen ? (
            <View style={styles.searchField}>
              <Ionicons name="search-outline" size={18} color={chatVisual.muted} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder={text.search}
                placeholderTextColor={chatVisual.muted}
                style={styles.searchInput}
                returnKeyType="search"
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus
                accessibilityLabel={text.search}
                testID="profile-language-search"
              />
              {query.length > 0 ? (
                <TouchableOpacity
                  onPress={() => setQuery("")}
                  accessibilityRole="button"
                  accessibilityLabel={lang === "fr" ? "Effacer la recherche" : "Clear search"}
                  hitSlop={8}
                >
                  <Ionicons name="close-circle" size={18} color={chatVisual.muted} />
                </TouchableOpacity>
              ) : null}
            </View>
          ) : null}
          <View style={styles.languageList}>
            {filteredLanguages.length ? filteredLanguages.map(value => {
              const selected = lang === value;
              return (
                <TouchableOpacity
                  key={value}
                  onPress={() => void setLang(value)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  testID={`profile-language-${value}`}
                  style={[styles.languageRow, selected && styles.languageRowSelected]}
                >
                  <View style={styles.languageCopy}>
                    <Text style={styles.languageName}>{LANG_LABELS[value].native}</Text>
                    <Text style={styles.languageSubtitle}>{LANG_LABELS[value].english}</Text>
                  </View>
                  {selected ? (
                    <View style={styles.selectedMark}><Ionicons name="checkmark" size={16} color="#fff" /></View>
                  ) : (
                    <View style={styles.radio} />
                  )}
                </TouchableOpacity>
              );
            }) : (
              <View style={styles.noResults}>
                <Ionicons name="search-outline" size={18} color={chatVisual.muted} />
                <Text style={styles.noResultsText}>{text.noResults}</Text>
              </View>
            )}
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, backgroundColor: chatVisual.canvas },
  header: {
    minHeight: 62, flexDirection: "row", alignItems: "center", gap: 12,
    paddingHorizontal: 17, backgroundColor: chatVisual.canvas,
  },
  headerButton: { width: 38, height: 40, alignItems: "center", justifyContent: "center" },
  headerTitle: { flex: 1, color: chatVisual.ink, fontSize: 21, lineHeight: 27, fontWeight: "800", letterSpacing: -0.45 },
  scroll: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 150 },
  searchField: {
    height: 48, flexDirection: "row", alignItems: "center", gap: 10,
    backgroundColor: chatVisual.paper, borderColor: chatVisual.border,
    borderWidth: 1, borderRadius: 14, paddingHorizontal: 13,
  },
  searchInput: { flex: 1, minWidth: 0, color: chatVisual.ink, fontSize: 14, paddingVertical: 0 },
  languageCard: { backgroundColor: chatVisual.paper, borderRadius: 17, borderWidth: 1, borderColor: chatVisual.border, marginTop: 22, paddingHorizontal: 15, paddingTop: 15, paddingBottom: 5 },
  languageSectionTitle: { color: chatVisual.brand, fontSize: 15, fontWeight: "800", marginBottom: 7 },
  languageList: { overflow: "hidden" },
  languageRow: { minHeight: 66, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 15, borderBottomWidth: 1, borderBottomColor: chatVisual.border },
  languageRowSelected: { backgroundColor: chatVisual.surfaceBlue },
  languageCopy: { flex: 1 },
  languageName: { color: chatVisual.ink, fontSize: 15, fontWeight: "700" },
  languageSubtitle: { color: chatVisual.muted, fontSize: 12, marginTop: 3 },
  selectedMark: { width: 25, height: 25, alignItems: "center", justifyContent: "center", borderRadius: 13, backgroundColor: chatVisual.brand },
  radio: { width: 21, height: 21, borderRadius: 11, borderWidth: 1.5, borderColor: chatVisual.borderStrong },
  noResults: { minHeight: 66, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 15 },
  noResultsText: { color: chatVisual.muted, fontSize: 13 },
  translationCard: { backgroundColor: chatVisual.paper, borderRadius: 17, borderWidth: 1, borderColor: chatVisual.border, paddingHorizontal: 15, paddingTop: 15, paddingBottom: 4 },
  sectionTitle: { color: chatVisual.ink, fontSize: 15, fontWeight: "800" },
  disabledControl: { minHeight: 62, flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderTopWidth: 1, borderTopColor: chatVisual.border, opacity: 0.58 },
  lastControl: { borderBottomWidth: 1, borderBottomColor: chatVisual.border },
  controlCopy: { flex: 1, paddingVertical: 10 },
  controlTitle: { color: "#6f7c8d", fontSize: 13, fontWeight: "700" },
  controlStatus: { color: "#8793a2", fontSize: 11, marginTop: 3 },
  disabledSwitch: { width: 39, height: 23, borderRadius: 12, backgroundColor: "#d7dde5", padding: 3, justifyContent: "center" },
  disabledKnob: { width: 17, height: 17, borderRadius: 9, backgroundColor: "#f7f8fa" },
  notice: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginTop: 13, paddingHorizontal: 2 },
  noticeText: { flex: 1, color: chatVisual.muted, fontSize: 11, lineHeight: 16 },
});
