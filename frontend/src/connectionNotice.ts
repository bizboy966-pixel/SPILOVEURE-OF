export type Link = "online" | "weak" | "offline";
export type Notice = "offline" | "weak" | "restored" | null;

export const NOTICE_MS = 4000;

/**
 * What to announce when the link changes. Only a change is announced: a link
 * that stays weak is mentioned once, and a normal one is never mentioned.
 */
export function connectionNotice(before: Link, now: Link): Notice {
  if (now === "offline") return "offline";
  if (now === before) return null;
  return now === "weak" ? "weak" : "restored";
}
