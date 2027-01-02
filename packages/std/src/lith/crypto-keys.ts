import { internal } from "lith:internal:core";
import {
  Crypto,
  EphemeralKey as NativeEphemeralKey,
  HashAlgorithm as NativeHashAlgorithm,
  SecretKey as NativeSecretKey,
} from "lith:internal:system";
import { __bytesOf } from "../binary/bytes-util.js";
import { integer } from "../numbers/random.js";
import { __PlatformObject, __Shown, __fields } from "../values/platform.js";
import type { DigestAlgorithm } from "./crypto.js";

/**
 * Opaque secret key held in locked native memory and cleared on `close()`, `using` disposal, or garbage collection.
 * `SecretKey.from(bytes)` takes over `bytes`: it copies the content into native key memory and zeroes `bytes`.
 */
export class SecretKey extends __PlatformObject implements Disposable {
  readonly #raw: NativeSecretKey;

  private constructor(raw: NativeSecretKey) {
    if (!(raw instanceof NativeSecretKey)) throw new TypeError("Illegal constructor");
    super();
    this.#raw = raw;
  }

  /** Copies `bytes` into native key memory and zeroes `bytes`. */
  static from(bytes: Uint8Array): SecretKey {
    if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected a Uint8Array");
    return new SecretKey(NativeSecretKey.fromBytes(bytes));
  }

  /** Generates `length` cryptographically random bytes in native key memory. */
  static generate(length: number): SecretKey {
    return new SecretKey(NativeSecretKey.generate(integer(length, 1, 2147483647)));
  }

  get length(): number { return this.#raw.length(); }
  /** Constant-time equality; false when lengths differ. */
  equals(other: SecretKey): boolean { return this.#raw.equals(SecretKey.__rawOf(other)); }
  /** Copies the key into a new `Uint8Array`; the caller must zero the returned array after use. */
  exportBytes(): Uint8Array { return this.#raw.exportBytes(); }
  /** Clears the key immediately. Idempotent. */
  close(): void { this.#raw.close(); }
  [Symbol.dispose](): void { this.#raw.close(); }
  toJSON(): never { throw new TypeError("Cannot serialize SecretKey to JSON"); }
  get [Symbol.toStringTag](): string { return "SecretKey"; }

  /** @internal */
  @internal override __shown(): __Shown { return __fields("SecretKey", ["length", this.#raw.byteLength()]); }
  /** @internal */
  @internal static __wrap(raw: NativeSecretKey): SecretKey { return new SecretKey(raw); }
  /** @internal */
  @internal static __rawOf(key: SecretKey): NativeSecretKey {
    if (!(key instanceof SecretKey)) throw new TypeError("Expected a SecretKey");
    return key.#raw;
  }
}

function nativeDigest(alg: DigestAlgorithm): NativeHashAlgorithm {
  if (!(alg instanceof NativeHashAlgorithm)) throw new TypeError("Expected a DigestAlgorithm");
  return alg;
}

export function hmac(alg: DigestAlgorithm, key: SecretKey | string | Uint8Array, data: string | Uint8Array): Uint8Array {
  const native = nativeDigest(alg), msg = __bytesOf(data);
  if (key instanceof SecretKey) return native.hmacSecret(SecretKey.__rawOf(key), msg);
  if (typeof key === "string") {
    const raw = __bytesOf(key);
    try { return native.hmac(raw, msg); } finally { raw.fill(0); }
  }
  if (key instanceof Uint8Array) return native.hmac(key, msg);
  throw new TypeError("Expected a SecretKey, Uint8Array or string");
}

export function hkdf(alg: DigestAlgorithm, key: SecretKey | Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): SecretKey {
  const native = nativeDigest(alg);
  if (key instanceof SecretKey) return SecretKey.__wrap(native.hkdfSecret(SecretKey.__rawOf(key), salt, info, integer(length, 0, 255 * 64)));
  if (key instanceof Uint8Array) return SecretKey.__wrap(native.hkdf(key, salt, info, integer(length, 0, 255 * 64)));
  throw new TypeError("Expected a SecretKey or Uint8Array");
}

export function pbkdf2(alg: DigestAlgorithm, password: SecretKey | string | Uint8Array, salt: Uint8Array, iterations: number, length: number): SecretKey {
  const native = nativeDigest(alg);
  if (password instanceof SecretKey) {
    return SecretKey.__wrap(native.pbkdf2Secret(SecretKey.__rawOf(password), salt, integer(iterations, 1, 2147483647), integer(length, 1, 2147483647)));
  }
  if (typeof password === "string") {
    const iter = integer(iterations, 1, 2147483647), outLen = integer(length, 1, 2147483647), raw = __bytesOf(password);
    try { return SecretKey.__wrap(native.pbkdf2(raw, salt, iter, outLen)); } finally { raw.fill(0); }
  }
  if (password instanceof Uint8Array) {
    return SecretKey.__wrap(native.pbkdf2(password, salt, integer(iterations, 1, 2147483647), integer(length, 1, 2147483647)));
  }
  throw new TypeError("Expected a SecretKey, Uint8Array or string");
}

/** Never reuse a nonce with the same key. The 16-byte authentication tag follows the ciphertext. */
export interface Cipher {
  seal(key: SecretKey, nonce: Uint8Array, data: Uint8Array, aad: Uint8Array): Uint8Array;
  open(key: SecretKey, nonce: Uint8Array, data: Uint8Array, aad: Uint8Array): Uint8Array;
}

class Aes128Gcm {
  static seal(k: SecretKey, n: Uint8Array, d: Uint8Array, a: Uint8Array): Uint8Array { return Crypto.aes128GcmSeal(SecretKey.__rawOf(k), n, d, a); }
  static open(k: SecretKey, n: Uint8Array, d: Uint8Array, a: Uint8Array): Uint8Array { return Crypto.aes128GcmOpen(SecretKey.__rawOf(k), n, d, a); }
}
class Aes256Gcm {
  static seal(k: SecretKey, n: Uint8Array, d: Uint8Array, a: Uint8Array): Uint8Array { return Crypto.aes256GcmSeal(SecretKey.__rawOf(k), n, d, a); }
  static open(k: SecretKey, n: Uint8Array, d: Uint8Array, a: Uint8Array): Uint8Array { return Crypto.aes256GcmOpen(SecretKey.__rawOf(k), n, d, a); }
}
class ChaCha20Poly1305 {
  static seal(k: SecretKey, n: Uint8Array, d: Uint8Array, a: Uint8Array): Uint8Array { return Crypto.chacha20Poly1305Seal(SecretKey.__rawOf(k), n, d, a); }
  static open(k: SecretKey, n: Uint8Array, d: Uint8Array, a: Uint8Array): Uint8Array { return Crypto.chacha20Poly1305Open(SecretKey.__rawOf(k), n, d, a); }
}

export const aes128Gcm: Cipher = Aes128Gcm;
export const aes256Gcm: Cipher = Aes256Gcm;
export const chacha20Poly1305: Cipher = ChaCha20Poly1305;

/** PKCS#8 private keys in `SecretKey`, raw public keys and fixed-width signatures. */
export interface SigningAlgorithm {
  generate(): SecretKey;
  publicKey(key: SecretKey): Uint8Array;
  sign(key: SecretKey, data: Uint8Array): Uint8Array;
  verify(key: Uint8Array, data: Uint8Array, signature: Uint8Array): boolean;
}

class Ed25519 {
  static generate(): SecretKey { return SecretKey.__wrap(Crypto.ed25519Generate()); }
  static publicKey(key: SecretKey): Uint8Array { return Crypto.ed25519PublicKey(SecretKey.__rawOf(key)); }
  static sign(key: SecretKey, data: Uint8Array): Uint8Array { return Crypto.ed25519Sign(SecretKey.__rawOf(key), data); }
  static verify(key: Uint8Array, data: Uint8Array, signature: Uint8Array): boolean { return Crypto.ed25519Verify(key, data, signature); }
}
class P256 {
  static generate(): SecretKey { return SecretKey.__wrap(Crypto.p256Generate()); }
  static publicKey(key: SecretKey): Uint8Array { return Crypto.p256PublicKey(SecretKey.__rawOf(key)); }
  static sign(key: SecretKey, data: Uint8Array): Uint8Array { return Crypto.p256Sign(SecretKey.__rawOf(key), data); }
  static verify(key: Uint8Array, data: Uint8Array, signature: Uint8Array): boolean { return Crypto.p256Verify(key, data, signature); }
}

export const ed25519: SigningAlgorithm = Ed25519;
export const p256: SigningAlgorithm = P256;

export interface EphemeralKey extends Disposable {
  publicKey(): Uint8Array;
  agree(peer: Uint8Array): SecretKey;
  close(): void;
  [Symbol.dispose](): void;
}

class EphemeralKeyHandle extends __PlatformObject implements EphemeralKey {
  readonly #raw: NativeEphemeralKey;
  constructor(raw: NativeEphemeralKey) { super(); this.#raw = raw; }
  publicKey(): Uint8Array { return this.#raw.publicKey(); }
  agree(peer: Uint8Array): SecretKey { return SecretKey.__wrap(this.#raw.agree(peer)); }
  close(): void { this.#raw.close(); }
  [Symbol.dispose](): void { this.#raw.close(); }
  toJSON(): never { throw new TypeError("Cannot serialize EphemeralKey to JSON"); }
  get [Symbol.toStringTag](): string { return "EphemeralKey"; }
  @internal override __shown(): __Shown { return __fields("EphemeralKey", []); }
}

export function x25519(): EphemeralKey {
  return new EphemeralKeyHandle(Crypto.x25519());
}
