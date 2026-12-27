import { Platform } from "react-native";
import { MessengerScreen } from "../app/(app)/messenger";
import LazyEmojiKeyboard from "./messenger/LazyEmojiKeyboard";

// The Chat and its keyboard are downloaded apart from the application. They are
// fetched quietly after the dashboard so that the tap is immediate.
const SCREENS: Array<() => Promise<unknown>> = [
  MessengerScreen.preload,
  LazyEmojiKeyboard.preload,
];

let started = false;

/** One file at a time, so that it never competes with what the member is doing. */
export async function prefetchScreens(): Promise<void> {
  if (started || Platform.OS !== "web" || typeof window === "undefined") return;
  const connection = (window.navigator as any).connection;
  if (connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType || "")) return;
  started = true;
  for (const load of SCREENS) {
    try {
      await load();
    } catch {
      started = false; // offline: try again on a later visit
      return;
    }
  }
}
