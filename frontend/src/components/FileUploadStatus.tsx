import React from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { theme } from "@/src/theme";
import { fileTypeLabel } from "@/src/uploadPolicy";

export function FileUploadStatus({
  file,
  status,
  progress,
  error,
  onRetry,
  testID,
}: {
  file: File | null;
  status: string;
  progress: number | null;
  error?: string | null;
  onRetry?: () => void;
  testID?: string;
}) {
  if (!file && !status && !error) return null;
  return (
    <View style={styles.wrap} testID={testID}>
      {file ? (
        <View style={styles.fileRow}>
          <Ionicons name="document-attach-outline" size={17} color={theme.colors.primary} />
          <View style={styles.fileInfo}>
            <Text style={styles.name} numberOfLines={1}>{file.name}</Text>
            <Text style={styles.type} numberOfLines={1}>{fileTypeLabel(file)}</Text>
          </View>
        </View>
      ) : null}
      {status ? <Text style={styles.status}>{status}</Text> : null}
      {progress !== null ? (
        <View style={styles.progressGroup}>
          <View style={styles.track} accessibilityRole="progressbar" accessibilityValue={{ now: progress, min: 0, max: 100 }}>
            <View style={[styles.fill, { width: `${Math.max(0, Math.min(100, progress))}%` }]} />
          </View>
          <Text style={styles.percent}>{progress}%</Text>
        </View>
      ) : null}
      {error ? (
        <View style={styles.errorRow}>
          <Text style={styles.error} accessibilityLiveRegion="assertive">{error}</Text>
          {onRetry ? (
            <TouchableOpacity style={styles.retry} onPress={onRetry} testID={testID ? `${testID}-retry` : undefined}>
              <Ionicons name="refresh" size={14} color="#fff" />
              <Text style={styles.retryText}>Réessayer</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginTop: 7,
    padding: 9,
    gap: 5,
    backgroundColor: theme.colors.surfaceSecondary,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  fileRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  fileInfo: { flex: 1, minWidth: 0 },
  name: { color: theme.colors.textPrimary, fontWeight: "700", fontSize: 11 },
  type: { color: theme.colors.textSecondary, fontSize: 10, marginTop: 1 },
  status: { color: theme.colors.textSecondary, fontSize: 11 },
  progressGroup: { flexDirection: "row", alignItems: "center", gap: 7 },
  track: { flex: 1, height: 6, borderRadius: 5, backgroundColor: theme.colors.border, overflow: "hidden" },
  fill: { height: "100%", backgroundColor: theme.colors.primary, borderRadius: 5 },
  percent: { minWidth: 32, textAlign: "right", color: theme.colors.textSecondary, fontSize: 10, fontWeight: "700" },
  errorRow: { gap: 7 },
  error: { color: theme.colors.danger, fontSize: 11 },
  retry: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: theme.colors.primary,
  },
  retryText: { color: "#fff", fontSize: 11, fontWeight: "700" },
});
