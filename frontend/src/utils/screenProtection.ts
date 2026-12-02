type ScreenProtectionBridge = {
  setEnabled(options: { enabled: boolean }): Promise<{ enabled: boolean }>;
};

declare global {
  interface Window {
    __SPV_SCREEN_PROTECTION__?: ScreenProtectionBridge;
  }
}

/** Android Capacitor only. Browser screenshot blocking is not available. */
export async function setScreenProtection(enabled: boolean): Promise<boolean> {
  if (typeof window === "undefined" || !window.__SPV_SCREEN_PROTECTION__) return false;
  try {
    const result = await window.__SPV_SCREEN_PROTECTION__.setEnabled({ enabled });
    return result.enabled === enabled;
  } catch {
    return false;
  }
}
