import { useCallback, useRef } from "react";
import { AppState, Platform } from "react-native";
import { useFocusEffect } from "expo-router";

/**
 * Keeps the visible screen up to date: on return to the screen or the app, when
 * the connection comes back, and every `intervalMs` while it stays open.
 * `refresh` must be silent (no spinner, no alert, keep data on failure).
 */
export function useLiveRefresh(refresh: () => Promise<unknown>, intervalMs = 5000, enabled = true) {
  const latest = useRef(refresh);
  latest.current = refresh;
  const running = useRef(false);
  const visited = useRef(false);

  useFocusEffect(useCallback(() => {
    if (!enabled) return;
    let visible = AppState.currentState !== "background";
    const run = () => {
      const hidden = Platform.OS === "web" && typeof document !== "undefined"
        ? document.visibilityState === "hidden"
        : !visible;
      if (hidden || running.current) return;
      running.current = true;
      Promise.resolve(latest.current()).catch(() => {}).finally(() => { running.current = false; });
    };
    // The first visit is already loaded by the screen itself.
    if (visited.current) run();
    visited.current = true;
    const timer = setInterval(run, intervalMs);
    const appState = AppState.addEventListener("change", (state) => {
      visible = state === "active";
      if (visible) run();
    });
    const web = Platform.OS === "web" && typeof window !== "undefined";
    if (web) window.addEventListener("online", run);
    return () => {
      clearInterval(timer);
      appState.remove();
      if (web) window.removeEventListener("online", run);
    };
  }, [intervalMs, enabled]));
}
