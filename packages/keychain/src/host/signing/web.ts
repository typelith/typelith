import { PlatformError, webError, type Bytes } from "@lapisui/capability-types";
import type { SigningKey } from "../../signing.ts";

const store = "keys";
function failure(error: unknown): PlatformError {
  if (error instanceof Error && ["NotSupportedError", "DataCloneError", "SecurityError"].includes(error.name))
    return new PlatformError("UNSUPPORTED_OS", error);
  if (error instanceof Error && error.name === "InvalidAccessError") return new PlatformError("KEY_INVALIDATED");
  return webError(error);
}

// Generate outside the transaction. The read and conditional add share one readwrite transaction across tabs.
async function access(id: string, candidate?: CryptoKeyPair | null): Promise<CryptoKeyPair | null> {
  try {
    if (!globalThis.crypto?.subtle || !globalThis.indexedDB) throw new PlatformError("UNSUPPORTED_OS");
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("org.lapis.keychain.SigningKey", 1);
      open.onupgradeneeded = () => open.result.createObjectStore(store);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      return await new Promise<CryptoKeyPair | null>((resolve, reject) => {
        const tx = db.transaction(store, candidate === undefined ? "readonly" : "readwrite");
        const keys = tx.objectStore(store);
        let pair: CryptoKeyPair | null = null;
        tx.oncomplete = () => resolve(pair);
        tx.onabort = () => reject(tx.error);
        if (candidate === null) { keys.delete(id); return; }
        const get = keys.get(id);
        get.onsuccess = () => {
          if (get.result !== undefined) {
            const saved = get.result as CryptoKeyPair;
            if (saved?.privateKey?.type !== "private" || saved.privateKey.extractable !== false || saved.privateKey.algorithm?.name !== "ECDSA" ||
                (saved.privateKey.algorithm as EcKeyAlgorithm).namedCurve !== "P-256" || saved.publicKey?.type !== "public")
              reject(new PlatformError("KEY_INVALIDATED"));
            else pair = saved;
          } else if (candidate) {
            try { keys.add(candidate, id); pair = candidate; }
            catch (error) { reject(error); tx.abort(); }
          }
        };
      });
    } finally { db.close(); }
  } catch (error) { throw failure(error); }
}

async function describe(pair: CryptoKeyPair): Promise<SigningKey> {
  try {
    const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    if (publicKey.length !== 65 || publicKey[0] !== 4) throw new PlatformError("KEY_INVALIDATED");
    return { publicKey, protection: "system" };
  } catch (error) { throw failure(error); }
}

export async function getSigningKey(id: string): Promise<SigningKey | null> {
  const pair = await access(id);
  return pair && describe(pair);
}
export async function createSigningKey(id: string): Promise<SigningKey> {
  const existing = await getSigningKey(id);
  if (existing) return existing;
  try {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    return describe((await access(id, pair))!);
  } catch (error) { throw failure(error); }
}
export async function sign(id: string, data: Uint8Array): Promise<Bytes> {
  const message = data.slice();
  const pair = await access(id);
  if (!pair) throw new PlatformError("KEY_INVALIDATED");
  try { return new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, message)); }
  catch (error) { throw failure(error); }
}
export async function deleteSigningKey(id: string): Promise<void> { await access(id, null); }
