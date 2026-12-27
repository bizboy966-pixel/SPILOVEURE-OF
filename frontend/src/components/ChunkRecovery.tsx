import React from "react";
import { Platform, StyleSheet, Text, TouchableOpacity, View } from "react-native";

const RELOADED_AT = "spv.chunk-reload-at";

/** A page's file could not be loaded: after an update, or without a connection. */
export function isPageLoadError(error: unknown): boolean {
  const text = String((error as any)?.name || "") + " " + String((error as any)?.message || error || "");
  return /AsyncRequireError|Loading (module|chunk|bundle)|Requiring unknown module|dynamically imported module/i.test(text);
}

/** Reload once to fetch the published files; never loop. */
function reloadOnce(): boolean {
  try {
    if (!window.navigator.onLine) return false;
    const last = Number(window.sessionStorage.getItem(RELOADED_AT) || 0);
    if (Date.now() - last < 60_000) return false;
    window.sessionStorage.setItem(RELOADED_AT, String(Date.now()));
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

export class ChunkRecovery extends React.Component<{ children: React.ReactNode }, { error: unknown; reloading: boolean }> {
  state = { error: null as unknown, reloading: false };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  componentDidCatch(error: unknown) {
    if (Platform.OS === "web" && isPageLoadError(error) && reloadOnce()) this.setState({ reloading: true });
  }

  render() {
    if (!this.state.error) return this.props.children;
    if (this.state.reloading) return <View style={styles.screen} />;
    return (
      <View style={styles.screen} testID="page-load-error">
        <Text style={styles.title}>Cette page n’a pas pu s’ouvrir</Text>
        <Text style={styles.text}>Vérifiez votre connexion Internet puis réessayez.</Text>
        <TouchableOpacity
          accessibilityRole="button"
          style={styles.button}
          onPress={() => Platform.OS === "web" ? window.location.reload() : this.setState({ error: null })}
        >
          <Text style={styles.buttonText}>Réessayer</Text>
        </TouchableOpacity>
        {Platform.OS === "web" ? (
          <TouchableOpacity accessibilityRole="button" onPress={() => window.location.assign("/")}>
            <Text style={styles.link}>Retour à l’accueil</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    );
  }
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12, backgroundColor: "#F8FAFC" },
  title: { fontSize: 17, fontWeight: "800", color: "#0B1B3F", textAlign: "center" },
  text: { fontSize: 14, color: "#475569", textAlign: "center" },
  button: { backgroundColor: "#1B5BFF", borderRadius: 12, paddingHorizontal: 24, paddingVertical: 12 },
  buttonText: { color: "#fff", fontWeight: "800" },
  link: { color: "#1B5BFF", fontWeight: "700", padding: 8 },
});
