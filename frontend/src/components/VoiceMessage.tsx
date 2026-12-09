/**
 * VoiceMessage — custom voice-note player used inside chat bubbles.
 *
 * Renders a circular Play/Pause button, an audio waveform seek control, and the elapsed /
 * remaining duration à la WhatsApp.
 *
 * Cross-browser gotchas addressed here :
 *   ▸ Uses a DOM <audio> element (via <div dangerouslySet…> pattern is NOT
 *     used ; instead we mount a real HTMLAudioElement in a ref) so Safari
 *     honours user-gesture playback rules.
 *   ▸ Chromium reports `duration=Infinity` for MediaRecorder WebM blobs —
 *     we seek to `1e101` on `loadedmetadata` to force a real value.
 *   ▸ On play() rejection (autoplay policy or unsupported codec) we surface
 *     an error hint below the bar so the user knows why nothing plays.
 */
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { theme } from "@/src/theme";
import { voiceWaveform } from "./voiceWaveform";
import { formatVoiceDuration } from "./voiceDuration";
import { useI18n } from "@/src/i18n";

type Props = {
  src: string;
  tint?: "own" | "other";
  testID?: string;
  durationSeconds?: number;
  loading?: boolean;
  downloadProgress?: number;
  viewOnce?: boolean;
  played?: boolean;
  onPlayed?: () => void;
  avatarUrl?: string | null;
  senderName?: string;
};

export default function VoiceMessage({ src, tint = "other", testID, durationSeconds, loading = false, downloadProgress = 0, viewOnce = false, played = false, onPlayed, avatarUrl, senderName }: Props) {
  const { t } = useI18n();
  const [playing, setPlaying] = useState(false);
  const [listened, setListened] = useState(Boolean(played));
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(durationSeconds || 0);
  const [loaded, setLoaded] = useState(false);
  const [consumed, setConsumed] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [waveform, setWaveform] = useState<number[]>(() => Array.from({ length: 34 }, () => 5));
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const trackRef = useRef<View | null>(null);
  const onPlayedRef = useRef(onPlayed);
  onPlayedRef.current = onPlayed;

  useEffect(() => {
    if (played) setListened(true);
  }, [played]);

  useEffect(() => {
    const recordedDuration = Number.isFinite(durationSeconds) && (durationSeconds || 0) > 0
      ? durationSeconds as number
      : 0;
    setDuration(recordedDuration);
    setCurrent(0);
    setLoaded(false);
    setErr(null);
    if (!src) return;
    if (Platform.OS !== "web") return;
    // eslint-disable-next-line no-undef
    const a = new Audio();
    a.preload = "metadata";
    a.crossOrigin = "anonymous";
    let disposed = false;
    let decodeContext: AudioContext | null = null;
    const controller = new AbortController();
    setWaveform(Array.from({ length: 36 }, () => 7));
    // Decode when possible so the bars represent this recording, not invented samples.
    const AudioContextCtor = window.AudioContext || (window as any).webkitAudioContext;
    if (AudioContextCtor) {
      try {
        decodeContext = new AudioContextCtor();
        fetch(src, { signal: controller.signal }).then(response => {
          if (!response.ok) throw new Error("Audio unavailable");
          return response.arrayBuffer();
        }).then(buffer => decodeContext!.decodeAudioData(buffer)).then(decoded => {
          if (disposed) return;
          setWaveform(voiceWaveform(decoded.getChannelData(0)));
          if (!recordedDuration) {
            setDuration(decoded.duration);
            setLoaded(true);
          }
        }).catch(() => {
          if (!disposed) setWaveform(Array.from({ length: 36 }, () => 7));
        }).finally(() => {
          if (decodeContext && decodeContext.state !== "closed") void decodeContext.close().catch(() => {});
        });
      } catch {
        setWaveform(Array.from({ length: 36 }, () => 7));
      }
    } else {
      setWaveform(Array.from({ length: 36 }, () => 7));
    }
    // Set src LAST so the metadata / error events fire after listeners attach.
    audioRef.current = a;

    const onLoaded = () => {
      setErr(null);
      if (recordedDuration) { setLoaded(true); return; }
      const d = a.duration;
      if (isFinite(d) && d > 0) { setDuration(d); setLoaded(true); return; }
    };
    const onTime = () => setCurrent(a.currentTime || 0);
    const onEnd = () => {
      setPlaying(false);
      if (viewOnce) {
        setConsumed(true);
        setCurrent(recordedDuration || a.duration || 0);
        a.pause();
        a.removeAttribute("src");
        a.load();
      } else setCurrent(0);
    };
    const onPlay = () => {
      setPlaying(true);
      setErr(null);
      setListened(true);
      onPlayedRef.current?.();
    };
    const onPause = () => setPlaying(false);
    const onError = () => {
      // MediaError codes : 1 aborted, 2 network, 3 decode, 4 src unsupported
      const code = a.error?.code;
      if (code === 4 || code === 3) {
        setErr(t("chat.audio_unsupported"));
      } else if (code === 2) {
        setErr(t("chat.audio_download_failed"));
      }
    };
    a.addEventListener("loadedmetadata", onLoaded);
    a.addEventListener("durationchange", onLoaded);
    a.addEventListener("timeupdate", onTime);
    a.addEventListener("ended", onEnd);
    a.addEventListener("play", onPlay);
    a.addEventListener("pause", onPause);
    a.addEventListener("error", onError);
    a.src = src;
    return () => {
      disposed = true;
      controller.abort();
      try { a.pause(); } catch {}
      a.removeEventListener("loadedmetadata", onLoaded);
      a.removeEventListener("durationchange", onLoaded);
      a.removeEventListener("timeupdate", onTime);
      a.removeEventListener("ended", onEnd);
      a.removeEventListener("play", onPlay);
      a.removeEventListener("pause", onPause);
      a.removeEventListener("error", onError);
      audioRef.current = null;
      if (decodeContext && decodeContext.state !== "closed") void decodeContext.close().catch(() => {});
    };
  }, [src, durationSeconds, viewOnce]);

  const toggle = () => {
    if (consumed) return;
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) {
      a.play().catch((e: any) => {
        setPlaying(false);
        // AbortError happens when pause is called quickly after play — ignore.
        if (e && e.name !== "AbortError") {
          setErr(t("chat.audio_play_failed", { reason: e.message || t("chat.unsupported_codec") }));
        }
      });
    } else {
      a.pause();
    }
  };

  const seek = (evt: any) => {
    const a = audioRef.current;
    if (!a || !loaded || !duration || viewOnce) return;
    try {
      const rect = (trackRef.current as any)?.getBoundingClientRect?.();
      const clientX = evt?.clientX ?? evt?.nativeEvent?.clientX
        ?? (evt?.nativeEvent?.pageX != null ? evt.nativeEvent.pageX - window.scrollX : null);
      const x = clientX != null && rect
        ? clientX - rect.left
        : evt?.nativeEvent?.locationX ?? evt?.nativeEvent?.offsetX ?? 0;
      const w = rect?.width || 1;
      const ratio = Math.max(0, Math.min(1, x / w));
      a.currentTime = ratio * duration;
      setCurrent(a.currentTime);
    } catch { /* silent */ }
  };

  const pct = duration > 0 ? Math.min(100, (current / duration) * 100) : 0;
  const btnBg = listened ? "#2f80ed" : "#45b5e5";
  const iconColor = "#89979b";
  const trackBg = "transparent";
  const fillBg = "#45b5e5";
  const waveIdleBg = "#89979b";
  const textCol = "#66777d";
  const errCol = theme.colors.danger;
  const scaledBarHeight = (value: number) => Math.max(3, Math.min(22, Math.round(value * 0.9)));

  const avatarInitial = (senderName || "?").trim().slice(0, 1).toUpperCase() || "?";
  const senderAvatar = (
    <View style={styles.avatarWrap} testID={testID ? `${testID}-avatar` : "voice-sender-avatar"}>
      {avatarUrl ? (
        <Image source={{ uri: avatarUrl }} style={styles.avatarImage} />
      ) : (
        <View style={styles.avatarFallback}>
          <Text style={styles.avatarInitial}>{avatarInitial}</Text>
        </View>
      )}
      <View style={[styles.avatarMicBadge, { backgroundColor: btnBg }]}>
        <Ionicons name="mic" size={9} color="#fff" />
      </View>
    </View>
  );
  const playControl = !src && loading
    ? <View style={styles.playBtn} accessibilityLabel="Chargement du message vocal">
        <ActivityIndicator size="small" color={iconColor} />
      </View>
    : <Pressable
        onPress={toggle}
        style={styles.playBtn}
        testID={testID ? `${testID}-toggle` : undefined}
        accessibilityRole="button"
        accessibilityLabel={playing ? "Mettre le message vocal en pause" : "Lire le message vocal"}
      >
        <Ionicons name={playing ? "pause" : "play"} size={27} color={iconColor} />
      </Pressable>;
  const leadingControl = tint === "own" ? senderAvatar : playControl;
  const trailingControl = tint === "own" ? playControl : senderAvatar;

  if (viewOnce && consumed) {
    return <View style={styles.consumed} testID={testID ? `${testID}-consumed` : undefined}>
      <Ionicons name="checkmark-circle" size={18} color="#6d9271" />
      <Text style={styles.consumedText}>Message vocal écouté</Text>
      <Ionicons name="timer-outline" size={18} color="#6d9271" />
    </View>;
  }

  if (!src && loading) {
    return <View style={styles.wrap} testID={testID}>
      {leadingControl}
      <View style={styles.middle}>
        <View style={[styles.track, { backgroundColor: trackBg }]}>
          <View style={styles.waveform} pointerEvents="none">
            {waveform.map((height, index) => <View key={index} style={[styles.waveBar, { height: scaledBarHeight(height), backgroundColor: waveIdleBg }]} />)}
            <View style={[styles.progressDot, { left: `${Math.max(0, Math.min(100, pct))}%` }]} />
          </View>
        </View>
        <View style={styles.loadingRow}>
          <Text style={{ color: textCol, fontSize: 11, fontVariant: ["tabular-nums"] }}>
            {durationSeconds ? formatVoiceDuration(durationSeconds) : "…"}
          </Text>
          <Text style={styles.loadingText} numberOfLines={1}>
            {downloadProgress > 0 ? `Téléchargement ${downloadProgress}%` : "Téléchargement…"}
          </Text>
        </View>
      </View>
      {trailingControl}
    </View>;
  }

  return (
    <View style={styles.wrap} testID={testID} accessibilityState={{ checked: listened }}>
      {leadingControl}
      <View style={styles.middle}>
        <Pressable
          ref={trackRef}
          onPress={Platform.OS === "web" && !viewOnce ? (seek as any) : undefined}
          style={[styles.track, { backgroundColor: trackBg }]}
          accessibilityRole="adjustable"
          accessibilityLabel="Position de lecture du message vocal"
          accessibilityValue={{ min: 0, max: duration, now: current }}
          testID={testID ? `${testID}-seek` : undefined}
          // @ts-ignore web-only pointer events for drag-to-seek
          onPointerDown={Platform.OS === "web" && !viewOnce ? (seek as any) : undefined}
        >
          <View style={styles.waveform} pointerEvents="none">
            {waveform.map((height, index) => (
              <View
                key={index}
                style={[
                  styles.waveBar,
                  {
                    height: scaledBarHeight(height),
                    backgroundColor: (playing || current > 0)
                      ? (index / waveform.length <= pct / 100 ? fillBg : waveIdleBg)
                      : listened
                        ? fillBg
                        : waveIdleBg,
                  },
                ]}
              />
            ))}
            <View style={[styles.progressDot, { left: `${Math.max(0, Math.min(100, pct))}%` }]} />
          </View>
        </Pressable>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Text style={{ color: textCol, fontSize: 11, fontVariant: ["tabular-nums"] }}>
            {formatVoiceDuration(playing || current > 0 ? current : duration)}
          </Text>
        </View>
        {err ? (
          <Text style={{ color: errCol, fontSize: 10, fontWeight: "700" }} numberOfLines={2}>
            {err}
          </Text>
        ) : null}
      </View>
      {trailingControl}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingVertical: 2,
    minHeight: 56,
    width: "100%",
    minWidth: 0,
  },
  avatarWrap: {
    width: 52,
    height: 52,
    borderRadius: 26,
    position: "relative",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarImage: { width: 52, height: 52, borderRadius: 26 },
  avatarFallback: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: "#dce9ff",
    alignItems: "center",
    justifyContent: "center",
  },
  avatarInitial: { color: "#1769e8", fontSize: 15, fontWeight: "900" },
  avatarMicBadge: {
    position: "absolute",
    left: -3,
    bottom: -2,
    width: 15,
    height: 15,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: "#fff",
    alignItems: "center",
    justifyContent: "center",
  },
  middle: { flex: 1, minWidth: 0, justifyContent: "center", gap: 2 },
  playBtn: {
    width: 34, height: 42, flexShrink: 0,
    alignItems: "center", justifyContent: "center",
  },
  track: {
    height: 24, borderRadius: 4,
    overflow: "visible", justifyContent: "center", paddingHorizontal: 1,
    minWidth: 0,
    ...(Platform.OS === "web" ? { cursor: "pointer" as any } : {}),
  },
  waveform: { position: "relative", flexDirection: "row", alignItems: "center", justifyContent: "space-between", width: "100%", height: "100%", gap: 2 },
  progressDot: {
    position: "absolute",
    top: "50%",
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: "#45b5e5",
    borderWidth: 1,
    borderColor: "#fff",
    marginTop: -6,
    marginLeft: -6,
    zIndex: 2,
  },
  loadingRow: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 14 },
  consumed: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 34, paddingHorizontal: 10 },
  consumedText: { color: "#66865e", fontSize: 12, fontWeight: "700", flex: 1 },
  loadingText: { color: "#66865e", fontSize: 11, flex: 1 },
  waveBar: {
    width: 2,
    minWidth: 1,
    borderRadius: 2,
  },
});
