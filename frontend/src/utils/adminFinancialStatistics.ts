export type AdminFinancialStatistics = {
  [key: string]: unknown;
};

export type AdminFinancialStatisticsState = {
  data: AdminFinancialStatistics | null;
  error: string | null;
  loading: boolean;
};

/**
 * Load admin financial statistics with a bounded wait and explicit terminal
 * states. The request signal lets fetch stop when the UI timeout is reached.
 */
export async function loadAdminFinancialStatistics(
  fetchStatistics: (signal: AbortSignal) => Promise<AdminFinancialStatistics>,
  update: (state: AdminFinancialStatisticsState) => void,
  timeoutMs = 30_000,
): Promise<void> {
  update({ data: null, error: null, loading: true });
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let data: AdminFinancialStatistics | null = null;
  let error: string | null = null;

  try {
    const timeoutError = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        controller.abort();
        reject(new Error("Le serveur met trop de temps à répondre. Vérifiez votre connexion puis réessayez."));
      }, timeoutMs);
    });
    data = await Promise.race([fetchStatistics(controller.signal), timeoutError]);
    if (!data || typeof data !== "object") {
      throw new Error("Le serveur a renvoyé une réponse de statistiques invalide.");
    }
  } catch (caught: any) {
    const detail = typeof caught?.detail === "string" ? caught.detail.trim() : "";
    const message = typeof caught?.message === "string" ? caught.message.trim() : "";
    error = detail || message || "Impossible de charger les statistiques financières. Vérifiez votre connexion puis réessayez.";
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
    update({ data, error, loading: false });
  }
}
