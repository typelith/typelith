// Android: what @lapisui/keychain and its `biometric` entry share over `jni` of `lith:ffi`: an AES-256-GCM key per
// service in the AndroidKeyStore (never exported), the ciphertext of each item in its own file under Context.getNoBackupFilesDir() (not in the
// cloud / device-transfer backup: a restored copy of the ciphertext without its key would never decrypt), written to a temp file and renamed
// (atomic). The GCM tag authenticates the item's slot (service + account). It asks for no permission: the prompt has a binding of its own.
// Installed applications have items: directories, aliases and the envelope (android-map.ts) stay as they are.
import type * as Contract from "../contract.ts";
import { PlatformError, ownBytes, type Bytes } from "@lapisui/capability-types";
import { application } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import { Cipher, Context, File, FileOutputStream, Files, GCMParameterSpec, KeyGenParameterSpec_Builder, KeyGenerator, KeyStore, type Key } from "../gen/android.gen.js";
import { DECRYPT_MODE, ENCRYPT_MODE, GCM_TAG_BITS, KEYCHAIN_ERRORS, KEY_PURPOSE_ENCRYPT_DECRYPT, aad, accountFile, deleteFile, open, seal, serviceDir, serviceOf } from "./android-map.js";

const KEYSTORE = "AndroidKeyStore";
const GCM = "AES/GCM/NoPadding";

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

export function keychainCall<T>(f: () => T): T {
  try { return f(); } catch (error) { throw javaError(error, KEYCHAIN_ERRORS); }
}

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
  const ctx = app();
  return { store, app: ctx, service: serviceOf(opts, ctx.getPackageName() ?? ""), account, file: accountFile(account) };
}

function keyStore(): KeyStore {
  const ks = KeyStore.getInstance(KEYSTORE);
  if (ks === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
  try {
    ks.load(null);
    return ks;
  } catch (error) {
    ks.close();
    throw error;
  }
}

export function forgetKey(at: Slot, unlocked: boolean): void {
  using ks = keyStore();
  ks.deleteEntry(at.store.alias(at.service, unlocked));
}

/** The service's key; created on first write, never on read (a missing key is then KEY_INVALIDATED, not a fresh unrelated key). */
function secretKey(at: Slot, unlocked: boolean, create: boolean): Key | null {
  const alias = at.store.alias(at.service, unlocked);
  using ks = keyStore();
  if (!ks.containsAlias(alias)) {
    if (!create) return null;
    generate(alias, unlocked, at.store.biometric);
  }
  return ks.getKey(alias, null);
}

function generate(alias: string, unlocked: boolean, biometric: boolean): void {
  using b0 = KeyGenParameterSpec_Builder.create(alias, KEY_PURPOSE_ENCRYPT_DECRYPT);
  using b1 = b0.setBlockModes(["GCM"]);
  using b2 = b1.setEncryptionPaddings(["NoPadding"]);
  using b3 = b2.setKeySize(256);
  using b4 = b3.setRandomizedEncryptionRequired(true);
  using b5 = biometric ? b4.setUserAuthenticationRequired(true) : null;
  using b6 = biometric ? (b5 ?? b4).setInvalidatedByBiometricEnrollment(true) : null;
  using b7 = unlocked ? (b6 ?? b4).setUnlockedDeviceRequired(true) : null;
  using spec = (b7 ?? b6 ?? b4).build();
  using gen = KeyGenerator.getInstance("AES", KEYSTORE);
  if (gen === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
  gen.init(spec);
  using _key = gen.generateKey();
}

function cipherOf(key: Key, init: (cipher: Cipher) => void): Cipher {
  using _key = key;
  const cipher = Cipher.getInstance(GCM);
  if (cipher === null) throw new PlatformError("INTERNAL");
  try {
    init(cipher);
    return cipher;
  } catch (error) {
    cipher.close();
    throw error;
  }
}

export function encryptor(at: Slot, unlocked: boolean): Cipher {
  const key = secretKey(at, unlocked, true);
  if (key === null) throw new PlatformError("KEY_INVALIDATED");
  return cipherOf(key, cipher => { cipher.init(ENCRYPT_MODE, key); });
}

/** Undefined when the key is gone. */
export function decryptor(at: Slot, unlocked: boolean, iv: Uint8Array): Cipher | undefined {
  const key = secretKey(at, unlocked, false);
  if (key === null) return undefined;
  using spec = GCMParameterSpec.create(GCM_TAG_BITS, iv);
  return cipherOf(key, cipher => { cipher.initIntKeyAlgorithmParameterSpec(DECRYPT_MODE, key, spec); });
}

export function decrypt(at: Slot, cipher: Cipher, ciphertext: Uint8Array): Bytes {
  cipher.updateAAD(aad(at.service, at.account));
  const plain = cipher.doFinal(ciphertext);
  if (plain === null) throw new PlatformError("CORRUPT");
  const out = ownBytes(plain);
  if (out.buffer !== plain.buffer) plain.fill(0);
  return out;
}

function itemFile(at: Slot, create: boolean): File {
  using base = at.app.getNoBackupFilesDir();
  if (base === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
  using root = File.createFileString(base, at.store.root);
  const end = at.file.lastIndexOf("/");
  using dir = File.createFileString(root, serviceDir(at.service) + (end < 0 ? "" : "/" + at.file.slice(0, end)));
  if (create) dir.mkdirs();
  return File.createFileString(dir, at.file.slice(end + 1));
}

/** Replaces `file` with `bytes`, on the disk before it takes the old one's place. */
function replaceFile(file: File, bytes: Uint8Array): void {
  using staged = File.create(`${file.getAbsolutePath()}.tmp`);
  {
    using out = FileOutputStream.create(staged);
    try {
      out.write(bytes);
      using fd = out.getFD();
      fd?.sync();
    } finally {
      out.close_();
    }
  }
  if (!staged.renameTo(file)) throw new PlatformError("INTERNAL", "rename failed");
}

export function writeItem(at: Slot, cipher: Cipher, bytes: Uint8Array, unlocked: boolean): void {
  cipher.updateAAD(aad(at.service, at.account));
  const ciphertext = cipher.doFinal(bytes);
  const iv = cipher.getIV();
  if (ciphertext === null || iv === null) throw new PlatformError("INTERNAL");
  using file = itemFile(at, true);
  replaceFile(file, seal(iv, ciphertext, unlocked));
}

export function readItem(at: Slot): ReturnType<typeof open> | null {
  using file = itemFile(at, false);
  if (!file.exists()) return null;
  using path = file.toPath();
  const blob = Files.readAllBytes(path);
  if (blob === null) throw new PlatformError("CORRUPT");
  return open(blob);
}

export function removeItem(at: Slot): void {
  keychainCall(() => {
    using file = itemFile(at, false);
    deleteFile(file);
  });
}
