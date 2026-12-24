export function getConversationListScrollStorageKey(
  userId: string,
  filter: string,
  archived: boolean,
  query: string,
): string {
  return `spv_messenger_scroll_v2:${encodeURIComponent(userId)}:${archived ? "archived" : "active"}:${encodeURIComponent(filter)}:${encodeURIComponent(query.trim().toLocaleLowerCase())}`;
}

export function normalizeConversationListScrollOffset(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}

export type ConversationListScrollState = {
  offset: number;
  userScrolled: boolean;
};

export function normalizeConversationListScrollState(value: unknown): ConversationListScrollState {
  if (!value || typeof value !== "object") return { offset: 0, userScrolled: false };
  const state = value as Partial<ConversationListScrollState>;
  if (state.userScrolled !== true) return { offset: 0, userScrolled: false };
  return { offset: normalizeConversationListScrollOffset(state.offset), userScrolled: true };
}
