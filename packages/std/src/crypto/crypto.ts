// Small Web APIs: crypto (getRandomValues, randomUUID, subtle.digest with SHA-1 / SHA-256 /
// SHA-384 / SHA-512; the key operations of subtle are in subtle.ts), atob / btoa, performance.now.
// - Digests and random bytes come from lith:internal:system (the ring implementation of lith_crypto).
// - crypto is a namespace object (`declare var crypto: Crypto`; members resolve statically to Crypto$…, like Math): `crypto` cannot be used as a value (typeof crypto, passing it to a function).
// - performance: only now(), whose origin is the program's first call (Node uses process start); no timeOrigin, mark / measure.

import { Crypto as NativeCrypto, type HashAlgorithm } from "lith:internal:system";
import { DOMException, TypeError } from "../values/errors.js";
import { __formatUUID } from "../numbers/random.js";
import { __StrBuf } from "../values/util.js";
import { Promise } from "../async/promise.js";
import { hostTimeMonotonic } from "lith:internal:runtime";
import { __cryptoView, SharedArrayBuffer } from "../binary/buffer.js";
import { unbase64 } from "../lith/serde-cursor.js";
import { __rt_toString } from "../values/core.js";
import { __isPrimitive } from "../values/core.js";
import { importKey as Crypto$subtle$importKey, generateKey as Crypto$subtle$generateKey, exportKey as Crypto$subtle$exportKey, sign as Crypto$subtle$sign, verify as Crypto$subtle$verify, encrypt as Crypto$subtle$encrypt,
  decrypt as Crypto$subtle$decrypt, deriveBits as Crypto$subtle$deriveBits, deriveKey as Crypto$subtle$deriveKey, wrapKey as Crypto$subtle$wrapKey, unwrapKey as Crypto$subtle$unwrapKey, CryptoKey } from "./subtle.js";

// ---- crypto -------------------------------------------------------------------------------------------------------------

export function Crypto$getRandomValues<T>(array: T): T {
  const view = __cryptoView(array, true);
  if (view === null) {
    throw new DOMException("The data argument must be an integer-type TypedArray", "TypeMismatchError");
  }
  if (SharedArrayBuffer.__stateOf(view.buffer) !== null) {
    throw new TypeError("getRandomValues does not accept shared storage");
  }
  const n = view.length;
  if (n > 65536) {
    throw new DOMException("The ArrayBufferView's byte length (" + n + ") exceeds the number of bytes of entropy available via this API (65536)", "QuotaExceededError");
  }
  if (n > 0) fillRandom(view);
  return array;
}


export function Crypto$randomUUID(): string {
  const b = new Uint8Array(16);
  fillRandom(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  return __formatUUID(b.toHex());
}

const NOT_BUFFER_SOURCE = "Failed to execute 'digest' on 'SubtleCrypto': parameter 2 is not of type 'BufferSource'";

function digestWith(bytes: Uint8Array, algorithm: () => HashAlgorithm): Promise<ArrayBuffer> {
  try {
    return Promise.resolve(algorithm().hash(bytes).buffer as ArrayBuffer);
  } catch (e) {
    return Promise.reject(e) as Promise<ArrayBuffer>;
  }
}

function notBufferSource(): Promise<ArrayBuffer> {
  return Promise.reject(new TypeError(NOT_BUFFER_SOURCE)) as Promise<ArrayBuffer>;
}

// `crypto.subtle.digest` (the lib path binds here). A literal name selects a sigHash sub-entry (lith.web.d.ts overloads,
// its branch below folds, so it reaches one algorithm leaf. Any other name takes the general path.
export function Crypto$subtle$digest(algorithm: unknown, data: unknown): Promise<ArrayBuffer> {
  // An else chain: the walk of a sub-entry drops a decided branch's dead arm (fe/assemble/overload-facts.ts), not code after a return.
  if (algorithm === "SHA-256") {
    const bytes = __cryptoView(data, false);
    return bytes === null ? notBufferSource() : digestWith(bytes, () => NativeCrypto.sha256());
  } else if (algorithm === "SHA-1") {
    const bytes = __cryptoView(data, false);
    return bytes === null ? notBufferSource() : digestWith(bytes, () => NativeCrypto.sha1());
  } else if (algorithm === "SHA-384") {
    const bytes = __cryptoView(data, false);
    return bytes === null ? notBufferSource() : digestWith(bytes, () => NativeCrypto.sha384());
  } else if (algorithm === "SHA-512") {
    const bytes = __cryptoView(data, false);
    return bytes === null ? notBufferSource() : digestWith(bytes, () => NativeCrypto.sha512());
  } else {
    let name: string;
    if (__isPrimitive(algorithm)) name = __rt_toString(algorithm);
    else name = __rt_toString((algorithm as { name: unknown }).name);
    const upper = name.toUpperCase();
    const bytes = __cryptoView(data, false);
    if (bytes === null) return notBufferSource();
    if (upper !== "SHA-1" && upper !== "SHA-256" && upper !== "SHA-384" && upper !== "SHA-512") return Promise.reject(new DOMException("Unrecognized algorithm name", "NotSupportedError")) as Promise<ArrayBuffer>;
    return digestWith(bytes, () => upper === "SHA-256" ? NativeCrypto.sha256() : upper === "SHA-1" ? NativeCrypto.sha1() :
      upper === "SHA-384" ? NativeCrypto.sha384() : NativeCrypto.sha512());
  }
}

export class SubtleCrypto {
  digest(algorithm: unknown, data: unknown): Promise<ArrayBuffer> {
    return Crypto$subtle$digest(algorithm, data);
  }
  importKey(format: unknown, keyData: unknown, algorithm: unknown, extractable: unknown, keyUsages: unknown): Promise<CryptoKey> {
    return Crypto$subtle$importKey(format, keyData, algorithm, extractable, keyUsages);
  }
  generateKey(algorithm: unknown, extractable: unknown, keyUsages: unknown): Promise<unknown> {
    return Crypto$subtle$generateKey(algorithm, extractable, keyUsages);
  }
  exportKey(format: unknown, key: unknown): Promise<unknown> { return Crypto$subtle$exportKey(format, key); }
  sign(algorithm: unknown, key: unknown, data: unknown): Promise<ArrayBuffer> { return Crypto$subtle$sign(algorithm, key, data); }
  verify(algorithm: unknown, key: unknown, signature: unknown, data: unknown): Promise<boolean> {
    return Crypto$subtle$verify(algorithm, key, signature, data);
  }
  encrypt(algorithm: unknown, key: unknown, data: unknown): Promise<ArrayBuffer> { return Crypto$subtle$encrypt(algorithm, key, data); }
  decrypt(algorithm: unknown, key: unknown, data: unknown): Promise<ArrayBuffer> { return Crypto$subtle$decrypt(algorithm, key, data); }
  deriveBits(algorithm: unknown, baseKey: unknown, length?: unknown): Promise<ArrayBuffer> {
    return Crypto$subtle$deriveBits(algorithm, baseKey, length);
  }
  deriveKey(algorithm: unknown, baseKey: unknown, derivedKeyType: unknown, extractable: unknown, keyUsages: unknown): Promise<CryptoKey> {
    return Crypto$subtle$deriveKey(algorithm, baseKey, derivedKeyType, extractable, keyUsages);
  }
  wrapKey(format: unknown, key: unknown, wrappingKey: unknown, wrapAlgorithm: unknown): Promise<ArrayBuffer> {
    return Crypto$subtle$wrapKey(format, key, wrappingKey, wrapAlgorithm);
  }
  unwrapKey(format: unknown, wrappedKey: unknown, unwrappingKey: unknown, unwrapAlgorithm: unknown, unwrappedKeyAlgorithm: unknown,
    extractable: unknown, keyUsages: unknown): Promise<CryptoKey> {
    return Crypto$subtle$unwrapKey(format, wrappedKey, unwrappingKey, unwrapAlgorithm, unwrappedKeyAlgorithm, extractable, keyUsages);
  }
}

export const Crypto$subtle: SubtleCrypto = new SubtleCrypto();

function fillRandom(bytes: Uint8Array): void {
  try {
    bytes.set(NativeCrypto.randomBytes(bytes.length));
  } catch {
    throw new DOMException("The operating system's random source failed", "OperationError");
  }
}

// ---- atob / btoa (HTML's forgiving-base64) ----------------------------------------------------------------------------

export function btoa(data: unknown): string {
  const s = __rt_toString(data);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 255) throw new DOMException("Invalid character", "InvalidCharacterError");
    bytes[i] = c;
  }
  return bytes.toBase64();
}

export function atob(data: unknown): string {
  const bytes = unbase64(__rt_toString(data));
  const out = new __StrBuf(bytes.length);
  for (let i = 0; i < bytes.length; i++) out.put(bytes[i]!);
  return out.done();
}

// ---- performance --------------------------------------------------------------------------------------------------------

let perfOrigin = -1;

export function Performance$now(): number {
  const t = hostTimeMonotonic();
  if (perfOrigin < 0) perfOrigin = t;
  return t - perfOrigin;
}

export {
  atob as __lib_atob,
  btoa as __lib_btoa,
  Crypto$getRandomValues as __lib_crypto$getRandomValues,
  Crypto$randomUUID as __lib_crypto$randomUUID,
  Crypto$subtle as __lib_crypto$subtle,
  Crypto$subtle$digest as __lib_crypto$subtle$digest,
  Crypto$subtle$importKey as __lib_crypto$subtle$importKey,
  Crypto$subtle$generateKey as __lib_crypto$subtle$generateKey,
  Crypto$subtle$exportKey as __lib_crypto$subtle$exportKey,
  Crypto$subtle$sign as __lib_crypto$subtle$sign,
  Crypto$subtle$verify as __lib_crypto$subtle$verify,
  Crypto$subtle$encrypt as __lib_crypto$subtle$encrypt,
  Crypto$subtle$decrypt as __lib_crypto$subtle$decrypt,
  Crypto$subtle$deriveBits as __lib_crypto$subtle$deriveBits,
  Crypto$subtle$deriveKey as __lib_crypto$subtle$deriveKey,
  Crypto$subtle$wrapKey as __lib_crypto$subtle$wrapKey,
  Crypto$subtle$unwrapKey as __lib_crypto$subtle$unwrapKey,
  CryptoKey as __lib_CryptoKey,
  Performance$now as __lib_performance$now,
  SubtleCrypto as __lib_SubtleCrypto,
};

class CryptoNamespace {
  readonly subtle = Crypto$subtle;
  getRandomValues<T>(array: T): T { return Crypto$getRandomValues(array); }
  randomUUID(): string { return Crypto$randomUUID(); }
}
class PerformanceNamespace {
  now(): number { return Performance$now(); }
}
export const __lib_crypto = new CryptoNamespace();
export const __lib_performance = new PerformanceNamespace();
