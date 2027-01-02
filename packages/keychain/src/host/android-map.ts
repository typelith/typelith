// The pure part of @lapisui/keychain on Android (android.ts; unit-tested without a device): names, the ciphertext envelope and the
// Java exception class tables mapped onto the contract's error codes.
import { PlatformError, type PlatformErrorCode } from "@lapisui/capability-types";
import type * as Contract from "../contract.ts";

export const KEY_PURPOSE_ENCRYPT_DECRYPT = 3; // KeyProperties.PURPOSE_ENCRYPT | PURPOSE_DECRYPT
export const KEY_PURPOSE_SIGN = 4; // KeyProperties.PURPOSE_SIGN
export const ENCRYPT_MODE = 1; // Cipher.ENCRYPT_MODE
export const DECRYPT_MODE = 2; // Cipher.DECRYPT_MODE
export const GCM_TAG_BITS = 128;
const VERSION = 1, VERSION_UNLOCKED = 2, VERSION_ANY = 3;
const MAX_ITEM_BYTES = 1 << 20;

const hex = (bytes: Uint8Array): string => [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
const utf8 = new TextEncoder();

/** The service namespace of an item: the caller's `service`, else the application id (one key and one directory per service). */
export function serviceOf(opts: Contract.KeychainOptions | undefined, appId: string): string {
  return opts?.service !== undefined && opts.service !== "" ? opts.service : appId;
}
/** The AndroidKeyStore alias of a service's AES key. */
export const keyAlias = (service: string, unlockedOnly: boolean): string => `lith.keychain.${unlockedOnly ? "unlocked" : "default"}.${hex(utf8.encode(service))}`;
/** Directory / file names: hex of the UTF-8, so no account name can name a path. A file name holds 255 bytes: a longer name goes
 *  on over directories, which end in "-" as no hex does. */
export const serviceDir = (service: string): string => hex(utf8.encode(service)).replace(/.{200}(?=.{51})/g, "$&-/");
export const accountFile = (account: string): string => {
  if (account === "") throw new PlatformError("UNSUPPORTED_OPTION", "keychain: the account must not be empty");
  return serviceDir(account);
};
/** `whenUnlocked*` items need an unlocked device to use the key (setUnlockedDeviceRequired). */
export const unlockedOnly = (opts: Contract.KeychainOptions | undefined): boolean => opts?.accessibility === "whenUnlocked" || opts?.accessibility === "whenUnlockedThisDeviceOnly";
/** Deletes an item. `File.delete` tells of a failure with false, as it does when another call was first. */
export function deleteFile(file: { exists(): boolean; delete_(): boolean }): void {
  if (file.exists() && !file.delete_() && file.exists()) throw new PlatformError("INTERNAL", "the keychain item could not be deleted");
}
/** What the GCM tag authenticates besides the data: the item's own slot, so a blob copied to another account does not decrypt. */
export const aad = (service: string, account: string): Uint8Array => utf8.encode(`lith.keychain\0${service}\0${account}`);

/** [version u8][iv length u8][iv][ciphertext + tag]. The version also tells which of the service's keys it is under, when `unlocked` does: 2 the
 *  one for an unlocked device, 3 the other; 1, all that earlier versions wrote, does not say. */
export function seal(iv: Uint8Array, ciphertext: Uint8Array, unlocked?: boolean): Uint8Array {
  if (iv.length > 255) throw new PlatformError("INTERNAL", "iv too long");
  const out = new Uint8Array(2 + iv.length + ciphertext.length);
  out[0] = unlocked === undefined ? VERSION : unlocked ? VERSION_UNLOCKED : VERSION_ANY;
  out[1] = iv.length;
  out.set(iv, 2);
  out.set(ciphertext, 2 + iv.length);
  return out;
}
export function open(blob: Uint8Array): { iv: Uint8Array; ciphertext: Uint8Array; unlocked?: boolean } {
  const version = blob[0] ?? 0;
  if (blob.length < 3 || version < VERSION || version > VERSION_ANY || blob[1] === 0 || blob.length < 2 + blob[1]! + 16) throw new PlatformError("CORRUPT", "not a keychain item");
  const n = blob[1]!;
  const item = { iv: blob.slice(2, 2 + n), ciphertext: blob.slice(2 + n) };
  return version === VERSION ? item : { ...item, unlocked: version === VERSION_UNLOCKED };
}
export const checkSize = (bytes: Uint8Array): void => { if (bytes.length > MAX_ITEM_BYTES) throw new PlatformError("TOO_LARGE"); };

/** Java exception class names -> PlatformErrorCode for @lapisui/keychain and @lapisui/keychain/biometric. */
export const KEYCHAIN_ERRORS: Readonly<Record<string, PlatformErrorCode>> = {
  // An authenticated key cannot be generated while no biometric is enrolled.
  "java.security.InvalidAlgorithmParameterException": "HARDWARE_UNAVAILABLE",
  "android.security.keystore.UserNotAuthenticatedException": "SYSTEM_POLICY",
  "android.security.keystore.KeyPermanentlyInvalidatedException": "KEY_INVALIDATED",
  "java.security.InvalidKeyException": "KEY_INVALIDATED",
  "java.security.KeyStoreException": "KEY_INVALIDATED",
  "javax.crypto.AEADBadTagException": "CORRUPT",
  "javax.crypto.BadPaddingException": "CORRUPT",
  "javax.crypto.IllegalBlockSizeException": "CORRUPT",
};

/** Java exception class names -> PlatformErrorCode for @lapisui/keychain/signing. */
export const SIGNING_ERRORS: Readonly<Record<string, PlatformErrorCode>> = {
  ...KEYCHAIN_ERRORS,
  "android.security.keystore.UserNotAuthenticatedException": "LOCKED",
  "java.security.UnrecoverableKeyException": "KEY_INVALIDATED",
  "java.security.SignatureException": "KEY_INVALIDATED",
  "java.security.spec.InvalidKeySpecException": "KEY_INVALIDATED",
  "java.lang.UnsupportedOperationException": "UNSUPPORTED_OS",
  "java.security.NoSuchAlgorithmException": "UNSUPPORTED_OS",
  "java.security.NoSuchProviderException": "UNSUPPORTED_OS",
  "java.security.InvalidAlgorithmParameterException": "UNSUPPORTED_OS",
  "java.security.ProviderException": "UNSUPPORTED_OS",
};

/** Only legacy items omit the selector. For these, `decrypt` is tried with
 *  the key `first` names, then with the other. It answers undefined when there is no such key. CORRUPT is also what the wrong key says, so any
 *  other failure goes before it. */
export function withEitherKey<T>(first: boolean, decrypt: (unlockedOnly: boolean) => T | undefined, stored?: boolean): T {
  const failures: unknown[] = [];
  for (const unlocked of stored === undefined ? [first, !first] : [stored]) {
    try {
      const plain = decrypt(unlocked);
      if (plain !== undefined) return plain;
    } catch (error) {
      failures.push(error);
    }
  }
  const wrongKey = (error: unknown): boolean => error instanceof PlatformError && error.code === "CORRUPT";
  throw failures.find(error => !wrongKey(error)) ?? failures[0] ?? new PlatformError("KEY_INVALIDATED", "the AndroidKeyStore key of this service is gone");
}
