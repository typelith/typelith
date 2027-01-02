// Android: @lapisui/keychain/biometric over `jni` of `lith:ffi`, items under keys (android-store.ts) created with
// setUserAuthenticationRequired(true) + setInvalidatedByBiometricEnrollment(true) and unlocked per operation through
// BiometricPrompt.CryptoObject(cipher). The prompt has a binding of its own, android-biometric.gen.ts, so @lapisui/keychain
// main carries 0 USE_BIOMETRIC permission.
import { jni } from "lith:ffi";
import { passwordOf, withPassword } from "../password.js";
import type * as Contract from "../../contract.ts";
import { PlatformError, type Bytes } from "@lapisui/capability-types";
import { activity, application } from "@typelith/bindgen-android/context";
import { javaError, javaErrorName } from "@typelith/bindgen-android/errors";
import type { Cipher } from "../../gen/android.gen.js";
import { BiometricPrompt_Builder, BiometricPrompt_CryptoObject, CancellationSignal, Context, DialogInterface_OnClickListener } from "../../gen/android-biometric.gen.js";
import { KEYCHAIN_ERRORS, checkSize, serviceDir, unlockedOnly } from "../android-map.js";
import { decrypt, decryptor, encryptor, forgetKey, keychainCall, readItem, removeItem, slot, writeItem, type Store } from "../android-store.js";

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

let appContext: Context | undefined;
const bioApp = (): Context => appContext ??= new Context(application());

/** Asks for the biometric that lets `cipher` run, once. */
async function unlock(title: string, cipher: Cipher): Promise<void> {
  try {
    using act = activity();
    using actCtx = act === null ? null : act.as("android.content.Context");
    using executor = bioApp().getMainExecutor();
    if (executor === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    using builder = BiometricPrompt_Builder.create(actCtx ?? application());
    const done = Promise.withResolvers<void>();
    let settled = false;
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      fn();
    };
    // Both callbacks run on the main executor (UI thread): timeout: 0 keeps the UI non-blocking.
    using negListener = DialogInterface_OnClickListener.implement({
      onClick(dialog) {
        dialog?.close();
        settle(() => done.reject(new PlatformError("USER_CANCELLED", "biometric cancelled")));
      },
    }, 0).ref();
    using _t = builder.setTitle(title);
    using _n = builder.setNegativeButton("Cancel", executor, negListener);
    using prompt = builder.build();
    using cancel = CancellationSignal.create();
    using crypto = BiometricPrompt_CryptoObject.create(cipher);
    using cbExt = jni.find("android.hardware.biometrics.BiometricPrompt$AuthenticationCallback").extend({
      arguments: [],
      methods: {
        onAuthenticationError: {
          arguments: ["int", "java.lang.CharSequence?"], return: "void", timeout: 0,
          call(self, code, errSeq) {
            self.close();
            using _s = errSeq;
            const msg = errSeq?.toString();
            if (code === ERROR_USER_CANCELED || code === ERROR_CANCELED || code === ERROR_NEGATIVE_BUTTON || code === ERROR_TIMEOUT) {
              settle(() => done.reject(new PlatformError("USER_CANCELLED", msg ?? "biometric cancelled")));
            } else if (code === ERROR_LOCKOUT || code === ERROR_LOCKOUT_PERMANENT) {
              settle(() => done.reject(new PlatformError("PERMISSION_DENIED", msg ?? "biometric locked out")));
            } else if (code === ERROR_NO_BIOMETRICS || code === ERROR_HW_NOT_PRESENT || code === ERROR_HW_UNAVAILABLE) {
              settle(() => done.reject(new PlatformError("HARDWARE_UNAVAILABLE", msg ?? "biometric unavailable")));
            } else {
              settle(() => done.reject(new PlatformError("INTERNAL", msg ?? `biometric error ${code}`)));
            }
          },
        },
        onAuthenticationFailed: {
          arguments: [], return: "void", timeout: 0,
          call(self) { self.close(); },
        },
        onAuthenticationSucceeded: {
          arguments: ["android.hardware.biometrics.BiometricPrompt$AuthenticationResult?"], return: "void", timeout: 0,
          call(self, result) {
            self.close();
            result?.close();
            settle(() => done.resolve());
          },
        },
      },
    }).ref();
    using cb = cbExt.create();
    prompt.authenticate(crypto, cancel, executor, cb);
    return await done.promise;
  } catch (error) {
    throw javaError(error, KEYCHAIN_ERRORS);
  }
}

function refuseSilence(opts: Contract.KeychainOptions | undefined): void {
  if (opts?.interaction === "deny") throw new PlatformError("PERMISSION_DENIED", "biometric keychain requires user interaction");
}

async function putBytes(account: string, bytes: Uint8Array, opts: Contract.KeychainOptions | undefined): Promise<void> {
  checkSize(bytes);
  refuseSilence(opts);
  const at = slot(STORE, account, opts), unlocked = unlockedOnly(opts);
  using cipher = keychainCall(() => {
    try {
      return encryptor(at, unlocked);
    } catch (error) {
      if (javaErrorName(error) !== "android.security.keystore.KeyPermanentlyInvalidatedException") throw error;
      // The key is gone for good (another biometric was enrolled), and what it encrypted with it: make a new one.
      forgetKey(at, unlocked);
      return encryptor(at, unlocked);
    }
  });
  await unlock(`Store credential (${at.service})`, cipher);
  keychainCall(() => { writeItem(at, cipher, bytes, unlocked); });
}

async function readBytes(account: string, opts: Contract.KeychainOptions | undefined): Promise<Bytes | null> {
  const at = slot(STORE, account, opts), unlocked = unlockedOnly(opts);
  const item = keychainCall(() => readItem(at));
  if (item === null) return null;
  refuseSilence(opts);
  using cipher = keychainCall(() => {
    // The caller need not say how the item was stored: it does itself. One of an earlier version does not, and to try both keys would ask twice.
    const found = item.unlocked === undefined ? decryptor(at, unlocked, item.iv) ?? decryptor(at, !unlocked, item.iv) : decryptor(at, item.unlocked, item.iv);
    if (found === undefined) throw new PlatformError("KEY_INVALIDATED", "the biometric AndroidKeyStore key of this service is gone");
    return found;
  });
  await unlock(`Unlock credential (${at.service})`, cipher);
  return keychainCall(() => decrypt(at, cipher, item.ciphertext));
}

export const getBytes: typeof Contract.getBytes = readBytes;
export const getPassword: typeof Contract.getPassword = async (account, opts) => passwordOf(await readBytes(account, opts));
export const setBytes: typeof Contract.setBytes = putBytes;
export const setPassword: typeof Contract.setPassword = (account, password, opts) => withPassword(password, bytes => putBytes(account, bytes, opts));
export const remove: typeof Contract.remove = async (account, opts) => { removeItem(slot(STORE, account, opts)); };
