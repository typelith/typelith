// CryptoKey and what each algorithm does with one. A key carries its algorithm's code (Material), so sign, verify, encrypt, decrypt,
// deriveBits and exportKey name no algorithm; only making a key does (subtle.ts), and a program links the algorithms it makes keys of.
// Secrets live in a native object that clears them when it is released; they are never part of an error.
import { internal } from "lith:internal:core";
import {
  WebCrypto, type CipherKey, type DerivationKey, type MacKey, type PrivateKey,
} from "lith:internal:system";
import { DOMException, TypeError } from "../values/errors.js";
import { __cryptoView } from "../binary/buffer.js";
import { __isPrimitive, __rt_toString } from "../values/core.js";
import { Promise } from "../async/promise.js";
import {
  dataError, integer, OID_EC, OID_ED25519, OID_P256, OID_P384, OID_RSA, readCurvePrivate, readEcPrivate, readIntegers, readPkcs8, readSpki,
  sequence, writeCurvePrivate, writeEcPrivate, writePkcs8, writeSpki,
} from "./subtle-der.js";

/** The members of every algorithm dictionary; each algorithm reads its own. */
export interface Params {
  name: unknown; hash: unknown; length: unknown; namedCurve: unknown; iv: unknown; additionalData: unknown; tagLength: unknown;
  salt: unknown; info: unknown; iterations: unknown; saltLength: unknown;
}

export interface JsonWebKey {
  kty?: string; k?: string; crv?: string; x?: string; y?: string; d?: string; n?: string; e?: string;
  p?: string; q?: string; dp?: string; dq?: string; qi?: string; oth?: unknown;
  alg?: string; use?: string; key_ops?: string[]; ext?: boolean;
}

export function notSupported(message: string): DOMException { return new DOMException(message, "NotSupportedError"); }
/** The error for an algorithm this runtime does not have. */
export function unsupported(algorithm: unknown): DOMException { return notSupported("Unsupported algorithm: " + __rt_toString(algorithm)); }
export function operationError(): DOMException { return new DOMException("The operation failed for an operation-specific reason", "OperationError"); }
export function invalidAccess(message: string): DOMException { return new DOMException(message, "InvalidAccessError"); }

/** The registered spelling of an algorithm name, which is matched without case; undefined when this runtime has no such algorithm. */
export function registered(name: unknown): string | undefined {
  switch (__rt_toString(name).toUpperCase()) {
    case "HMAC": return "HMAC";
    case "AES-GCM": return "AES-GCM";
    case "ECDSA": return "ECDSA";
    case "ED25519": return "Ed25519";
    case "HKDF": return "HKDF";
    case "PBKDF2": return "PBKDF2";
    case "RSASSA-PKCS1-V1_5": return "RSASSA-PKCS1-v1_5";
    case "RSA-PSS": return "RSA-PSS";
    default: return undefined;
  }
}

export function nameOf(algorithm: unknown): unknown {
  if (__isPrimitive(algorithm)) return algorithm;
  const name = (algorithm as Params).name;
  if (name === undefined) throw new TypeError("Algorithm: name: Missing or not a string");
  return name;
}

/** A copy of a BufferSource: the caller may change its bytes while the operation runs. */
export function bytesOf(value: unknown, what: string): Uint8Array {
  const view = __cryptoView(value, false);
  if (view === null) throw new TypeError(what + " is not of type 'BufferSource'");
  return new Uint8Array(view);
}

export function bufferOf(bytes: Uint8Array): ArrayBuffer {
  return (bytes.length === bytes.buffer.byteLength ? bytes : bytes.slice()).buffer as ArrayBuffer;
}

/** WebIDL `[EnforceRange] unsigned long`. */
function unsignedLong(value: unknown, what: string): number {
  const n = Math.trunc(Number(value));
  if (!(n >= 0 && n <= 0xffffffff)) throw new TypeError(what + " is outside the range of an unsigned long");
  return n;
}

// ---- digests ------------------------------------------------------------------------------------------------------------

class Digest {
  readonly name: string;
  /** The number in JOSE names (HS256, RS384, PS512). */
  readonly jose: string;
  readonly size: number;
  readonly block: number;
  constructor(name: string, jose: string, size: number, block: number) {
    this.name = name;
    this.jose = jose;
    this.size = size;
    this.block = block;
  }
}

function digestNameOf(hash: unknown): string {
  if (hash === undefined) throw new TypeError("Algorithm: hash: Missing or not an AlgorithmIdentifier");
  return __rt_toString(nameOf(hash)).toUpperCase();
}

function digestOf(hash: unknown): Digest {
  const name = digestNameOf(hash);
  if (name === "SHA-256") return new Digest(name, "256", 32, 512);
  else if (name === "SHA-1") return new Digest(name, "1", 20, 512);
  else if (name === "SHA-384") return new Digest(name, "384", 48, 1024);
  else if (name === "SHA-512") return new Digest(name, "512", 64, 1024);
  else throw unsupported(name);
}

// ---- keys ---------------------------------------------------------------------------------------------------------------

export type KeyType = "secret" | "private" | "public";

/** What an algorithm does with one key. An operation the algorithm does not have is not supported. */
export class Material {
  readonly name: string;
  constructor(name: string) { this.name = name; }
  sign(_algorithm: unknown, _data: Uint8Array): Uint8Array { throw notSupported("Unsupported operation"); }
  verify(_algorithm: unknown, _data: Uint8Array, _signature: Uint8Array): boolean { throw notSupported("Unsupported operation"); }
  encrypt(_algorithm: unknown, _data: Uint8Array): Uint8Array { throw notSupported("Unsupported operation"); }
  decrypt(_algorithm: unknown, _data: Uint8Array): Uint8Array { throw notSupported("Unsupported operation"); }
  deriveBits(_algorithm: unknown, _bits: number | null): Promise<Uint8Array> { throw notSupported("Unsupported operation"); }
  /** The bytes of a binary format. */
  bytes(_format: string): Uint8Array { throw notSupported("Unable to export this key in that format"); }
  jwk(): JsonWebKey { throw notSupported("Unable to export this key in that format"); }
}

export class CryptoKey {
  #type: KeyType;
  #extractable: boolean;
  #algorithm: object;
  #usages: string[];
  #material: Material;
  constructor(type: KeyType, extractable: boolean, algorithm: object, usages: string[], material: Material) {
    this.#type = type;
    this.#extractable = extractable;
    this.#algorithm = algorithm;
    this.#usages = usages;
    this.#material = material;
  }
  get type(): KeyType { return this.#type; }
  get extractable(): boolean { return this.#extractable; }
  get algorithm(): object { return this.#algorithm; }
  get usages(): string[] { return this.#usages.slice(); }
  @internal static __materialOf(key: unknown): Material {
    if (!(key instanceof CryptoKey)) throw new TypeError("key is not of type 'CryptoKey'");
    return key.#material;
  }
}
export interface CryptoKeyPair { publicKey: CryptoKey; privateKey: CryptoKey }

export function usagesOf(value: unknown): string[] {
  // in the order a key lists them
  const known = ["encrypt", "decrypt", "sign", "verify", "deriveKey", "deriveBits", "wrapKey", "unwrapKey"];
  if (!Array.isArray(value)) throw new TypeError("keyUsages is not a sequence");
  const given = (value as unknown[]).map(u => __rt_toString(u));
  for (const u of given) if (!known.includes(u)) throw new TypeError("The provided value '" + u + "' is not a valid enum value of type KeyUsage");
  return known.filter(u => given.includes(u));
}

function allow(usages: readonly string[], allowed: readonly string[]): void {
  if (usages.some(u => !allowed.includes(u))) throw new DOMException("Unsupported key usage for this algorithm", "SyntaxError");
}
/** Only after everything else about a new key was accepted, as the specification orders it. */
export function needUsage(usages: readonly string[]): void {
  if (usages.length === 0) throw new DOMException("Usages cannot be empty when making a secret or private key", "SyntaxError");
}

// ---- JWK ----------------------------------------------------------------------------------------------------------------

function base64url(value: unknown): Uint8Array {
  if (typeof value !== "string") throw dataError("Invalid JWK");
  try {
    return Uint8Array.fromBase64(value, { alphabet: "base64url" });
  } catch {
    throw dataError("Invalid JWK");
  }
}
function toBase64url(bytes: Uint8Array): string { return bytes.toBase64({ alphabet: "base64url", omitPadding: true }); }

function jwkObject(data: unknown): JsonWebKey {
  if (__isPrimitive(data) || __cryptoView(data, false) !== null) throw new TypeError("keyData is not a JsonWebKey");
  return data as JsonWebKey;
}
function jwkOf(data: unknown, kty: string, use: string, alg: string | undefined, extractable: boolean, usages: readonly string[]): JsonWebKey {
  const jwk = jwkObject(data);
  if (jwk.kty !== kty) throw dataError("Invalid JWK \"kty\" Parameter");
  if (usages.length > 0 && jwk.use !== undefined && jwk.use !== use) throw dataError("Invalid JWK \"use\" Parameter");
  const ops = jwk.key_ops;
  if (ops !== undefined && (!Array.isArray(ops) || new Set(ops).size !== ops.length || usages.some(u => !ops.includes(u))))
    throw dataError("Key operations and usage mismatch");
  if (jwk.ext === false && extractable) throw dataError("JWK \"ext\" Parameter and extractable mismatch");
  if (alg !== undefined && jwk.alg !== undefined && jwk.alg !== alg) throw dataError("JWK \"alg\" does not match the requested algorithm");
  return jwk;
}

/** Makes keys of one algorithm; `bits` is the length deriveKey asks for. */
export interface Importer {
  readonly bits: () => number | null;
  readonly import: (format: string, data: unknown, extractable: boolean, usages: string[]) => CryptoKey;
}

/** Refuses the parameters of an operation that are missing or of another type, or name no digest: before the key is looked at. */
export function checkParams(name: string, algorithm: unknown): void {
  if (name === "HMAC" || name === "Ed25519" || name === "RSASSA-PKCS1-v1_5") return;
  if (__isPrimitive(algorithm)) throw new TypeError("Algorithm: " + name + " takes parameters");
  const p = algorithm as Params;
  if (name === "AES-GCM") bytesOf(p.iv, "iv");
  else if (name === "RSA-PSS") unsignedLong(p.saltLength, "saltLength");
  else {
    if (name !== "ECDSA") bytesOf(p.salt, "salt");
    if (name === "HKDF") bytesOf(p.info, "info");
    if (name === "PBKDF2") unsignedLong(p.iterations, "iterations");
    digestOf(p.hash);
  }
}

// ---- HMAC ---------------------------------------------------------------------------------------------------------------

class HmacMaterial extends Material {
  #key: MacKey;
  #digest: Digest;
  constructor(key: MacKey, digest: Digest) { super("HMAC"); this.#key = key; this.#digest = digest; }
  override sign(_algorithm: unknown, data: Uint8Array): Uint8Array { return this.#key.sign(data); }
  override verify(_algorithm: unknown, data: Uint8Array, signature: Uint8Array): boolean { return this.#key.verify(data, signature); }
  override bytes(format: string): Uint8Array { return format === "raw" ? this.#key.secret() : super.bytes(format); }
  override jwk(): JsonWebKey {
    const secret = this.#key.secret();
    try { return { kty: "oct", k: toBase64url(secret), alg: "HS" + this.#digest.jose }; } finally { secret.fill(0); }
  }
}

function hmacKey(digest: Digest, key: MacKey, bits: number, extractable: boolean, usages: string[]): CryptoKey {
  return new CryptoKey("secret", extractable, { name: "HMAC", length: bits, hash: { name: digest.name } }, usages, new HmacMaterial(key, digest));
}

/** Apart from Digest: signatures name a digest without linking its code here. */
function macKey(digest: Digest, secret: Uint8Array): MacKey {
  if (digest.name === "SHA-256") return WebCrypto.hmacSha256(secret);
  else if (digest.name === "SHA-1") return WebCrypto.hmacSha1(secret);
  else if (digest.name === "SHA-384") return WebCrypto.hmacSha384(secret);
  else return WebCrypto.hmacSha512(secret);
}
function newMacKey(digest: Digest, length: number): MacKey {
  if (digest.name === "SHA-256") return WebCrypto.generateHmacSha256(length);
  else if (digest.name === "SHA-1") return WebCrypto.generateHmacSha1(length);
  else if (digest.name === "SHA-384") return WebCrypto.generateHmacSha384(length);
  else return WebCrypto.generateHmacSha512(length);
}

function hmacBits(digest: Digest, length: unknown): number {
  if (length === undefined) return digest.block;
  const bits = unsignedLong(length, "length");
  if (bits === 0) throw operationError();
  if (bits % 8 !== 0) throw notSupported("Unsupported algorithm.length");
  return bits;
}

export function hmacImporter(hash: unknown, length: unknown): Importer {
  const digest = digestOf(hash);
  return {
    bits: () => hmacBits(digest, length),
    import: (format, data, extractable, usages) => {
      allow(usages, ["sign", "verify"]);
      let secret: Uint8Array;
      if (format === "raw") secret = bytesOf(data, "keyData");
      else if (format === "jwk") secret = base64url(jwkOf(data, "oct", "sig", "HS" + digest.jose, extractable, usages).k);
      else throw notSupported("Unable to import HMAC key with format " + format);
      const bits = secret.length * 8;
      if (bits === 0) throw dataError("Zero-length key is not supported");
      if (length !== undefined && unsignedLong(length, "length") !== bits) throw dataError("Invalid key length");
      const key = macKey(digest, secret);
      secret.fill(0);
      return hmacKey(digest, key, bits, extractable, usages);
    },
  };
}

export function generateHmac(hash: unknown, length: unknown, extractable: boolean, usages: string[]): CryptoKey {
  const digest = digestOf(hash);
  allow(usages, ["sign", "verify"]);
  const bits = hmacBits(digest, length);
  needUsage(usages);
  return hmacKey(digest, newMacKey(digest, bits / 8), bits, extractable, usages);
}

// ---- AES-GCM ------------------------------------------------------------------------------------------------------------

function allowCiphering(usages: readonly string[]): void { allow(usages, ["encrypt", "decrypt", "wrapKey", "unwrapKey"]); }
const GCM_TAG = 16;

class GcmMaterial extends Material {
  #key: CipherKey;
  constructor(key: CipherKey) { super("AES-GCM"); this.#key = key; }
  #run(algorithm: unknown, data: Uint8Array, seal: boolean): Uint8Array {
    if (__isPrimitive(algorithm)) throw new TypeError("Algorithm: iv: Missing or not a BufferSource");
    const p = algorithm as Params;
    const iv = bytesOf(p.iv, "iv");
    const aad = p.additionalData === undefined ? new Uint8Array(0) : bytesOf(p.additionalData, "additionalData");
    const tag = p.tagLength === undefined ? 128 : Number(p.tagLength);
    if (![32, 64, 96, 104, 112, 120, 128].includes(tag) || iv.length === 0) throw operationError();
    if (tag !== 128) throw notSupported("AES-GCM supports only a tagLength of 128");
    if (iv.length !== 12) throw notSupported("AES-GCM supports only an iv of 12 bytes");
    if (!seal && data.length < GCM_TAG) throw operationError();
    return seal ? this.#key.seal(iv, data, aad) : this.#key.open(iv, data, aad);
  }
  override encrypt(algorithm: unknown, data: Uint8Array): Uint8Array { return this.#run(algorithm, data, true); }
  override decrypt(algorithm: unknown, data: Uint8Array): Uint8Array { return this.#run(algorithm, data, false); }
  override bytes(format: string): Uint8Array { return format === "raw" ? this.#key.secret() : super.bytes(format); }
  override jwk(): JsonWebKey { 
    const secret = this.#key.secret();
    try { return { kty: "oct", k: toBase64url(secret), alg: "A" + secret.length * 8 + "GCM" }; } finally { secret.fill(0); }
  }
}

/** Without a secret, a new key. */
function gcmCipher(bits: number, secret?: Uint8Array): CipherKey {
  if (bits === 192) throw notSupported("AES-GCM supports only 128-bit and 256-bit keys");
  if (secret === undefined) return bits === 128 ? WebCrypto.generateAes128Gcm() : WebCrypto.generateAes256Gcm();
  return bits === 128 ? WebCrypto.aes128Gcm(secret) : WebCrypto.aes256Gcm(secret);
}
function gcmKey(key: CipherKey, bits: number, extractable: boolean, usages: string[]): CryptoKey {
  return new CryptoKey("secret", extractable, { name: "AES-GCM", length: bits }, usages, new GcmMaterial(key));
}
function gcmLength(length: unknown): number {
  if (length === undefined) throw new TypeError("Algorithm: length: Missing or not a number");
  const bits = unsignedLong(length, "length");
  if (bits !== 128 && bits !== 192 && bits !== 256) throw operationError();
  return bits;
}

export function gcmImporter(length: unknown): Importer {
  return {
    bits: () => gcmLength(length),
    import: (format, data, extractable, usages) => {
      allowCiphering(usages);
      let secret: Uint8Array, jwk: JsonWebKey | undefined;
      if (format === "raw") secret = bytesOf(data, "keyData");
      else if (format === "jwk") secret = base64url((jwk = jwkOf(data, "oct", "enc", undefined, extractable, usages)).k);
      else throw notSupported("Unable to import AES-GCM key with format " + format);
      const bits = secret.length * 8;
      if (bits !== 128 && bits !== 192 && bits !== 256) throw dataError("Invalid key length");
      if (jwk?.alg !== undefined && jwk.alg !== "A" + bits + "GCM") throw dataError("JWK \"alg\" does not match the requested algorithm");
      try { return gcmKey(gcmCipher(bits, secret), bits, extractable, usages); } finally { secret.fill(0); }
    },
  };
}

export function generateGcm(length: unknown, extractable: boolean, usages: string[]): CryptoKey {
  allowCiphering(usages);
  const bits = gcmLength(length);
  needUsage(usages);
  return gcmKey(gcmCipher(bits), bits, extractable, usages);
}

// ---- HKDF and PBKDF2 ----------------------------------------------------------------------------------------------------

function required(value: unknown, what: string): unknown {
  if (value === undefined) throw new TypeError("Algorithm: " + what + ": Missing");
  return value;
}
function derivedBytes(bits: number | null): number {
  if (bits === null || bits % 8 !== 0) throw operationError();
  return bits / 8;
}

class HkdfMaterial extends Material {
  #key: DerivationKey;
  constructor(key: DerivationKey) { super("HKDF"); this.#key = key; }
  override deriveBits(algorithm: unknown, bits: number | null): Promise<Uint8Array> {
    const p = algorithm as Params, key = this.#key;
    const hash = digestNameOf(p.hash);
    const salt = bytesOf(required(p.salt, "salt"), "salt"), info = bytesOf(required(p.info, "info"), "info");
    const length = derivedBytes(bits);
    if (hash === "SHA-256") return Promise.resolve(key.hkdfSha256(salt, info, length));
    else if (hash === "SHA-1") return Promise.resolve(key.hkdfSha1(salt, info, length));
    else if (hash === "SHA-384") return Promise.resolve(key.hkdfSha384(salt, info, length));
    else if (hash === "SHA-512") return Promise.resolve(key.hkdfSha512(salt, info, length));
    else throw unsupported(hash);
  }
}

class Pbkdf2Material extends Material {
  #key: DerivationKey;
  constructor(key: DerivationKey) { super("PBKDF2"); this.#key = key; }
  override deriveBits(algorithm: unknown, bits: number | null): Promise<Uint8Array> {
    const p = algorithm as Params, key = this.#key;
    const hash = digestNameOf(p.hash);
    const salt = bytesOf(required(p.salt, "salt"), "salt");
    const iterations = unsignedLong(required(p.iterations, "iterations"), "iterations");
    const length = derivedBytes(bits);
    if (iterations === 0) throw operationError();
    if (hash === "SHA-256") return key.pbkdf2Sha256(salt, iterations, length);
    else if (hash === "SHA-1") return key.pbkdf2Sha1(salt, iterations, length);
    else if (hash === "SHA-384") return key.pbkdf2Sha384(salt, iterations, length);
    else if (hash === "SHA-512") return key.pbkdf2Sha512(salt, iterations, length);
    else throw unsupported(hash);
  }
}

function derivationImporter(name: string, material: (key: DerivationKey) => Material): Importer {
  return {
    bits: () => null,
    import: (format, data, extractable, usages) => {
      allow(usages, ["deriveKey", "deriveBits"]);
      if (extractable) throw new DOMException(name + " keys are not extractable", "SyntaxError");
      if (format !== "raw") throw notSupported("Unable to import " + name + " key with format " + format);
      const secret = bytesOf(data, "keyData");
      const key = WebCrypto.derivationKey(secret);
      secret.fill(0);
      return new CryptoKey("secret", false, { name }, usages, material(key));
    },
  };
}
export function hkdfImporter(): Importer { return derivationImporter("HKDF", key => new HkdfMaterial(key)); }
export function pbkdf2Importer(): Importer { return derivationImporter("PBKDF2", key => new Pbkdf2Material(key)); }

// ---- signature keys -----------------------------------------------------------------------------------------------------

type Verify = (key: Uint8Array, data: Uint8Array, signature: Uint8Array) => boolean;

/** One signature algorithm: the formats of its keys and what its keys do. A public key is a point, or RSAPublicKey DER. */
interface Scheme {
  readonly name: string;
  readonly algorithm: (point: Uint8Array) => object;
  /** The JWK "alg" values it accepts. */
  readonly jose: readonly string[];
  readonly rawPublic: boolean;
  readonly spki: (point: Uint8Array) => Uint8Array;
  readonly pkcs8: (key: PrivateKey) => Uint8Array;
  readonly publicJwk: (point: Uint8Array) => JsonWebKey;
  readonly privateJwk: (key: PrivateKey) => JsonWebKey;
  readonly verify: Verify;
  /** Refuses the parameters of sign and verify that this runtime does not take. */
  readonly check: (algorithm: unknown) => void;
}

class PublicMaterial extends Material {
  readonly #scheme: Scheme;
  readonly #point: Uint8Array;
  constructor(scheme: Scheme, point: Uint8Array) { super(scheme.name); this.#scheme = scheme; this.#point = point; }
  override verify(algorithm: unknown, data: Uint8Array, signature: Uint8Array): boolean {
    this.#scheme.check(algorithm);
    return this.#scheme.verify(this.#point, data, signature);
  }
  override bytes(format: string): Uint8Array {
    if (format === "spki") return this.#scheme.spki(this.#point);
    if (format === "raw" && this.#scheme.rawPublic) return this.#point.slice();
    if (format === "pkcs8") throw invalidAccess("Unable to export a public key in pkcs8 format");
    return super.bytes(format);
  }
  override jwk(): JsonWebKey { return this.#scheme.publicJwk(this.#point); }
}

class PrivateMaterial extends Material {
  readonly #scheme: Scheme;
  readonly #key: PrivateKey;
  constructor(scheme: Scheme, key: PrivateKey) { super(scheme.name); this.#scheme = scheme; this.#key = key; }
  override sign(algorithm: unknown, data: Uint8Array): Uint8Array {
    this.#scheme.check(algorithm);
    return this.#key.sign(data);
  }
  override bytes(format: string): Uint8Array {
    if (format === "pkcs8") return this.#scheme.pkcs8(this.#key);
    if (format === "spki" || (format === "raw" && this.#scheme.rawPublic)) throw invalidAccess("Unable to export a private key in " + format + " format");
    return super.bytes(format);
  }
  override jwk(): JsonWebKey { return this.#scheme.privateJwk(this.#key); }
}

/** Refuses usages the key of this format cannot have, before its data is read. */
function allowFormat(scheme: Scheme, format: string, data: unknown, usages: string[]): void {
  if (format === "pkcs8" || (format === "jwk" && jwkObject(data).d !== undefined)) allow(usages, ["sign"]);
  else if (format !== "raw" || scheme.rawPublic) allow(usages, ["verify"]);
}
function publicKey(scheme: Scheme, point: Uint8Array, extractable: boolean, usages: string[]): CryptoKey {
  return new CryptoKey("public", extractable, scheme.algorithm(point), usages, new PublicMaterial(scheme, point));
}
function privateKey(scheme: Scheme, load: () => PrivateKey, extractable: boolean, usages: string[]): CryptoKey {
  let key: PrivateKey;
  try { key = load(); } catch (e) { throw e instanceof DOMException ? e : dataError("Invalid keyData"); }
  return new CryptoKey("private", extractable, scheme.algorithm(key.publicKey()), usages, new PrivateMaterial(scheme, key));
}
/** The usages are checked before anything is generated. */
function newPair(scheme: Scheme, generate: () => PrivateKey, extractable: boolean, usages: string[]): CryptoKeyPair {
  allow(usages, ["sign", "verify"]);
  const own = usages.filter(u => u === "sign");
  needUsage(own);
  const key = generate();
  return {
    publicKey: publicKey(scheme, key.publicKey(), true, usages.filter(u => u === "verify")),
    privateKey: privateKey(scheme, () => key, extractable, own),
  };
}

function schemeJwk(scheme: Scheme, data: unknown, kty: string, extractable: boolean, usages: readonly string[]): JsonWebKey {
  const jwk = jwkOf(data, kty, "sig", undefined, extractable, usages);
  if (jwk.alg !== undefined && !scheme.jose.includes(jwk.alg)) throw dataError("JWK \"alg\" does not match the requested algorithm");
  return jwk;
}
function withSecret(jwk: JsonWebKey, secret: Uint8Array): JsonWebKey {
  try { jwk.d = toBase64url(secret); return jwk; } finally { secret.fill(0); }
}
function notDerived(): number | null { throw notSupported("Unsupported derived key type"); }
function noFormat(scheme: Scheme, format: string): DOMException { return notSupported("Unable to import " + scheme.name + " key with format " + format); }

// ---- Ed25519 ------------------------------------------------------------------------------------------------------------

function ed25519Scheme(): Scheme {
  const name = "Ed25519", jwk = (point: Uint8Array): JsonWebKey => ({ kty: "OKP", crv: name, x: toBase64url(point), alg: name });
  return {
    name,
    algorithm: () => ({ name }),
    jose: [name, "EdDSA"],
    rawPublic: true,
    spki: point => writeSpki(OID_ED25519, "", point),
    pkcs8: key => {
      const secret = key.secret(), inner = writeCurvePrivate(secret);
      secret.fill(0);
      try { return writePkcs8(OID_ED25519, "", inner); } finally { inner.fill(0); }
    },
    publicJwk: jwk,
    privateJwk: key => withSecret(jwk(key.publicKey()), key.secret()),
    verify: (key, data, signature) => WebCrypto.verifyEd25519(key, data, signature),
    check: () => {},
  };
}

export function ed25519Importer(): Importer {
  const scheme = ed25519Scheme();
  return {
    bits: notDerived,
    import: (format, data, extractable, usages) => {
      allowFormat(scheme, format, data, usages);
      const open = (key: Uint8Array): CryptoKey => {
        if (key.length !== 32) throw dataError("Invalid keyData");
        return publicKey(scheme, key.slice(), extractable, usages);
      };
      if (format === "raw") return open(bytesOf(data, "keyData"));
      else if (format === "spki" || format === "pkcs8") {
        const bytes = bytesOf(data, "keyData"), info = format === "spki" ? readSpki(bytes) : readPkcs8(bytes);
        if (info.oid !== OID_ED25519 || info.curve !== "") throw dataError("Invalid key type");
        if (format === "spki") return open(info.key);
        // pkcs8 carries no public key
        return privateKey(scheme, () => WebCrypto.ed25519(readCurvePrivate(info.key), new Uint8Array(0)), extractable, usages);
      } else if (format === "jwk") {
        const jwk = schemeJwk(scheme, data, "OKP", extractable, usages);
        if (jwk.crv !== scheme.name) throw dataError("JWK \"crv\" Parameter and algorithm name mismatch");
        const x = base64url(jwk.x);
        return jwk.d === undefined ? open(x) : privateKey(scheme, () => WebCrypto.ed25519(base64url(jwk.d), x), extractable, usages);
      } else throw noFormat(scheme, format);
    },
  };
}
export function generateEd25519(extractable: boolean, usages: string[]): CryptoKeyPair {
  return newPair(ed25519Scheme(), () => WebCrypto.generateEd25519(), extractable, usages);
}

// ---- ECDSA --------------------------------------------------------------------------------------------------------------

export interface EcdsaCurve {
  readonly name: string;
  readonly oid: string;
  /** Octets of a coordinate and of the scalar. */
  readonly size: number;
  readonly jose: string;
  /** The only digest ring signs with on this curve. */
  readonly hash: string;
  readonly load: (scalar: Uint8Array, point: Uint8Array) => PrivateKey;
  readonly generate: () => PrivateKey;
  readonly verify: Verify;
}
export function ecdsaP256(): EcdsaCurve {
  return { name: "P-256", oid: OID_P256, size: 32, jose: "ES256", hash: "SHA-256", load: (d, q) => WebCrypto.p256(d, q), generate: () => WebCrypto.generateP256(),
    verify: (key, data, signature) => WebCrypto.verifyP256(key, data, signature) };
}
export function ecdsaP384(): EcdsaCurve {
  return { name: "P-384", oid: OID_P384, size: 48, jose: "ES384", hash: "SHA-384", load: (d, q) => WebCrypto.p384(d, q), generate: () => WebCrypto.generateP384(),
    verify: (key, data, signature) => WebCrypto.verifyP384(key, data, signature) };
}
export function ecdsaCurve(namedCurve: unknown): EcdsaCurve {
  if (namedCurve === undefined) throw new TypeError("Algorithm: namedCurve: Missing or not a string");
  const name = __rt_toString(namedCurve);
  if (name === "P-256") return ecdsaP256();
  else if (name === "P-384") return ecdsaP384();
  else throw notSupported("Unrecognized namedCurve");
}

function ecdsaScheme(curve: EcdsaCurve): Scheme {
  const { size } = curve;
  const half = (point: Uint8Array, i: number): string => toBase64url(point.subarray(1 + i * size, 1 + (i + 1) * size));
  const jwk = (point: Uint8Array): JsonWebKey => ({ kty: "EC", x: half(point, 0), y: half(point, 1), crv: curve.name });
  return {
    name: "ECDSA",
    algorithm: () => ({ name: "ECDSA", namedCurve: curve.name }),
    jose: [curve.jose],
    rawPublic: true,
    spki: point => writeSpki(OID_EC, curve.oid, point),
    pkcs8: key => {
      const secret = key.secret(), inner = writeEcPrivate(secret, key.publicKey());
      secret.fill(0);
      try { return writePkcs8(OID_EC, curve.oid, inner); } finally { inner.fill(0); }
    },
    publicJwk: jwk,
    privateJwk: key => withSecret(jwk(key.publicKey()), key.secret()),
    verify: curve.verify,
    check: algorithm => {
      if (digestOf((algorithm as Params).hash).name !== curve.hash) throw notSupported("ECDSA with " + curve.name + " supports only " + curve.hash);
    },
  };
}

export function ecdsaImporter(curve: EcdsaCurve): Importer {
  const scheme = ecdsaScheme(curve), { size } = curve;
  return {
    bits: notDerived,
    import: (format, data, extractable, usages) => {
      allowFormat(scheme, format, data, usages);
      const open = (point: Uint8Array): CryptoKey => {
        if (point.length === size + 1 && (point[0] === 2 || point[0] === 3)) throw notSupported("Compressed points are not supported");
        if (point.length !== 2 * size + 1 || point[0] !== 4) throw dataError("Invalid keyData");
        return publicKey(scheme, point.slice(), extractable, usages);
      };
      if (format === "raw") return open(bytesOf(data, "keyData"));
      else if (format === "spki" || format === "pkcs8") {
        const bytes = bytesOf(data, "keyData"), info = format === "spki" ? readSpki(bytes) : readPkcs8(bytes);
        if (info.oid !== OID_EC || info.curve !== curve.oid) throw dataError("Named curve mismatch");
        if (format === "spki") return open(info.key);
        const { d, point } = readEcPrivate(info.key, curve.oid);
        // ring does not derive a public key from a scalar
        if (point.length === 0) throw notSupported("A pkcs8 ECDSA key without its public key is not supported");
        return privateKey(scheme, () => curve.load(d, point), extractable, usages);
      } else if (format === "jwk") {
        const jwk = schemeJwk(scheme, data, "EC", extractable, usages);
        if (jwk.crv !== curve.name) throw dataError("JWK \"crv\" does not match the requested algorithm");
        const x = base64url(jwk.x), y = base64url(jwk.y);
        if (x.length !== size || y.length !== size) throw dataError("Invalid JWK EC key");
        const point = new Uint8Array(1 + 2 * size);
        point[0] = 4;
        point.set(x, 1);
        point.set(y, 1 + size);
        return jwk.d === undefined ? open(point) : privateKey(scheme, () => curve.load(base64url(jwk.d), point), extractable, usages);
      } else throw noFormat(scheme, format);
    },
  };
}
export function generateEcdsa(curve: EcdsaCurve, extractable: boolean, usages: string[]): CryptoKeyPair {
  return newPair(ecdsaScheme(curve), curve.generate, extractable, usages);
}

// ---- RSASSA-PKCS1-v1_5 and RSA-PSS ----------------------------------------------------------------------------------------

function bitLength(value: Uint8Array): number { return value.length === 0 ? 0 : value.length * 8 - Math.clz32(value[0]!) + 24; }

function rsaParts() { return ["n", "e", "d", "p", "q", "dp", "dq", "qi"] as const; }

function rsaJwk(alg: string, parts: Uint8Array[]): JsonWebKey {
  const out: JsonWebKey = { kty: "RSA", alg }, names = rsaParts();
  parts.forEach((part, i) => { out[names[i]!] = toBase64url(part); });
  return out;
}

/** ring takes 2048-bit and larger moduli, private keys up to 4096 bits, and exponents from 65537 up. */
function checkRsa(n: Uint8Array, e: Uint8Array, limit: number): void {
  const bits = bitLength(n);
  if (bits < 2048 || bits > limit || e.length < 3) throw notSupported("RSA keys have 2048 to " + limit + " bits and an exponent of at least 65537");
}

/** `load` gets RSAPrivateKey DER. */
function rsaImporter(name: string, jose: string, hash: unknown, load: (der: Uint8Array) => PrivateKey, verify: Verify): Importer {
  const digest = digestOf(hash), alg = jose + digest.jose;
  const scheme: Scheme = {
    name,
    algorithm: point => {
      const [n, e] = readIntegers(point, 2);
      return { name, modulusLength: bitLength(n!), publicExponent: e!.slice(), hash: { name: digest.name } };
    },
    jose: [alg],
    rawPublic: false,
    spki: point => writeSpki(OID_RSA, "", point),
    pkcs8: key => {
      const secret = key.secret();
      try { return writePkcs8(OID_RSA, "", secret); } finally { secret.fill(0); }
    },
    publicJwk: point => rsaJwk(alg, readIntegers(point, 2)),
    privateJwk: key => {
      const secret = key.secret();
      try { return rsaJwk(alg, readIntegers(secret, 9).slice(1)); } finally { secret.fill(0); }
    },
    verify,
    check: algorithm => {
      if (name === "RSA-PSS" && unsignedLong((algorithm as Params).saltLength, "saltLength") !== digest.size)
        throw notSupported("RSA-PSS supports only a saltLength equal to the digest's length");
    },
  };
  return {
    bits: notDerived,
    import: (format, data, extractable, usages) => {
      allowFormat(scheme, format, data, usages);
      const open = (der: Uint8Array): CryptoKey => {
        const [n, e] = readIntegers(der, 2);
        checkRsa(n!, e!, 8192);
        return publicKey(scheme, der.slice(), extractable, usages);
      };
      const unlock = (der: Uint8Array): CryptoKey => {
        const [, n, e] = readIntegers(der, 9);
        checkRsa(n!, e!, 4096);
        return privateKey(scheme, () => load(der), extractable, usages);
      };
      if (format === "spki" || format === "pkcs8") {
        const bytes = bytesOf(data, "keyData"), info = format === "spki" ? readSpki(bytes) : readPkcs8(bytes);
        if (info.oid !== OID_RSA || info.curve !== "") throw dataError("Invalid key type");
        return format === "spki" ? open(info.key) : unlock(info.key);
      } else if (format === "jwk") {
        const jwk = schemeJwk(scheme, data, "RSA", extractable, usages);
        if (jwk.oth !== undefined) throw notSupported("RSA keys of more than two primes are not supported");
        const parts = (jwk.d === undefined ? rsaParts().slice(0, 2) : rsaParts()).map(part => integer(base64url(jwk[part])));
        return jwk.d === undefined ? open(sequence(parts)) : unlock(sequence([integer(new Uint8Array(1)), ...parts]));
      } else throw noFormat(scheme, format);
    },
  };
}
export function rsaPkcs1Importer(hash: unknown): Importer {
  const name = digestNameOf(hash), rsa = "RSASSA-PKCS1-v1_5";
  if (name === "SHA-256") return rsaImporter(rsa, "RS", hash, k => WebCrypto.rsaPkcs1Sha256(k), (k, d, s) => WebCrypto.verifyRsaPkcs1Sha256(k, d, s));
  else if (name === "SHA-384") return rsaImporter(rsa, "RS", hash, k => WebCrypto.rsaPkcs1Sha384(k), (k, d, s) => WebCrypto.verifyRsaPkcs1Sha384(k, d, s));
  else if (name === "SHA-512") return rsaImporter(rsa, "RS", hash, k => WebCrypto.rsaPkcs1Sha512(k), (k, d, s) => WebCrypto.verifyRsaPkcs1Sha512(k, d, s));
  else throw notSupported("RSA signatures support only SHA-256, SHA-384 and SHA-512");
}
export function rsaPssImporter(hash: unknown): Importer {
  const name = digestNameOf(hash), rsa = "RSA-PSS";
  if (name === "SHA-256") return rsaImporter(rsa, "PS", hash, k => WebCrypto.rsaPssSha256(k), (k, d, s) => WebCrypto.verifyRsaPssSha256(k, d, s));
  else if (name === "SHA-384") return rsaImporter(rsa, "PS", hash, k => WebCrypto.rsaPssSha384(k), (k, d, s) => WebCrypto.verifyRsaPssSha384(k, d, s));
  else if (name === "SHA-512") return rsaImporter(rsa, "PS", hash, k => WebCrypto.rsaPssSha512(k), (k, d, s) => WebCrypto.verifyRsaPssSha512(k, d, s));
  else throw notSupported("RSA signatures support only SHA-256, SHA-384 and SHA-512");
}
