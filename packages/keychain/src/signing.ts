import type { Bytes } from "@lapisui/capability-types";
import * as host from "#host/signing";
export { PlatformError } from "@lapisui/capability-types";

/** Device-local ECDSA P-256. Browsers may evict the origin's IndexedDB, including this key. */
export interface SigningKey {
  /** Uncompressed SEC1 point, 04 followed by 32-byte X and Y. */
  publicKey: Bytes;
  /** Who signs: secure hardware, the system in software, or this package using the unlocked keyring. */
  protection: "hardware" | "system" | "keychain";
}

/** Returns the existing key if present. Never rotates a key. */
export const createSigningKey: (id: string) => Promise<SigningKey> = host.createSigningKey;
export const getSigningKey: (id: string) => Promise<SigningKey | null> = host.getSigningKey;
/** SHA-256, then ECDSA. Returns r || s (two unsigned 32-byte big-endian integers).
 * A missing key rejects with KEY_INVALIDATED. Unlock the device or keyring before retrying LOCKED. */
export const sign: (id: string, data: Uint8Array) => Promise<Bytes> = host.sign;
/** Idempotent, including when the id is absent. */
export const deleteSigningKey: (id: string) => Promise<void> = host.deleteSigningKey;
