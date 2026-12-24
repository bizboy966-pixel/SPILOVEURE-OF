import type { Conversation } from "./types";

export type ConversationPage = {
  items: Conversation[];
  next_cursor: string | null;
};

export type ConversationPageFetcher = (
  cursor: string | undefined,
  limit: number,
) => Promise<ConversationPage>;

export function mergeConversationRows(
  existing: Conversation[],
  incoming: Conversation[],
): Conversation[] {
  const rowsById = new Map(existing.map(row => [row.id, row]));
  for (const row of incoming) rowsById.set(row.id, row);
  return [...rowsById.values()];
}

export async function loadConversationPages(
  fetchPage: ConversationPageFetcher,
  onPage: (pageRows: Conversation[]) => void | Promise<void>,
  pageSize = 50,
): Promise<Conversation[]> {
  const rowsById = new Map<string, Conversation>();
  let cursor: string | undefined;
  const visitedCursors = new Set<string>();

  while (true) {
    const page = await fetchPage(cursor, pageSize);
    if (!page || !Array.isArray(page.items)
      || (page.next_cursor !== null && typeof page.next_cursor !== "string")) {
      throw new Error("Réponse de pagination des conversations invalide.");
    }
    const pageRows = mergeConversationRows([], page.items);
    for (const row of pageRows) rowsById.set(row.id, row);
    await onPage(pageRows);

    if (!page.next_cursor) return [...rowsById.values()];
    if (visitedCursors.has(page.next_cursor)) {
      throw new Error("La pagination des conversations n’a pas avancé. Réessayez.");
    }
    visitedCursors.add(page.next_cursor);
    cursor = page.next_cursor;
  }
}
