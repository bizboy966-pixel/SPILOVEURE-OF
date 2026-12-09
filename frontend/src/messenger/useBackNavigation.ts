import { useEffect, useRef } from "react";
import { BackHandler, Platform } from "react-native";

type BackEntry = {
  id: string;
  onBack: () => void;
};

const stack: BackEntry[] = [];
let nextId = 1;
let ignoringProgrammaticPop = 0;
let listenersBound = false;

function handleSystemBack(): boolean {
  const top = stack.pop();
  if (!top) return false;
  top.onBack();
  return true;
}

function bindGlobalBackListeners() {
  if (listenersBound) return;
  listenersBound = true;
  if (Platform.OS === "web" && typeof window !== "undefined") {
    window.addEventListener("popstate", () => {
      if (ignoringProgrammaticPop > 0) {
        ignoringProgrammaticPop -= 1;
        return;
      }
      handleSystemBack();
    });
  } else if (Platform.OS === "android") {
    BackHandler.addEventListener("hardwareBackPress", () => handleSystemBack());
  }
}

/**
 * Registers an active UI layer (fullscreen viewer, modal, emoji picker, open thread)
 * so the phone/browser Back button steps back one layer instead of exiting the app.
 */
export function useBackLayer(active: boolean, onBack: () => void) {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!active) return;
    bindGlobalBackListeners();
    const id = `spv-back-${nextId++}`;
    const entry: BackEntry = {
      id,
      onBack: () => onBackRef.current(),
    };
    stack.push(entry);
    if (Platform.OS === "web" && typeof window !== "undefined" && window.history?.pushState) {
      try {
        window.history.pushState({ spvBackLayer: id }, "");
      } catch {
        // Ignore restricted history environments.
      }
    }
    return () => {
      const idx = stack.findIndex(item => item.id === id);
      if (idx !== -1) {
        stack.splice(idx, 1);
        if (
          Platform.OS === "web"
          && typeof window !== "undefined"
          && window.history?.state?.spvBackLayer === id
        ) {
          ignoringProgrammaticPop += 1;
          try {
            window.history.back();
          } catch {
            ignoringProgrammaticPop = Math.max(0, ignoringProgrammaticPop - 1);
          }
        }
      }
    };
  }, [active]);
}
