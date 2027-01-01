import { PlatformError, type Bytes } from "@lapisui/capability-types";
import type { SigningKey } from "../../signing.ts";

interface Store {
  readSecret(id: string): Promise<Bytes | null>;
  /** False if another creator already stored the key. */
  writeSecret(id: string, bytes: Uint8Array): Promise<boolean>;
  removeSecret(id: string): Promise<void>;
}

async function load(store: Store, id: string) {
  const bytes = await store.readSecret(id);
  if (!bytes) return null;
  try {
    const privateKey = await crypto.subtle.importKey("pkcs8", bytes, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    // Our Web Crypto writer ends ECPrivateKey with [1] BIT STRING. Only copy the validated public point.
    if (bytes.length !== 138 || bytes.subarray(-70, -64).toHex() !== "a14403420004") throw new PlatformError("KEY_INVALIDATED");
    return { privateKey, publicKey: bytes.slice(-65) };
  } catch { throw new PlatformError("KEY_INVALIDATED"); }
  finally { bytes.fill(0); }
}

async function generate() {
  try {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const bytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
    return { publicKey, bytes };
  } catch { throw new PlatformError("INTERNAL"); }
}

export function signer(store: Store) {
  async function getSigningKey(id: string): Promise<SigningKey | null> {
    const key = await load(store, id);
    return key && { publicKey: key.publicKey, protection: "keychain" };
  }

  async function createSigningKey(id: string): Promise<SigningKey> {
    const found = await getSigningKey(id);
    if (found) return found;
    const { publicKey, bytes } = await generate();
    try {
      if (await store.writeSecret(id, bytes)) return { publicKey, protection: "keychain" };
    } finally { bytes.fill(0); }
    const winner = await getSigningKey(id);
    if (!winner) throw new PlatformError("KEY_INVALIDATED");
    return winner;
  }

  async function sign(id: string, data: Uint8Array): Promise<Bytes> {
    const message = data.slice();
    try {
      const key = await load(store, id);
      if (!key) throw new PlatformError("KEY_INVALIDATED");
      try { return new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, message)); }
      catch { throw new PlatformError("INTERNAL"); }
    } finally { message.fill(0); }
  }
  return { getSigningKey, createSigningKey, sign, deleteSigningKey: (id: string) => store.removeSecret(id) };
}
