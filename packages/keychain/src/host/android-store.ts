// Android: what @lapisui/keychain and its `biometric` entry share, over the real JNI bridge (@typelith/bindgen-android): an AES-256-GCM key per
// service in the AndroidKeyStore (never exported), the ciphertext of each item in its own file under Context.getNoBackupFilesDir() (not in the
// cloud / device-transfer backup: a restored copy of the ciphertext without its key would never decrypt), written to a temp file and renamed
// (atomic). The GCM tag authenticates the item's slot (service + account). It asks for no permission: the prompt has a binding of its own.
// Installed applications have items: directories, aliases and the envelope (android-map.ts) stay as they are.
import type * as Contract from "../contract.ts";
import { PlatformError, ownBytes, type Bytes } from "@lapisui/capability-types";
import { Cipher, File, FileOutputStream, Files, GCMParameterSpec, KeyGenParameterSpec_Builder, KeyGenerator, KeyStore, type Context, type Key } from "../gen/android.gen.js";
import { applicationContext } from "./android-bridge.js";
import { DECRYPT_MODE, ENCRYPT_MODE, GCM_TAG_BITS, KEY_PURPOSE_ENCRYPT_DECRYPT, aad, accountFile, deleteFile, java, open, seal, serviceDir, serviceOf } from "./android-map.js";

const KEYSTORE = "AndroidKeyStore";
const GCM = "AES/GCM/NoPadding";

export interface Store {
  /** The directory of its items. */
  readonly root: string;
  /** Each use of a key needs a biometric, and enrolling another one ends the key. */
  readonly biometric: boolean;
  alias(service: string, unlocked: boolean): string;
}

/** Where an item is, or would be. */
export interface Slot {
  readonly store: Store;
  readonly app: Context;
  readonly service: string;
  readonly account: string;
  readonly file: string;
}

export function slot(store: Store, account: string, opts: Contract.KeychainOptions | undefined): Slot {
  const app = applicationContext();
  return { store, app, service: serviceOf(opts, app.getPackageName() ?? ""), account, file: accountFile(account) };
}

function keyStore(): KeyStore {
  const ks = KeyStore.getInstance(KEYSTORE);
  if (ks === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  ks.load(undefined, undefined);
  return ks;
}

export function forgetKey(at: Slot, unlocked: boolean): void {
  const ks = keyStore();
  try { ks.deleteEntry(at.store.alias(at.service, unlocked)); } finally { void ks.close(); }
}

/** The service's key; created on first write, never on read (a missing key is then KEY_INVALIDATED, not a fresh unrelated key). */
function secretKey(at: Slot, unlocked: boolean, create: boolean): Key | undefined {
  const alias = at.store.alias(at.service, unlocked), ks = keyStore();
  try {
    if (!ks.containsAlias(alias)) {
      if (!create) return undefined;
      generate(alias, unlocked, at.store.biometric);
    }
    return ks.getKey(alias, undefined);
  } finally {
    void ks.close();
  }
}

function generate(alias: string, unlocked: boolean, biometric: boolean): void {
  const b0 = KeyGenParameterSpec_Builder.init(alias, KEY_PURPOSE_ENCRYPT_DECRYPT);
  const handles = [b0];
  try {
    const step = (b: KeyGenParameterSpec_Builder | undefined): KeyGenParameterSpec_Builder => {
      if (b === undefined) throw new PlatformError("INTERNAL");
      handles.push(b);
      return b;
    };
    let b = step(b0.setBlockModes(["GCM"]));
    b = step(b.setEncryptionPaddings(["NoPadding"]));
    b = step(b.setKeySize(256));
    b = step(b.setRandomizedEncryptionRequired(true));
    if (biometric) {
      b = step(b.setUserAuthenticationRequired(true));
      b = step(b.setInvalidatedByBiometricEnrollment(true));
    }
    if (unlocked) b = step(b.setUnlockedDeviceRequired(true));
    const spec = b.build();
    if (spec === undefined) throw new PlatformError("INTERNAL");
    const gen = KeyGenerator.getInstanceStringString("AES", KEYSTORE);
    try {
      gen?.initAlgorithmParameterSpec(spec);
      void gen?.generateKey();
    } finally {
      void gen?.close();
      void spec.close();
    }
  } finally {
    for (const h of handles) void h.close();
  }
}

function cipherOf(key: Key, init: (cipher: Cipher) => void): Cipher {
  const cipher = Cipher.getInstance(GCM);
  try {
    if (cipher === undefined) throw new PlatformError("INTERNAL");
    init(cipher);
    return cipher;
  } catch (error) {
    void cipher?.close();
    throw error;
  } finally {
    void key.close();
  }
}

export function encryptor(at: Slot, unlocked: boolean): Cipher {
  const key = secretKey(at, unlocked, true);
  if (key === undefined) throw new PlatformError("KEY_INVALIDATED");
  return cipherOf(key, cipher => { cipher.init(ENCRYPT_MODE, key); });
}

/** Undefined when the key is gone. */
export function decryptor(at: Slot, unlocked: boolean, iv: Uint8Array): Cipher | undefined {
  const key = secretKey(at, unlocked, false);
  if (key === undefined) return undefined;
  const spec = GCMParameterSpec.init(GCM_TAG_BITS, iv);
  try { return cipherOf(key, cipher => { cipher.initIntKeyAlgorithmParameterSpec(DECRYPT_MODE, key, spec); }); } finally { void spec.close(); }
}

export function decrypt(at: Slot, cipher: Cipher, ciphertext: Uint8Array): Bytes {
  cipher.updateAAD(aad(at.service, at.account));
  const plain = cipher.doFinalByteArray(ciphertext);
  if (plain === undefined) throw new PlatformError("CORRUPT");
  return ownBytes(plain);
}

function itemFile(at: Slot, create: boolean): File {
  const base = at.app.getNoBackupFilesDir();
  if (base === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  const root = File.initFileString(base, at.store.root), end = at.file.lastIndexOf("/");
  const dir = File.initFileString(root, serviceDir(at.service) + (end < 0 ? "" : "/" + at.file.slice(0, end)));
  void base.close();
  void root.close();
  try {
    if (create) dir.mkdirs();
    return File.initFileString(dir, at.file.slice(end + 1));
  } finally {
    void dir.close();
  }
}

/** Replaces `file` with `bytes`, on the disk before it takes the old one's place. */
function replaceFile(file: File, bytes: Uint8Array): void {
  const staged = File.init(`${file.getAbsolutePath() ?? ""}.tmp`);
  try {
    const out = FileOutputStream.init(staged);
    try {
      out.writeByteArray(bytes);
      const fd = out.getFD();
      try { fd?.sync(); } finally { void fd?.close(); }
    } finally { out.close_(); void out.close(); }
    if (!staged.renameTo(file)) throw new PlatformError("INTERNAL", "rename failed");
  } finally {
    void staged.close();
  }
}

export function writeItem(at: Slot, cipher: Cipher, bytes: Uint8Array, unlocked: boolean): void {
  cipher.updateAAD(aad(at.service, at.account));
  const ciphertext = cipher.doFinalByteArray(bytes);
  const iv = cipher.getIV();
  if (ciphertext === undefined || iv === undefined) throw new PlatformError("INTERNAL");
  const file = itemFile(at, true);
  try { replaceFile(file, seal(iv, ciphertext, unlocked)); } finally { void file.close(); }
}

export function readItem(at: Slot): ReturnType<typeof open> | null {
  const file = itemFile(at, false);
  try {
    if (!file.exists()) return null;
    const path = file.toPath();
    let blob: Uint8Array | undefined;
    try { blob = Files.readAllBytes(path); } finally { void path?.close(); }
    if (blob === undefined) throw new PlatformError("CORRUPT");
    return open(blob);
  } finally {
    void file.close();
  }
}

export function removeItem(at: Slot): void {
  java(() => {
    const file = itemFile(at, false);
    try { deleteFile(file); } finally { void file.close(); }
  });
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
export const bytesOf = (password: string): Uint8Array => encoder.encode(password);
export function passwordOf(bytes: Bytes | null): string | null {
  if (bytes === null) return null;
  try { return decoder.decode(bytes); } catch (error) { throw new PlatformError("CORRUPT", error); }
}
