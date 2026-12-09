import type { Conversation } from "./types";

/**
 * Orders conversations so unread discussions always stay at the top.
 * Once a discussion is opened/read (unread === 0), it immediately moves below
 * all remaining unread discussions.
 */
export function sortConversations(rows: Conversation[]): Conversation[] {
  return [...rows].sort((a, b) => {
    const aUnread = a.unread > 0 ? 1 : 0;
    const bUnread = b.unread > 0 ? 1 : 0;
    if (bUnread !== aUnread) return bUnread - aUnread;

    const aPinned = a.pinned ? 1 : 0;
    const bPinned = b.pinned ? 1 : 0;
    if (bPinned !== aPinned) return bPinned - aPinned;

    const aTime = Date.parse(a.updated_at || "");
    const bTime = Date.parse(b.updated_at || "");
    if (Number.isFinite(aTime) && Number.isFinite(bTime) && bTime !== aTime) {
      return bTime - aTime;
    }
    return (b.updated_at || "").localeCompare(a.updated_at || "");
  });
}
