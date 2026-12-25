export type RealtimeRefreshScheduler = {
  schedule: (updateVersion?: boolean) => void;
  cancel: () => void;
};

export function createRealtimeRefreshScheduler(
  refresh: () => void,
  updateVersion: () => void,
  delayMs = 120,
): RealtimeRefreshScheduler {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let shouldUpdateVersion = false;

  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    shouldUpdateVersion = false;
  };

  return {
    schedule(needsVersionUpdate = false) {
      shouldUpdateVersion ||= needsVersionUpdate;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const update = shouldUpdateVersion;
        shouldUpdateVersion = false;
        if (update) updateVersion();
        refresh();
      }, delayMs);
    },
    cancel,
  };
}
