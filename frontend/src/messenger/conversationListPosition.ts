export function getConversationListScrollStorageKey(
  userId: string,
  filter: string,
  archived: boolean,
  query: string,
): string {
  return `spv_messenger_scroll_v1:${encodeURIComponent(userId)}:${archived ? "archived" : "active"}:${encodeURIComponent(filter)}:${encodeURIComponent(query.trim().toLocaleLowerCase())}`;
}

export function normalizeConversationListScrollOffset(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}
