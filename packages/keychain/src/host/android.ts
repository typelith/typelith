// Android: @lapisui/keychain, items under keys that need no prompt (android-store.ts). A missing / invalidated key with a ciphertext present is
// KEY_INVALIDATED, a tampered blob CORRUPT. 0 permissions; `interaction: "allow"` has no prompt to show here (biometric gating is
// @lapisui/keychain/biometric). `whenUnlocked*` uses setUnlockedDeviceRequired (a separate key); `*ThisDeviceOnly` is what the no-backup
// directory already gives.
import { passwordOf, withPassword } from "./password.js";
import type * as Contract from "../contract.ts";
import type { Bytes } from "@lapisui/capability-types";
import { checkSize, java, keyAlias, unlockedOnly, withEitherKey } from "./android-map.js";
import { decrypt, decryptor, encryptor, readItem, removeItem, slot, writeItem, type Store } from "./android-store.js";

const STORE: Store = { root: "lith-keychain", biometric: false, alias: keyAlias };

async function putBytes(account: string, bytes: Uint8Array, opts: Contract.KeychainOptions | undefined): Promise<void> {
  checkSize(bytes);
  const at = slot(STORE, account, opts), unlocked = unlockedOnly(opts);
  java(() => {
    const cipher = encryptor(at, unlocked);
    try { writeItem(at, cipher, bytes, unlocked); } finally { void cipher.close(); }
  });
}

async function readBytes(account: string, opts: Contract.KeychainOptions | undefined): Promise<Bytes | null> {
  const at = slot(STORE, account, opts);
  return java(() => {
    const item = readItem(at);
    if (item === null) return null;
    return withEitherKey(unlockedOnly(opts), unlocked => java(() => {
      const cipher = decryptor(at, unlocked, item.iv);
      try { return cipher === undefined ? undefined : decrypt(at, cipher, item.ciphertext); } finally { void cipher?.close(); }
    }), item.unlocked);
  });
}

export const getBytes: typeof Contract.getBytes = readBytes;
export const getPassword: typeof Contract.getPassword = async (account, opts) => passwordOf(await readBytes(account, opts));
export const setBytes: typeof Contract.setBytes = putBytes;
export const setPassword: typeof Contract.setPassword = (account, password, opts) => withPassword(password, bytes => putBytes(account, bytes, opts));
export const deleteItem: typeof Contract.deleteItem = async (account, opts) => { removeItem(slot(STORE, account, opts)); };
