/**
 * Maps Unicode emojis to Google's official Noto Animated Emoji WebP assets
 * (real animated illustrations: burning fire, smiling/laughing faces, beating heart, etc.).
 */

const NOTO_ANIMATED_BASE = "https://fonts.gstatic.com/s/e/notoemoji/latest";

export function splitEmojiGraphemes(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const compact = trimmed.replace(/\s+/g, "");
  if (typeof Intl !== "undefined" && typeof (Intl as any).Segmenter === "function") {
    const segmenter = new (Intl as any).Segmenter("fr", { granularity: "grapheme" });
    return Array.from(segmenter.segment(compact), (part: any) => String(part.segment)).filter(Boolean);
  }
  return Array.from(compact);
}

export function emojiToNotoCodepoint(emoji: string): string {
  const points: string[] = [];
  for (const ch of Array.from(emoji)) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    // Noto Animated Emoji URLs omit variation selector-16 (0xfe0f).
    if (cp === 0xfe0f) continue;
    points.push(cp.toString(16));
  }
  return points.join("_");
}

export function notoAnimatedEmojiUrl(emoji: string): string | null {
  const codepoint = emojiToNotoCodepoint(emoji);
  if (!codepoint) return null;
  return `${NOTO_ANIMATED_BASE}/${codepoint}/512.webp`;
}
