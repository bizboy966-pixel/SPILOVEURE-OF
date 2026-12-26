import { Platform } from "react-native";
import { storage } from "@/src/utils/storage";
import { publishChatLockState } from "./chatOrigin";

const ITERATIONS = 220_000;
const encoder = new TextEncoder();

function accessCodeKey(userId: string) {
  return `spv.chat.access-code.${userId}`;
}

function toHex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string) {
  const result = new Uint8Array(value.length / 2);
  for (let index = 0; index < result.length; index += 1) {
    result[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return result;
}

function secureCrypto() {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.subtle || !cryptoApi.getRandomValues) {
    throw new Error("Le code d’accès exige une connexion sécurisée compatible avec Web Crypto.");
  }
  return cryptoApi;
}

async function derive(pin: string, salt: Uint8Array) {
  const cryptoApi = secureCrypto();
  const material = await cryptoApi.subtle.importKey("raw", encoder.encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await cryptoApi.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
    material,
    256,
  );
  return new Uint8Array(bits);
}

function constantTimeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

export async function hasChatAccessCode(userId: string) {
  const record = await storage.secureGet(accessCodeKey(userId), "");
  void publishChatLockState();
  return Boolean(record);
}

export async function saveChatAccessCode(userId: string, pin: string) {
  if (!/^\d{6}$/.test(pin)) throw new Error("Choisissez un code de six chiffres.");
  let record: string;
  if (Platform.OS !== "web") {
    // SecureStore uses Keychain / EncryptedSharedPreferences on native.
    record = `secure:${pin}`;
  } else {
    const cryptoApi = secureCrypto();
    const salt = cryptoApi.getRandomValues(new Uint8Array(16));
    const hash = await derive(pin, salt);
    record = `pbkdf2:${toHex(salt)}:${toHex(hash)}`;
  }
  const saved = await storage.secureSet(accessCodeKey(userId), record);
  if (!saved) throw new Error("Impossible d’enregistrer le code sur cet appareil.");
  await publishChatLockState();
}

export async function verifyChatAccessCode(userId: string, pin: string) {
  const record = await storage.secureGet(accessCodeKey(userId), "");
  if (!record) return false;
  if (record.startsWith("secure:")) {
    return constantTimeEqual(record.slice("secure:".length), pin);
  }
  const [, saltHex, expectedHex] = record.split(":");
  if (!saltHex || !expectedHex) return false;
  const actual = await derive(pin, fromHex(saltHex));
  return constantTimeEqual(toHex(actual), expectedHex);
}

export async function removeChatAccessCode(userId: string) {
  const removed = await storage.secureRemove(accessCodeKey(userId));
  await publishChatLockState();
  return removed;
}
