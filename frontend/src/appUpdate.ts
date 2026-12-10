export const BUILD_INFO_PATH = "/build-info.json";

export function isNewBuildAvailable(
  currentBuildId: string | null | undefined,
  publishedBuildId: string | null | undefined,
): boolean {
  return Boolean(currentBuildId && publishedBuildId && currentBuildId !== publishedBuildId);
}

export async function fetchPublishedBuildId(
  fetcher: typeof fetch = fetch,
): Promise<string | null> {
  try {
    const response = await fetcher(BUILD_INFO_PATH, {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!response.ok) return null;
    const payload = await response.json() as { build_id?: unknown };
    return typeof payload?.build_id === "string" && payload.build_id.trim()
      ? payload.build_id
      : null;
  } catch {
    return null;
  }
}
