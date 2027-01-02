// Android: @lapisui/keychain/signing over `jni` of `lith:ffi` (no handwritten Java).
// An opaque AndroidKeyStore EC P-256 reference: private keys never leave AndroidKeyStore; only the public point and signatures cross JNI.
import { jni } from "lith:ffi";
import { PlatformError, type Bytes } from "@lapisui/capability-types";
import { application, systemService } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import {
  Build, Build_VERSION, Context, ECGenParameterSpec, File, KeyFactory, KeyGenParameterSpec_Builder,
  KeyInfo, KeyPairGenerator, KeyStore, KeyguardManager, LapisHost, PrivateKey, RandomAccessFile, Runnable, Signature,
} from "../../gen/android-signing.gen.js";
import type { SigningKey } from "../../signing.ts";
import { KEY_PURPOSE_SIGN, SIGNING_ERRORS, accountFile } from "../android-map.js";
import { rawSignature } from "./der.js";

const STORE = "AndroidKeyStore";
const KEYGUARD_SERVICE = "keyguard"; // Context.KEYGUARD_SERVICE
const DIGEST_SHA256 = "SHA-256";
const SECURITY_LEVEL_SOFTWARE = 0;
const SECURITY_LEVEL_TRUSTED_ENVIRONMENT = 1;
const SECURITY_LEVEL_STRONGBOX = 2;
const SIGNING_LOCK = "keychain.signing";
const LOCK_TIMEOUT_MS = 15_000;

const STRONGBOX_FALLBACK = {
  "java.security.ProviderException": "UNSUPPORTED_OS",
  "java.security.InvalidAlgorithmParameterException": "UNSUPPORTED_OS",
} as const;

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

// KeyInfo.getSecurityLevel() was added in API 31 (android.jar baseline is API 29).
let cachedSecurityLevel: ((info: jni.JavaObject<"android.security.keystore.KeyInfo">) => number) | undefined;
const getSecurityLevel = (info: KeyInfo): number => (cachedSecurityLevel ??= jni.find("android.security.keystore.KeyInfo").method("getSecurityLevel", {
  arguments: [], return: "int",
}))(info);

function call<T>(run: () => T): T {
  try { return run(); } catch (error) { throw javaError(error, SIGNING_ERRORS); }
}

async function callAsync<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); } catch (error) { throw javaError(error, SIGNING_ERRORS); }
}

/**
 * Serializes key creation and deletion across isolates in this JVM (holder-tracked lock on a pool thread, so waiting
 * never blocks the isolate, avoids OverlappingFileLockException / POSIX fcntl close-drop, and recovers if a Worker
 * terminates while holding the lock) and across other OS processes (non-blocking FileChannel.tryLock with backoff).
 */
async function withLock<T>(run: () => T): Promise<T> {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  using holder = Runnable.implement({ run() {} }, 0);
  const token = await LapisHost.acquireLock(SIGNING_LOCK, holder, LOCK_TIMEOUT_MS);
  if (token === 0) {
    throw new PlatformError("INTERNAL", "timed out waiting for signing key lock");
  }
  try {
    using base = app().getNoBackupFilesDir();
    if (base === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    using lockFile = File.create(base, "lapis-signing.lock");
    using raf = RandomAccessFile.create(lockFile, "rw");
    try {
      using ch = raf.getChannel();
      if (ch === null) throw new PlatformError("INTERNAL");
      let lock = ch.tryLock();
      let delay = 5;
      while (lock === null) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new PlatformError("INTERNAL", "timed out waiting for signing key file lock");
        await new Promise<void>(resolve => setTimeout(resolve, Math.min(delay, remaining)));
        delay = Math.min(delay * 2, 50);
        lock = ch.tryLock();
      }
      using _lock = lock;
      try {
        return run();
      } finally {
        lock.close_();
      }
    } finally {
      raf.close_();
    }
  } finally {
    LapisHost.releaseLock(SIGNING_LOCK, token);
  }
}

function assertUnlocked(): void {
  if (Build_VERSION.SDK_INT < 28) throw new PlatformError("UNSUPPORTED_OS");
  using rawKg = systemService(KEYGUARD_SERVICE);
  if (rawKg === null) throw new PlatformError("UNSUPPORTED_OS");
  using kg = new KeyguardManager(rawKg.as("android.app.KeyguardManager"));
  if (kg.isDeviceLocked()) throw new PlatformError("LOCKED");
}

function store(): KeyStore {
  assertUnlocked();
  const ks = KeyStore.getInstance(STORE);
  if (ks === null) throw new PlatformError("UNSUPPORTED_OS");
  try {
    ks.load(null);
    return ks;
  } catch (error) {
    ks.close();
    throw error;
  }
}

function generate(alias: string, strongBox: boolean): void {
  using gen = KeyPairGenerator.getInstance("EC", STORE);
  if (gen === null) throw new PlatformError("UNSUPPORTED_OS");
  using curve = ECGenParameterSpec.create("secp256r1");
  using b0 = KeyGenParameterSpec_Builder.create(alias, KEY_PURPOSE_SIGN);
  using b1 = b0.setAlgorithmParameterSpec(curve);
  using b2 = (b1 ?? b0).setDigests([DIGEST_SHA256]);
  using b3 = b2.setUserAuthenticationRequired(false);
  using b4 = b3.setUnlockedDeviceRequired(true);
  using b5 = b4.setIsStrongBoxBacked(strongBox);
  using spec = b5.build();
  gen.initialize(spec);
  using _pair = gen.generateKeyPair();
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export class SigningHandle {
  readonly #alias: string;
  readonly #key: PrivateKey;
  readonly #encoded: Uint8Array;

  constructor(alias: string, key: PrivateKey, encoded: Uint8Array) {
    this.#alias = alias;
    this.#key = key;
    this.#encoded = encoded;
  }

  hardware(): boolean {
    const hw = Build.HARDWARE;
    if (hw === "ranchu" || hw === "goldfish") return false;
    using kf = KeyFactory.getInstance("EC", STORE);
    if (kf === null) throw new PlatformError("UNSUPPORTED_OS");
    using keyInfoCls = jni.find("android.security.keystore.KeyInfo").toObject();
    using rawSpec = kf.getKeySpec(this.#key, keyInfoCls);
    if (rawSpec === null) throw new PlatformError("KEY_INVALIDATED");
    using info = new KeyInfo(rawSpec.as("android.security.keystore.KeyInfo"));
    if (Build_VERSION.SDK_INT < 31) return info.isInsideSecureHardware();
    const level = getSecurityLevel(info);
    return level === SECURITY_LEVEL_TRUSTED_ENVIRONMENT || level === SECURITY_LEVEL_STRONGBOX
      || (level !== SECURITY_LEVEL_SOFTWARE && info.isInsideSecureHardware());
  }

  publicPoint(): Bytes {
    // AndroidKeyStore EC SubjectPublicKeyInfo (91 bytes) ends with the 65-byte uncompressed point (0x04 || x || y).
    if (this.#encoded.length !== 91 || this.#encoded[26] !== 4) throw new PlatformError("KEY_INVALIDATED");
    return this.#encoded.slice(26, 91);
  }

  #checkCurrent(): void {
    using ks = store();
    using cert = ks.getCertificate(this.#alias);
    using pub = cert?.getPublicKey() ?? null;
    const current = pub?.getEncoded() ?? null;
    if (current === null || !bytesEqual(current, this.#encoded)) throw new PlatformError("KEY_INVALIDATED");
  }

  signature(data: Uint8Array): Uint8Array {
    this.#checkCurrent();
    using signer = Signature.getInstance("SHA256withECDSA");
    if (signer === null) throw new PlatformError("UNSUPPORTED_OS");
    try {
      signer.initSign(this.#key);
      signer.update(data);
      const der = signer.sign();
      if (der === null) throw new PlatformError("KEY_INVALIDATED");
      return der;
    } finally {
      this.#checkCurrent();
    }
  }

  close(): void { this.#key.close(); }
  [Symbol.dispose](): void { this.close(); }
}

function loadHandle(ks: KeyStore, alias: string): SigningHandle {
  using rawKey = ks.getKey(alias, null);
  using cert = ks.getCertificate(alias);
  using pub = cert?.getPublicKey() ?? null;
  if (rawKey === null || pub === null) throw new PlatformError("KEY_INVALIDATED");
  let priv: PrivateKey;
  try {
    priv = new PrivateKey(rawKey.as("java.security.PrivateKey"));
  } catch {
    throw new PlatformError("KEY_INVALIDATED");
  }
  try {
    using _ec = pub.as("java.security.interfaces.ECPublicKey");
  } catch {
    priv.close();
    throw new PlatformError("KEY_INVALIDATED");
  }
  const encoded = pub.getEncoded();
  if (encoded === null) {
    priv.close();
    throw new PlatformError("KEY_INVALIDATED");
  }
  return new SigningHandle(alias, priv, encoded);
}

/** Opens an opaque AndroidKeyStore signing handle, creating the key under cross-isolate + cross-process locks if requested. */
export function openSigningHandle(id: string, create: boolean): Promise<SigningHandle | null> {
  return callAsync(() => withLock(() => {
    const alias = "lith.keychain.signing." + accountFile(id);
    using ks = store();
    if (ks.containsAlias(alias)) return loadHandle(ks, alias);
    if (!create) return null;
    try { generate(alias, true); }
    catch (error) {
      if (!(error instanceof jni.JavaException) || javaError(error, STRONGBOX_FALLBACK).code !== "UNSUPPORTED_OS") throw error;
      assertUnlocked();
      if (!ks.containsAlias(alias)) generate(alias, false);
    }
    return loadHandle(ks, alias);
  }));
}

async function describe(id: string, create: boolean): Promise<SigningKey | null> {
  return callAsync(async () => {
    using handle = await openSigningHandle(id, create);
    if (handle === null) return null;
    return { publicKey: handle.publicPoint(), protection: handle.hardware() ? "hardware" : "system" };
  });
}

export async function createKey(id: string): Promise<SigningKey> {
  const key = await describe(id, true);
  if (key === null) throw new PlatformError("KEY_INVALIDATED");
  return key;
}
export async function getKey(id: string): Promise<SigningKey | null> { return describe(id, false); }
export async function removeKey(id: string): Promise<void> {
  await callAsync(() => withLock(() => {
    using ks = store();
    ks.deleteEntry("lith.keychain.signing." + accountFile(id));
  }));
}
export async function sign(id: string, data: Uint8Array): Promise<Bytes> {
  return callAsync(async () => {
    using handle = await openSigningHandle(id, false);
    if (handle === null) throw new PlatformError("KEY_INVALIDATED");
    return call(() => rawSignature(handle.signature(data)));
  });
}
