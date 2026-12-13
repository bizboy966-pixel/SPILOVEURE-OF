import { chatVisual } from "./chatVisualTokens";
import { storage } from "@/src/utils/storage";

export type ChatColor = "blue" | "green" | "gold" | "violet" | "rose" | "teal";
export type DisplayNameColor = "default" | ChatColor;
export type ChatWallpaperId = "classic" | "ocean" | "garden" | "lavender" | "sunset";

export type ChatAppearanceSettings = {
  appearance: "light" | "dark";
  message_color: ChatColor;
  font_scale: number;
  wallpaper: ChatWallpaperId;
  display_name_color: DisplayNameColor;
  bubble_radius: number;
};

export type ChatAppearancePatch = Partial<ChatAppearanceSettings>;

export const DEFAULT_CHAT_APPEARANCE: ChatAppearanceSettings = {
  appearance: "light",
  message_color: "green",
  font_scale: 1,
  wallpaper: "classic",
  display_name_color: "default",
  bubble_radius: 10,
};

export type ChatAppearanceKey = keyof ChatAppearanceSettings;
export type ChatAppearanceCache = {
  settings: ChatAppearanceSettings;
  pendingKeys: ChatAppearanceKey[];
};

const APPEARANCE_STORAGE_PREFIX = "spv_chat_appearance_v2:";
const APPEARANCE_KEYS: ChatAppearanceKey[] = [
  "appearance", "message_color", "font_scale", "wallpaper", "display_name_color", "bubble_radius",
];

export function normalizeChatAppearance(value?: Partial<ChatAppearanceSettings>): ChatAppearanceSettings {
  const merged = { ...DEFAULT_CHAT_APPEARANCE, ...value };
  return {
    appearance: merged.appearance === "dark" ? "dark" : "light",
    message_color: CHAT_COLOR_OPTIONS.some(option => option.id === merged.message_color) ? merged.message_color : "green",
    font_scale: Math.min(22 / 16, Math.max(1, Number(merged.font_scale) || 1)),
    wallpaper: CHAT_WALLPAPER_OPTIONS.some(option => option.id === merged.wallpaper) ? merged.wallpaper : "classic",
    display_name_color: DISPLAY_NAME_COLOR_OPTIONS.some(option => option.id === merged.display_name_color) ? merged.display_name_color : "default",
    bubble_radius: Math.min(22, Math.max(10, Number(merged.bubble_radius) || 10)),
  };
}

export async function readChatAppearanceCache(userId: string): Promise<ChatAppearanceCache | null> {
  if (!userId) return null;
  const raw = await storage.getItem<string>(`${APPEARANCE_STORAGE_PREFIX}${userId}`, "");
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ChatAppearanceCache>;
    if (!parsed.settings || typeof parsed.settings !== "object") return null;
    const pendingKeys = Array.isArray(parsed.pendingKeys)
      ? parsed.pendingKeys.filter((key): key is ChatAppearanceKey => APPEARANCE_KEYS.includes(key as ChatAppearanceKey))
      : [];
    return { settings: normalizeChatAppearance(parsed.settings), pendingKeys };
  } catch {
    return null;
  }
}

export async function writeChatAppearanceCache(
  userId: string,
  settings: ChatAppearanceSettings,
  pendingKeys: ChatAppearanceKey[],
) {
  if (!userId) return false;
  const uniqueKeys = [...new Set(pendingKeys)].filter(key => APPEARANCE_KEYS.includes(key));
  return storage.setItem(
    `${APPEARANCE_STORAGE_PREFIX}${userId}`,
    JSON.stringify({ settings: normalizeChatAppearance(settings), pendingKeys: uniqueKeys }),
  );
}

export function mergeChatAppearance(
  serverValue: Partial<ChatAppearanceSettings> | undefined,
  cache: ChatAppearanceCache | null,
): ChatAppearanceSettings {
  if (!cache) return normalizeChatAppearance(serverValue);
  const merged = { ...DEFAULT_CHAT_APPEARANCE, ...serverValue };
  for (const key of APPEARANCE_KEYS) {
    if (cache.pendingKeys.includes(key) || serverValue?.[key] === undefined) {
      merged[key] = cache.settings[key] as never;
    }
  }
  return normalizeChatAppearance(merged);
}

export function confirmedAppearanceKeys(
  patch: ChatAppearancePatch,
  response?: Partial<ChatAppearanceSettings>,
): ChatAppearanceKey[] {
  return (Object.keys(patch) as ChatAppearanceKey[]).filter(key => {
    const actual = response?.[key];
    const expected = patch[key];
    if (typeof actual === "number" && typeof expected === "number") return Math.abs(actual - expected) < 0.0001;
    return actual === expected;
  });
}

export const CHAT_COLOR_OPTIONS: { id: ChatColor; label: string; hex: string; bubble: string; border: string }[] = [
  { id: "blue", label: "Bleu", hex: "#3478d4", bubble: "#dbeafe", border: "#bfd7fb" },
  { id: "green", label: "Vert", hex: "#4f8d48", bubble: chatVisual.sentBubble, border: "#d4e9c7" },
  { id: "gold", label: "Doré", hex: "#c1831e", bubble: "#fff1cc", border: "#ecd9ad" },
  { id: "violet", label: "Violet", hex: "#8057c8", bubble: "#efe4ff", border: "#d9c7fa" },
  { id: "rose", label: "Rose", hex: "#d34c70", bubble: "#ffe3e9", border: "#f4c5d2" },
  { id: "teal", label: "Turquoise", hex: "#128b91", bubble: "#d8f3ef", border: "#b2dfd9" },
];

export const DISPLAY_NAME_COLOR_OPTIONS: { id: DisplayNameColor; label: string; hex: string }[] = [
  { id: "default", label: "Par défaut", hex: chatVisual.ink },
  ...CHAT_COLOR_OPTIONS.map(({ id, label, hex }) => ({ id, label, hex })),
];

export const CHAT_WALLPAPER_OPTIONS: { id: ChatWallpaperId; label: string; colors: [string, string, string] }[] = [
  { id: "classic", label: "Aquarelle", colors: ["#c8f1e7", "#c4e9e9", "#aebbe7"] },
  { id: "ocean", label: "Océan", colors: ["#d8f0fb", "#c6e5f1", "#b9cdea"] },
  { id: "garden", label: "Jardin", colors: ["#e2f0d8", "#d2e9c4", "#b6d6ae"] },
  { id: "lavender", label: "Lavande", colors: ["#eee5fb", "#ddd8f4", "#c6c9ed"] },
  { id: "sunset", label: "Coucher de soleil", colors: ["#ffead8", "#f7d8e2", "#e2d8f3"] },
];

export const CHAT_THEME_OPTIONS: { id: string; label: string; color: ChatColor; wallpaper: ChatWallpaperId }[] = [
  { id: "aquarelle", label: "Aquarelle", color: "green", wallpaper: "classic" },
  { id: "jardin", label: "Jardin", color: "green", wallpaper: "garden" },
  { id: "ocean", label: "Océan", color: "blue", wallpaper: "ocean" },
  { id: "lavande", label: "Lavande", color: "violet", wallpaper: "lavender" },
  { id: "sunset", label: "Coucher de soleil", color: "rose", wallpaper: "sunset" },
  { id: "dore", label: "Doré", color: "gold", wallpaper: "classic" },
  { id: "turquoise", label: "Turquoise", color: "teal", wallpaper: "ocean" },
];

export function getDisplayNameColor(value?: DisplayNameColor): string {
  return DISPLAY_NAME_COLOR_OPTIONS.find(option => option.id === value)?.hex || chatVisual.ink;
}

export function getMessageBubbleColor(value?: ChatColor): string {
  return CHAT_COLOR_OPTIONS.find(option => option.id === value)?.bubble || chatVisual.sentBubble;
}

export function getMessageBubbleBorderColor(value?: ChatColor): string {
  return CHAT_COLOR_OPTIONS.find(option => option.id === value)?.border || "#d4e9c7";
}
