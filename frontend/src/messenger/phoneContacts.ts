import { Platform } from "react-native";

export type DevicePhoneContact = {
  contactId: string;
  name: string;
  phone: string;
};

export type NativeChatAction = {
  contactId: string;
  name: string;
  phone: string;
  username: string;
};

type PermissionResult = {
  read: "granted" | "denied" | "prompt" | "unsupported";
};

type NativePhoneContactsPlugin = {
  checkPermission: () => Promise<PermissionResult>;
  requestPermission: () => Promise<PermissionResult>;
  readPhoneContacts: () => Promise<{ contacts: DevicePhoneContact[] }>;
  syncChatActions: (options: { matches: NativeChatAction[] }) => Promise<{ contactsScanned: number; matches: number; syncScheduled: boolean }>;
};

function getPlugin(): NativePhoneContactsPlugin | null {
  if (Platform.OS !== "web" || typeof window === "undefined") return null;
  if ((window as any).Capacitor?.getPlatform?.() !== "android") return null;
  return (window as any).__SPV_PHONE_CONTACTS__ || null;
}

export function isNativePhoneContactsAvailable(): boolean {
  return !!getPlugin();
}

export async function checkPhoneContactsPermission(): Promise<PermissionResult> {
  const plugin = getPlugin();
  if (!plugin) return { read: "unsupported" };
  return plugin.checkPermission();
}

export async function requestPhoneContactsPermission(): Promise<PermissionResult> {
  const plugin = getPlugin();
  if (!plugin) throw new Error("L’intégration Contacts est disponible dans l’application Android SPILOVEURE.");
  return plugin.requestPermission();
}

export async function readDevicePhoneContacts(): Promise<DevicePhoneContact[]> {
  const plugin = getPlugin();
  if (!plugin) throw new Error("L’intégration Contacts est disponible dans l’application Android SPILOVEURE.");
  const result = await plugin.readPhoneContacts();
  return Array.isArray(result?.contacts) ? result.contacts : [];
}

export async function syncNativeChatActions(matches: NativeChatAction[]) {
  const plugin = getPlugin();
  if (!plugin) throw new Error("L’intégration Contacts est disponible dans l’application Android SPILOVEURE.");
  return plugin.syncChatActions({ matches });
}
