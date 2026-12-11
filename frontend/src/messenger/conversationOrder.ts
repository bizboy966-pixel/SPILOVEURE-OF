import type { Conversation } from "./types";

/**
 * Keep pinned discussions above all others, then prioritize unread discussions.
 * Read discussions otherwise stay ordered by their most recent activity.
 */
export function sortConversations(rows: Conversation[]): Conversation[] {
  return [...rows].sort((a, b) => {
    const aPinned = a.pinned ? 1 : 0;
    const bPinned = b.pinned ? 1 : 0;
    if (bPinned !== aPinned) return bPinned - aPinned;

    const aUnread = a.unread > 0 ? 1 : 0;
    const bUnread = b.unread > 0 ? 1 : 0;
    if (bUnread !== aUnread) return bUnread - aUnread;

    const aTime = Date.parse(a.updated_at || "");
    const bTime = Date.parse(b.updated_at || "");
    if (Number.isFinite(aTime) && Number.isFinite(bTime) && bTime !== aTime) {
      return bTime - aTime;
    }
    return (b.updated_at || "").localeCompare(a.updated_at || "");
  });
}
