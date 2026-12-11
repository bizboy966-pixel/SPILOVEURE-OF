import type { ConversationScrollPosition } from "./types";

export function findConversationScrollAnchor(
  layouts: Map<string, number>,
  scrollOffset: number,
): ConversationScrollPosition | null {
  if (!Number.isFinite(scrollOffset) || layouts.size === 0) return null;
  const ordered = [...layouts.entries()]
    .filter(([, y]) => Number.isFinite(y))
    .sort((a, b) => a[1] - b[1]);
  if (!ordered.length) return null;
  const anchor = ordered.reduce((current, entry) =>
    entry[1] <= scrollOffset && entry[1] >= current[1] ? entry : current,
  ordered[0]);
  return {
    message_id: anchor[0],
    offset: Math.max(0, scrollOffset - anchor[1]),
    at_bottom: false,
  };
}

export function getConversationScrollY(
  position: ConversationScrollPosition,
  layouts: Map<string, number>,
): number | null {
  if (!position.message_id) return null;
  const y = layouts.get(position.message_id);
  return y !== undefined && Number.isFinite(y)
    ? Math.max(0, y + Math.max(0, position.offset))
    : null;
}
