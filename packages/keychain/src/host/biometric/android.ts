// Android: @lapisui/keychain/biometric over the real JNI bridge (@typelith/bindgen-android): hardware-backed AndroidKeyStore
// AES-256-GCM key created with setUserAuthenticationRequired(true) + setInvalidatedByBiometricEnrollment(true) and unlocked
// per-operation through BiometricPrompt.CryptoObject(cipher). Isolated in android-biometric.gen.ts so @lapisui/keychain main
// carries 0 biometric symbols and 0 USE_BIOMETRIC permission.
import type * as Contract from "../../contract.ts";
import { PlatformError, ownBytes, type Bytes } from "@lapisui/capability-types";
import {
  BiometricPrompt_Builder, BiometricPrompt_CryptoObject, CancellationSignal, Cipher, File, FileOutputStream, Files, GCMParameterSpec,
  KeyGenParameterSpec_Builder, KeyGenerator, KeyStore, Lith_android_hardware_biometrics_BiometricPrompt_2AuthenticationCallback,
  type Context, type Key,
} from "../../gen/android-biometric.gen.js";
import { bioApplicationContext, bioCurrentActivity } from "./android-bridge.js";
import {
  DECRYPT_MODE, ENCRYPT_MODE, GCM_TAG_BITS, KEY_PURPOSE_ENCRYPT_DECRYPT, aad, accountFile, checkSize, deleteFile, java,
  open, seal, serviceDir, serviceOf, unlockedOnly,
} from "../android-map.js";

const KEYSTORE = "AndroidKeyStore";
const GCM = "AES/GCM/NoPadding";
const ROOT = "lith-keychain-bio";
const ERROR_HW_UNAVAILABLE = 1;
const ERROR_TIMEOUT = 3;
const ERROR_CANCELED = 5;
const ERROR_LOCKOUT = 7;
const ERROR_LOCKOUT_PERMANENT = 9;
const ERROR_USER_CANCELED = 10;
const ERROR_NO_BIOMETRICS = 11;
const ERROR_HW_NOT_PRESENT = 12;
const ERROR_NEGATIVE_BUTTON = 13;

function bioKeyAlias(service: string, unlocked: boolean): string {
  return `lith.keychain.bio.v1.${unlocked ? "u" : "a"}.${serviceDir(service)}`;
}

function keyStore(): KeyStore {
  const ks = KeyStore.getInstance(KEYSTORE);
  if (ks === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  ks.load(undefined, undefined);
  return ks;
}

function generateBiometricKey(alias: string, unlocked: boolean): void {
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
    b = step(b.setUserAuthenticationRequired(true));
    b = step(b.setInvalidatedByBiometricEnrollment(true));
    if (unlocked) b = step(b.setUnlockedDeviceRequired(true));
    const spec = b.build();
    if (spec === undefined) throw new PlatformError("INTERNAL");
    const gen = KeyGenerator.getInstanceStringString("AES", KEYSTORE);
    try {
      java(() => {
        gen?.initAlgorithmParameterSpec(spec);
        void gen?.generateKey();
      });
    } finally {
      void gen?.close();
      void spec.close();
    }
  } finally {
    for (const h of handles) void h.close();
  }
}

function secretKey(alias: string, create: boolean, unlocked: boolean): Key | undefined {
  const ks = keyStore();
  try {
    if (!ks.containsAlias(alias)) {
      if (!create) return undefined;
      generateBiometricKey(alias, unlocked);
    }
    return ks.getKey(alias, undefined);
  } finally {
    void ks.close();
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

function itemFile(app: Context, service: string, account: string, create: boolean): File {
  const base = app.getNoBackupFilesDir();
  if (base === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  const root = File.initFileString(base, ROOT);
  const name = accountFile(account), end = name.lastIndexOf("/");
  const dir = File.initFileString(root, serviceDir(service) + (end < 0 ? "" : "/" + name.slice(0, end)));
  void base.close();
  void root.close();
  try {
    if (create) dir.mkdirs();
    return File.initFileString(dir, name.slice(end + 1));
  } finally {
    void dir.close();
  }
}

/** Authenticates `cipher` with Android BiometricPrompt.CryptoObject and returns the unlocked Cipher handle. */
async function unlockCipher(title: string, cipher: Cipher): Promise<Cipher> {
  const app = bioApplicationContext();
  const act = bioCurrentActivity();
  const ctx = act ?? app;
  const executor = app.getMainExecutor();
  if (executor === undefined) {
    void act?.close();
    throw new PlatformError("HARDWARE_UNAVAILABLE");
  }
  const builder = BiometricPrompt_Builder.init(ctx);
  try {
    let onNegative: (() => void) | undefined;
    builder.setTitle(title);
    builder.setNegativeButton("Cancel", executor, dialog => {
      void dialog?.close();
      onNegative?.();
    });
    const prompt = builder.build();
    const cancel = CancellationSignal.init();
    const crypto = BiometricPrompt_CryptoObject.init(cipher);
    return await new Promise<Cipher>((resolve, reject) => {
      let settled = false;
      const done = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        void cb.close();
        void crypto.close();
        void cancel.close();
        void prompt.close();
        void executor.close();
        void act?.close();
        fn();
      };
      onNegative = () => { done(() => reject(new PlatformError("USER_CANCELLED", "biometric cancelled"))); };
      const cb = Lith_android_hardware_biometrics_BiometricPrompt_2AuthenticationCallback.from(
        (code, msg) => {
          if (code === ERROR_USER_CANCELED || code === ERROR_CANCELED || code === ERROR_NEGATIVE_BUTTON || code === ERROR_TIMEOUT) {
            done(() => reject(new PlatformError("USER_CANCELLED", msg ?? "biometric cancelled")));
          } else if (code === ERROR_LOCKOUT || code === ERROR_LOCKOUT_PERMANENT) {
            done(() => reject(new PlatformError("PERMISSION_DENIED", msg ?? "biometric locked out")));
          } else if (code === ERROR_NO_BIOMETRICS || code === ERROR_HW_NOT_PRESENT || code === ERROR_HW_UNAVAILABLE) {
            done(() => reject(new PlatformError("HARDWARE_UNAVAILABLE", msg ?? "biometric unavailable")));
          } else {
            done(() => reject(new PlatformError("INTERNAL", msg ?? `biometric error ${code}`)));
          }
        },
        () => {},
        result => {
          const co = result?.getCryptoObject();
          const unlockedCipher = co?.getCipher();
          void co?.close();
          void result?.close();
          if (unlockedCipher === undefined) {
            done(() => reject(new PlatformError("INTERNAL", "BiometricPrompt returned no CryptoObject cipher")));
          } else {
            done(() => resolve(unlockedCipher));
          }
        },
      );
      try {
        prompt.authenticateCryptoObjectCancellationSignalExecutorAuthenticationCallback(crypto, cancel, executor, cb);
      } catch (e) {
        done(() => reject(e));
      }
    });
  } catch (e) {
    void executor.close();
    void act?.close();
    throw e;
  } finally {
    void builder.close();
  }
}

async function putBytes(account: string, bytes: Uint8Array, opts: Contract.KeychainOptions | undefined): Promise<void> {
  checkSize(bytes);
  if (opts?.interaction === "deny") throw new PlatformError("PERMISSION_DENIED", "biometric keychain requires user interaction");
  const app = bioApplicationContext();
  const service = serviceOf(opts, app.getPackageName() ?? "");
  const unlocked = unlockedOnly(opts);
  accountFile(account); // refused before the user is asked
  const alias = bioKeyAlias(service, unlocked);
  const encryptor = (): Cipher => {
    const key = secretKey(alias, true, unlocked);
    if (key === undefined) throw new PlatformError("KEY_INVALIDATED");
    const cipher = Cipher.getInstance(GCM);
    if (cipher === undefined) { void key.close(); throw new PlatformError("INTERNAL"); }
    try {
      cipher.init(ENCRYPT_MODE, key);
    } catch (e) {
      void cipher.close();
      throw e;
    } finally {
      void key.close();
    }
    return cipher;
  };
  const prepared = java(() => {
    try {
      return encryptor();
    } catch (error) {
      if (!String(error).includes("KeyPermanentlyInvalidatedException")) throw error;
      // The key is gone for good (another biometric was enrolled), and what it encrypted with it: make a new one.
      const ks = keyStore();
      try { ks.deleteEntry(alias); } finally { void ks.close(); }
      return encryptor();
    }
  });
  let active: Cipher | undefined;
  try {
    active = await unlockCipher(`Store credential (${service})`, prepared);
    java(() => {
      active!.updateAAD(aad(service, account));
      const ciphertext = active!.doFinalByteArray(bytes);
      const iv = active!.getIV();
      if (ciphertext === undefined || iv === undefined) throw new PlatformError("INTERNAL");
      const file = itemFile(app, service, account, true);
      try { replaceFile(file, seal(iv, ciphertext, unlocked)); } finally { void file.close(); }
    });
  } finally {
    void active?.close();
    void prepared.close();
  }
}

async function readBytes(account: string, opts: Contract.KeychainOptions | undefined): Promise<Bytes | null> {
  const app = bioApplicationContext();
  const service = serviceOf(opts, app.getPackageName() ?? "");
  const unlocked = unlockedOnly(opts);
  const loaded = java(() => {
    const file = itemFile(app, service, account, false);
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
  });
  if (loaded === null) return null;
  if (opts?.interaction === "deny") throw new PlatformError("PERMISSION_DENIED", "biometric keychain requires user interaction");
  const prepared = java(() => {
    // The caller need not say how the item was stored: it does itself. One of an earlier version does not, and to try both keys would ask twice.
    const key = (loaded.unlocked === undefined ? [unlocked, !unlocked] : [loaded.unlocked])
      .reduce<Key | undefined>((found, u) => found ?? secretKey(bioKeyAlias(service, u), false, u), undefined);
    if (key === undefined) throw new PlatformError("KEY_INVALIDATED", "the biometric AndroidKeyStore key of this service is gone");
    const cipher = Cipher.getInstance(GCM);
    const spec = GCMParameterSpec.init(GCM_TAG_BITS, loaded.iv);
    try {
      if (cipher === undefined) throw new PlatformError("INTERNAL");
      cipher.initIntKeyAlgorithmParameterSpec(DECRYPT_MODE, key, spec);
      return cipher;
    } catch (e) {
      void cipher?.close();
      throw e;
    } finally {
      void spec.close();
      void key.close();
    }
  });
  let active: Cipher | undefined;
  try {
    active = await unlockCipher(`Unlock credential (${service})`, prepared);
    return java(() => {
      active!.updateAAD(aad(service, account));
      const plain = active!.doFinalByteArray(loaded.ciphertext);
      if (plain === undefined) throw new PlatformError("CORRUPT");
      return ownBytes(plain);
    });
  } finally {
    void active?.close();
    void prepared.close();
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export const getBytes: typeof Contract.getBytes = (account, opts) => readBytes(account, opts);

export const getPassword: typeof Contract.getPassword = async (account, opts) => {
  const bytes = await readBytes(account, opts);
  if (bytes === null) return null;
  try { return decoder.decode(bytes); } catch (error) { throw new PlatformError("CORRUPT", error); }
};

export const setBytes: typeof Contract.setBytes = (account, bytes, opts) => putBytes(account, bytes, opts);

export const setPassword: typeof Contract.setPassword = (account, password, opts) => putBytes(account, encoder.encode(password), opts);

export const deleteItem: typeof Contract.deleteItem = async (account, opts) => {
  const app = bioApplicationContext();
  const service = serviceOf(opts, app.getPackageName() ?? "");
  java(() => {
    const file = itemFile(app, service, account, false);
    try { deleteFile(file); } finally { void file.close(); }
  });
};
