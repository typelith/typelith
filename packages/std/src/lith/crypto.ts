// Digest descriptors are independent native leaves. No accumulated message buffer.
import { Crypto } from "lith:internal:system";
import { __bytesOf } from "../binary/bytes-util.js";
import { integer, uniform, uuidv7 } from "../numbers/random.js";
import { toHex } from "../text/hex.js";
export { toHex } from "../text/hex.js";
export {
  SecretKey,
  aes128Gcm,
  aes256Gcm,
  chacha20Poly1305,
  ed25519,
  hkdf,
  hmac,
  p256,
  pbkdf2,
  x25519,
  type Cipher,
  type EphemeralKey,
  type SigningAlgorithm,
} from "./crypto-keys.js";

export type Algorithm = "SHA-1" | "SHA-256" | "SHA-384" | "SHA-512" | "sha1" | "sha256" | "sha384" | "sha512";

export interface DigestState {
  update(data: Uint8Array): void;
  finish(): Uint8Array;
}

export interface DigestAlgorithm {
  hash(data: Uint8Array): Uint8Array;
  hmac(key: Uint8Array, data: Uint8Array): Uint8Array;
}

export interface StreamingDigestAlgorithm extends DigestAlgorithm {
  start(): DigestState;
}

export const sha1: StreamingDigestAlgorithm = Crypto.sha1();
export const sha256: StreamingDigestAlgorithm = Crypto.sha256();
export const sha384: StreamingDigestAlgorithm = Crypto.sha384();
export const sha512: StreamingDigestAlgorithm = Crypto.sha512();

// Every name-selected entry branches on the literal itself: the sigHash sub-entry of a literal overload
// folds the comparisons, so its body names one algorithm leaf only.
// A shared name-to-algorithm helper would keep all four leaves reachable from every sub-entry. The chains are else chains: the walk
// of a sub-entry drops a decided branch's dead arm (fe/assemble/overload-facts.ts), not code after a return.
export function hash(algorithm: "sha256", data: string | Uint8Array): Uint8Array;
export function hash(algorithm: "sha1", data: string | Uint8Array): Uint8Array;
export function hash(algorithm: "sha384", data: string | Uint8Array): Uint8Array;
export function hash(algorithm: "sha512", data: string | Uint8Array): Uint8Array;
export function hash(algorithm: "SHA-256", data: string | Uint8Array): Uint8Array;
export function hash(algorithm: "SHA-1", data: string | Uint8Array): Uint8Array;
export function hash(algorithm: "SHA-384", data: string | Uint8Array): Uint8Array;
export function hash(algorithm: "SHA-512", data: string | Uint8Array): Uint8Array;
export function hash(algorithm: Algorithm, data: string | Uint8Array): Uint8Array;
export function hash(algorithm: Algorithm, data: string | Uint8Array): Uint8Array {
  if (algorithm === "SHA-256" || algorithm === "sha256") return Crypto.sha256().hash(__bytesOf(data));
  else if (algorithm === "SHA-1" || algorithm === "sha1") return Crypto.sha1().hash(__bytesOf(data));
  else if (algorithm === "SHA-512" || algorithm === "sha512") return Crypto.sha512().hash(__bytesOf(data));
  else if (algorithm === "SHA-384" || algorithm === "sha384") return Crypto.sha384().hash(__bytesOf(data));
  else throw new Error("Digest method not supported");
}

/** The digest of `data` (a string as UTF-8): 20 bytes for SHA-1, 32 for SHA-256, 48 for SHA-384, 64 for SHA-512. */
export function digest(algorithm: Algorithm, data: string | Uint8Array): Uint8Array {
  return hash(algorithm, data);
}

/** Pass a descriptor such as sha256. For string names use createHash("sha256"). */
export class Hash {
  #state: DigestState;
  constructor(algorithm: StreamingDigestAlgorithm) { this.#state = algorithm.start(); }
  update(data: string | Uint8Array): Hash { this.#state.update(__bytesOf(data)); return this; }
  digest(): Uint8Array;
  digest(encoding: "hex"): string;
  digest(encoding?: "hex"): Uint8Array | string {
    const bytes = this.#state.finish();
    return encoding === "hex" ? toHex(bytes) : bytes;
  }
}

export function createHash(algorithm: "sha256"): Hash;
export function createHash(algorithm: "sha1"): Hash;
export function createHash(algorithm: "sha384"): Hash;
export function createHash(algorithm: "sha512"): Hash;
export function createHash(algorithm: "SHA-256"): Hash;
export function createHash(algorithm: "SHA-1"): Hash;
export function createHash(algorithm: "SHA-384"): Hash;
export function createHash(algorithm: "SHA-512"): Hash;
export function createHash(algorithm: Algorithm): Hash;
export function createHash(algorithm: Algorithm): Hash {
  if (algorithm === "SHA-256" || algorithm === "sha256") return new Hash(Crypto.sha256());
  else if (algorithm === "SHA-1" || algorithm === "sha1") return new Hash(Crypto.sha1());
  else if (algorithm === "SHA-512" || algorithm === "sha512") return new Hash(Crypto.sha512());
  else if (algorithm === "SHA-384" || algorithm === "sha384") return new Hash(Crypto.sha384());
  else throw new Error("Digest method not supported");
}

export function randomBytes(size: number): Uint8Array { return Crypto.randomBytes(integer(size, 0, 2147483647)); }
/** Uniform over [min, max). One argument means [0, max). */
export function randomInt(min: number, max?: number): number { return uniform(randomBytes, min, max); }
export function randomUUIDv7(): string { return uuidv7(randomBytes(16)); }
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) throw new RangeError("Input buffers must have the same byte length");
  return Crypto.timingSafeEqual(a, b);
}
