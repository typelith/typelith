// Android: @lapisui/keychain/biometric, items under keys (android-store.ts) created with setUserAuthenticationRequired(true) +
// setInvalidatedByBiometricEnrollment(true) and unlocked per operation through BiometricPrompt.CryptoObject(cipher). The prompt has a binding of
// its own, android-biometric.gen.ts, so @lapisui/keychain main carries 0 USE_BIOMETRIC permission.
import { passwordOf, withPassword } from "../password.js";
import type * as Contract from "../../contract.ts";
import { PlatformError, type Bytes } from "@lapisui/capability-types";
import type { Cipher as StoreCipher } from "../../gen/android.gen.js";
import { BiometricPrompt_Builder, BiometricPrompt_CryptoObject, CancellationSignal, Cipher, Lith_android_hardware_biometrics_BiometricPrompt_2AuthenticationCallback } from "../../gen/android-biometric.gen.js";
import { bioApplicationContext, bioCurrentActivity } from "./android-bridge.js";
import { checkSize, java, serviceDir, unlockedOnly } from "../android-map.js";
import { decrypt, decryptor, encryptor, forgetKey, readItem, removeItem, slot, writeItem, type Store } from "../android-store.js";

const STORE: Store = {
  root: "lith-keychain-bio",
  biometric: true,
  alias: (service, unlocked) => `lith.keychain.bio.v1.${unlocked ? "u" : "a"}.${serviceDir(service)}`,
};
const ERROR_HW_UNAVAILABLE = 1;
const ERROR_TIMEOUT = 3;
const ERROR_CANCELED = 5;
const ERROR_LOCKOUT = 7;
const ERROR_LOCKOUT_PERMANENT = 9;
const ERROR_USER_CANCELED = 10;
const ERROR_NO_BIOMETRICS = 11;
const ERROR_HW_NOT_PRESENT = 12;
const ERROR_NEGATIVE_BUTTON = 13;

/** Asks for the biometric that lets `cipher` run, once. It is a Java object of the other binding: all bindings of a program share one bridge. */
async function unlock(title: string, cipher: StoreCipher): Promise<void> {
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
    const crypto = BiometricPrompt_CryptoObject.init(new Cipher(cipher.handle));
    await new Promise<void>((resolve, reject) => {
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
          void result?.close();
          done(resolve);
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

function refuseSilence(opts: Contract.KeychainOptions | undefined): void {
  if (opts?.interaction === "deny") throw new PlatformError("PERMISSION_DENIED", "biometric keychain requires user interaction");
}

async function putBytes(account: string, bytes: Uint8Array, opts: Contract.KeychainOptions | undefined): Promise<void> {
  checkSize(bytes);
  refuseSilence(opts);
  const at = slot(STORE, account, opts), unlocked = unlockedOnly(opts);
  const cipher = java(() => {
    try {
      return encryptor(at, unlocked);
    } catch (error) {
      if (!String(error).includes("KeyPermanentlyInvalidatedException")) throw error;
      // The key is gone for good (another biometric was enrolled), and what it encrypted with it: make a new one.
      forgetKey(at, unlocked);
      return encryptor(at, unlocked);
    }
  });
  try {
    await unlock(`Store credential (${at.service})`, cipher);
    java(() => { writeItem(at, cipher, bytes, unlocked); });
  } finally {
    void cipher.close();
  }
}

async function readBytes(account: string, opts: Contract.KeychainOptions | undefined): Promise<Bytes | null> {
  const at = slot(STORE, account, opts), unlocked = unlockedOnly(opts);
  const item = java(() => readItem(at));
  if (item === null) return null;
  refuseSilence(opts);
  const cipher = java(() => {
    // The caller need not say how the item was stored: it does itself. One of an earlier version does not, and to try both keys would ask twice.
    const found = item.unlocked === undefined ? decryptor(at, unlocked, item.iv) ?? decryptor(at, !unlocked, item.iv) : decryptor(at, item.unlocked, item.iv);
    if (found === undefined) throw new PlatformError("KEY_INVALIDATED", "the biometric AndroidKeyStore key of this service is gone");
    return found;
  });
  try {
    await unlock(`Unlock credential (${at.service})`, cipher);
    return java(() => decrypt(at, cipher, item.ciphertext));
  } finally {
    void cipher.close();
  }
}

export const getBytes: typeof Contract.getBytes = readBytes;
export const getPassword: typeof Contract.getPassword = async (account, opts) => passwordOf(await readBytes(account, opts));
export const setBytes: typeof Contract.setBytes = putBytes;
export const setPassword: typeof Contract.setPassword = (account, password, opts) => withPassword(password, bytes => putBytes(account, bytes, opts));
export const deleteItem: typeof Contract.deleteItem = async (account, opts) => { removeItem(slot(STORE, account, opts)); };
