import type { Message } from "./types";

export type HistoryPage = { items: Message[]; has_more: boolean };

// Four server pages cover everything the device keeps for one conversation.
const MAX_PAGES = 4;

function isOlder(a: Message, b: Message): boolean {
  const left = Date.parse(a.created_at), right = Date.parse(b.created_at);
  return left < right || (left === right && a.id < b.id);
}

/**
 * The newest server page laid over what the device holds. Older local messages
 * are kept only when the two touch: a history with a hole in it is never built.
 */
export function mergeRecent(local: Message[], page: Message[], hasMore: boolean): Message[] {
  if (!page.length) return hasMore ? local : [];
  if (!hasMore) return page;
  const ids = new Set(page.map(message => message.id));
  if (!local.some(message => ids.has(message.id))) return page;
  return [...local.filter(message => !ids.has(message.id) && isOlder(message, page[0])), ...page];
}

/**
 * Refresh a history already on the device: the newest page first, then older
 * pages until the server has confirmed everything that was held locally. If the
 * connection drops on the way, the older local messages stay.
 */
export async function syncHistory(
  local: Message[],
  fetchPage: (before?: string) => Promise<HistoryPage>,
): Promise<HistoryPage> {
  const known = local.filter(message => !message.id.startsWith("pending:"));
  const first = await fetchPage();
  let items = first.items;
  let hasMore = first.has_more;
  for (let pages = 1; pages < MAX_PAGES && hasMore && items.length && known.length && isOlder(known[0], items[0]); pages++) {
    let older: HistoryPage;
    try {
      older = await fetchPage(items[0].id);
    } catch {
      return { items: mergeRecent(known, items, hasMore), has_more: hasMore };
    }
    items = [...older.items, ...items];
    hasMore = older.has_more && older.items.length > 0;
  }
  return { items, has_more: hasMore };
}
