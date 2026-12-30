// crypto.subtle besides digest (crypto.ts). Making a key selects the algorithm, everything else follows from the key (crypto/subtle-keys.ts).
//
// importKey, generateKey, deriveKey and unwrapKey each test the name in an else chain that only reads members of the algorithm: a
// literal at the call ("HKDF", { name: "HMAC", … }) then selects a sub-entry with that one arm (lith.web.d.ts overloads,
// fe/assemble/overload-facts.ts). Passing the object itself on, or moving the chain to a shared helper, would link every algorithm.
import { DOMException, SyntaxError, TypeError } from "../values/errors.js";
import { Promise } from "../async/promise.js";
import { __rt_toString } from "../values/core.js";
import { __utf8Encode } from "../binary/buffer.js";
import { __utf8Decode } from "../text/text-encoding.js";
import { dataError } from "./subtle-der.js";
import {
  bufferOf, bytesOf, checkParams, CryptoKey, ecdsaCurve, ecdsaImporter, ecdsaP256, ecdsaP384, ed25519Importer, gcmImporter, generateEcdsa, generateEd25519, generateGcm,
  generateHmac, hkdfImporter, hmacImporter, invalidAccess, nameOf, needUsage, notSupported, operationError, pbkdf2Importer, registered,
  rsaPkcs1Importer, rsaPssImporter, unsupported, usagesOf, type CryptoKeyPair, type Importer, type JsonWebKey, type Material, type Params,
} from "./subtle-keys.js";

export { CryptoKey };

/** What a rejected operation gives: the errors made here as they are, anything the native code throws as an OperationError. */
function failure(e: unknown): unknown {
  return e instanceof DOMException || e instanceof TypeError ? e : operationError();
}
function attempt<T>(work: () => T): Promise<T> {
  try { return Promise.resolve(work()); } catch (e) { return Promise.reject(failure(e)) as Promise<T>; }
}

function formatOf(format: unknown): string {
  const f = __rt_toString(format);
  if (f !== "raw" && f !== "jwk" && f !== "spki" && f !== "pkcs8") throw new TypeError("The provided value '" + f + "' is not a valid enum value of type KeyFormat");
  return f;
}

function importerNamed(name: unknown, hash: unknown, length: unknown, namedCurve: unknown): Importer {
  const n = registered(name);
  if (n === "HMAC") return hmacImporter(hash, length);
  else if (n === "AES-GCM") return gcmImporter(length);
  else if (n === "ECDSA") return ecdsaImporter(ecdsaCurve(namedCurve));
  else if (n === "Ed25519") return ed25519Importer();
  else if (n === "HKDF") return hkdfImporter();
  else if (n === "PBKDF2") return pbkdf2Importer();
  else if (n === "RSASSA-PKCS1-v1_5") return rsaPkcs1Importer(hash);
  else if (n === "RSA-PSS") return rsaPssImporter(hash);
  else throw unsupported(name);
}

function imported(importer: Importer, format: string, data: unknown, extractable: boolean, usages: string[]): CryptoKey {
  const key = importer.import(format, data, extractable, usages);
  if (key.type !== "public") needUsage(usages);
  return key;
}

export function importKey(format: unknown, keyData: unknown, algorithm: unknown, extractable: unknown, keyUsages: unknown): Promise<CryptoKey> {
  const make = (importer: Importer): Promise<CryptoKey> =>
    Promise.resolve(imported(importer, formatOf(format), keyData, Boolean(extractable), usagesOf(keyUsages)));
  try {
    if (algorithm === "HKDF") return make(hkdfImporter());
    else if (algorithm === "PBKDF2") return make(pbkdf2Importer());
    else if (algorithm === "Ed25519") return make(ed25519Importer());
    else if (typeof algorithm === "string") return make(importerNamed(algorithm, undefined, undefined, undefined));
    else if ((algorithm as Params).name === "HMAC") return make(hmacImporter((algorithm as Params).hash, (algorithm as Params).length));
    else if ((algorithm as Params).name === "AES-GCM") return make(gcmImporter(undefined));
    else if ((algorithm as Params).name === "ECDSA") {
      if ((algorithm as Params).namedCurve === "P-256") return make(ecdsaImporter(ecdsaP256()));
      else if ((algorithm as Params).namedCurve === "P-384") return make(ecdsaImporter(ecdsaP384()));
      else return make(ecdsaImporter(ecdsaCurve((algorithm as Params).namedCurve)));
    } else if ((algorithm as Params).name === "Ed25519") return make(ed25519Importer());
    else if ((algorithm as Params).name === "HKDF") return make(hkdfImporter());
    else if ((algorithm as Params).name === "PBKDF2") return make(pbkdf2Importer());
    else if ((algorithm as Params).name === "RSASSA-PKCS1-v1_5") return make(rsaPkcs1Importer((algorithm as Params).hash));
    else if ((algorithm as Params).name === "RSA-PSS") return make(rsaPssImporter((algorithm as Params).hash));
    else return make(importerNamed((algorithm as Params).name, (algorithm as Params).hash, (algorithm as Params).length, (algorithm as Params).namedCurve));
  } catch (e) {
    return Promise.reject(failure(e)) as Promise<CryptoKey>;
  }
}

function generateNamed(name: unknown, hash: unknown, length: unknown, namedCurve: unknown, extractable: boolean, usages: string[]): CryptoKey | CryptoKeyPair {
  const n = registered(name);
  if (n === "HMAC") return generateHmac(hash, length, extractable, usages);
  else if (n === "AES-GCM") return generateGcm(length, extractable, usages);
  else if (n === "ECDSA") return generateEcdsa(ecdsaCurve(namedCurve), extractable, usages);
  else if (n === "Ed25519") return generateEd25519(extractable, usages);
  else if (n === undefined) throw unsupported(name);
  else throw notSupported("Generating " + n + " keys is not supported; importKey takes an existing key");
}

export function generateKey(algorithm: unknown, extractable: unknown, keyUsages: unknown): Promise<CryptoKey | CryptoKeyPair> {
  try {
    const ext = Boolean(extractable), usages = usagesOf(keyUsages);
    if (algorithm === "Ed25519") return Promise.resolve(generateEd25519(ext, usages));
    else if (typeof algorithm === "string") return Promise.resolve(generateNamed(algorithm, undefined, undefined, undefined, ext, usages));
    else if ((algorithm as Params).name === "HMAC")
      return Promise.resolve(generateHmac((algorithm as Params).hash, (algorithm as Params).length, ext, usages));
    else if ((algorithm as Params).name === "AES-GCM") return Promise.resolve(generateGcm((algorithm as Params).length, ext, usages));
    else if ((algorithm as Params).name === "ECDSA") {
      if ((algorithm as Params).namedCurve === "P-256") return Promise.resolve(generateEcdsa(ecdsaP256(), ext, usages));
      else if ((algorithm as Params).namedCurve === "P-384") return Promise.resolve(generateEcdsa(ecdsaP384(), ext, usages));
      else return Promise.resolve(generateEcdsa(ecdsaCurve((algorithm as Params).namedCurve), ext, usages));
    } else if ((algorithm as Params).name === "Ed25519") return Promise.resolve(generateEd25519(ext, usages));
    else return Promise.resolve(generateNamed((algorithm as Params).name, (algorithm as Params).hash, (algorithm as Params).length, (algorithm as Params).namedCurve,
      ext, usages));
  } catch (e) {
    return Promise.reject(failure(e)) as Promise<CryptoKey | CryptoKeyPair>;
  }
}

/** Whether the algorithm has the operation a usage stands for. */
function operates(name: string, usage: string): boolean {
  switch (usage) {
    case "sign": case "verify": return name === "HMAC" || name === "ECDSA" || name === "Ed25519" || name === "RSASSA-PKCS1-v1_5" || name === "RSA-PSS";
    case "deriveKey": case "deriveBits": return name === "HKDF" || name === "PBKDF2";
    default: return name === "AES-GCM";
  }
}

/** The code of `key`, when it is a key of `algorithm` and allows `usage`. */
function materialFor(algorithm: unknown, key: unknown, usage: string): Material {
  const material = CryptoKey.__materialOf(key);
  const name = registered(nameOf(algorithm));
  if (name === undefined) throw unsupported(nameOf(algorithm));
  if (!operates(name, usage)) throw notSupported(name + " has no " + usage + " operation");
  checkParams(name, algorithm);
  if (material.name !== name) throw invalidAccess("Key algorithm mismatch");
  if (!(key as CryptoKey).usages.includes(usage)) throw invalidAccess("Unable to use this key to " + usage);
  return material;
}

export function sign(algorithm: unknown, key: unknown, data: unknown): Promise<ArrayBuffer> {
  return attempt(() => {
    const bytes = bytesOf(data, "data");
    return bufferOf(materialFor(algorithm, key, "sign").sign(algorithm, bytes));
  });
}
export function verify(algorithm: unknown, key: unknown, signature: unknown, data: unknown): Promise<boolean> {
  return attempt(() => {
    const tag = bytesOf(signature, "signature"), bytes = bytesOf(data, "data");
    return materialFor(algorithm, key, "verify").verify(algorithm, bytes, tag);
  });
}
export function encrypt(algorithm: unknown, key: unknown, data: unknown): Promise<ArrayBuffer> {
  return attempt(() => {
    const bytes = bytesOf(data, "data");
    return bufferOf(materialFor(algorithm, key, "encrypt").encrypt(algorithm, bytes));
  });
}
export function decrypt(algorithm: unknown, key: unknown, data: unknown): Promise<ArrayBuffer> {
  return attempt(() => {
    const bytes = bytesOf(data, "data");
    return bufferOf(materialFor(algorithm, key, "decrypt").decrypt(algorithm, bytes));
  });
}

/** `bits` is asked after the algorithm and the key were accepted. */
function derive(algorithm: unknown, key: unknown, usage: string, bits: () => number | null): Promise<Uint8Array> {
  const failed = (e: unknown): Promise<Uint8Array> => Promise.reject(failure(e)) as Promise<Uint8Array>;
  try { return materialFor(algorithm, key, usage).deriveBits(algorithm, bits()).catch(failed); } catch (e) { return failed(e); }
}
export function deriveBits(algorithm: unknown, baseKey: unknown, length?: unknown): Promise<ArrayBuffer> {
  return derive(algorithm, baseKey, "deriveBits", () => length === undefined || length === null ? null : Number(length)).then(bufferOf);
}

export function deriveKey(algorithm: unknown, baseKey: unknown, derivedKeyType: unknown, extractable: unknown, keyUsages: unknown): Promise<CryptoKey> {
  const make = (importer: Importer): Promise<CryptoKey> => {
    const ext = Boolean(extractable), usages = usagesOf(keyUsages);
    return derive(algorithm, baseKey, "deriveKey", importer.bits).then((secret: Uint8Array) => {
      try { return imported(importer, "raw", secret, ext, usages); } finally { secret.fill(0); }
    });
  };
  try {
    if (derivedKeyType === "HKDF") return make(hkdfImporter());
    else if (derivedKeyType === "PBKDF2") return make(pbkdf2Importer());
    else if (typeof derivedKeyType === "string") return make(importerNamed(derivedKeyType, undefined, undefined, undefined));
    else if ((derivedKeyType as Params).name === "HMAC") return make(hmacImporter((derivedKeyType as Params).hash, (derivedKeyType as Params).length));
    else if ((derivedKeyType as Params).name === "AES-GCM") return make(gcmImporter((derivedKeyType as Params).length));
    else return make(importerNamed((derivedKeyType as Params).name, (derivedKeyType as Params).hash, (derivedKeyType as Params).length,
      (derivedKeyType as Params).namedCurve));
  } catch (e) {
    return Promise.reject(failure(e)) as Promise<CryptoKey>;
  }
}

function exported(format: string, key: unknown): Uint8Array | JsonWebKey {
  const material = CryptoKey.__materialOf(key), k = key as CryptoKey;
  if (material.name === "HKDF" || material.name === "PBKDF2") throw notSupported("Unable to export a " + material.name + " key");
  if (!k.extractable) throw invalidAccess("key is not extractable");
  if (format !== "jwk") return material.bytes(format);
  // The order of the members is that of Node.
  const parts = material.jwk(), jwk: JsonWebKey = { key_ops: k.usages, ext: true };
  if (parts.alg !== undefined) jwk.alg = parts.alg;
  return Object.assign(jwk, parts);
}
export function exportKey(format: unknown, key: unknown): Promise<ArrayBuffer | JsonWebKey> {
  return attempt(() => {
    const out = exported(formatOf(format), key);
    return out instanceof Uint8Array ? bufferOf(out) : out;
  });
}

export function wrapKey(format: unknown, key: unknown, wrappingKey: unknown, wrapAlgorithm: unknown): Promise<ArrayBuffer> {
  return attempt(() => {
    const f = formatOf(format), material = materialFor(wrapAlgorithm, wrappingKey, "wrapKey");
    const out = exported(f, key);
    const bytes = out instanceof Uint8Array ? out : __utf8Encode(JSON.stringify(out));
    try { return bufferOf(material.encrypt(wrapAlgorithm, bytes)); } finally { bytes.fill(0); }
  });
}

export function unwrapKey(format: unknown, wrappedKey: unknown, unwrappingKey: unknown, unwrapAlgorithm: unknown, unwrappedKeyAlgorithm: unknown,
  extractable: unknown, keyUsages: unknown): Promise<CryptoKey> {
  const make = (importer: Importer): Promise<CryptoKey> => {
    const f = formatOf(format), usages = usagesOf(keyUsages), wrapped = bytesOf(wrappedKey, "wrappedKey");
    const bytes = materialFor(unwrapAlgorithm, unwrappingKey, "unwrapKey").decrypt(unwrapAlgorithm, wrapped);
    let data: unknown = bytes;
    if (f === "jwk") {
      try { data = JSON.parse(__utf8Decode(bytes, false)); } catch (e) { throw e instanceof SyntaxError ? dataError("Invalid wrapped JWK key") : e; }
    }
    try { return Promise.resolve(imported(importer, f, data, Boolean(extractable), usages)); } finally { bytes.fill(0); }
  };
  try {
    if (unwrappedKeyAlgorithm === "HKDF") return make(hkdfImporter());
    else if (unwrappedKeyAlgorithm === "PBKDF2") return make(pbkdf2Importer());
    else if (unwrappedKeyAlgorithm === "Ed25519") return make(ed25519Importer());
    else if (typeof unwrappedKeyAlgorithm === "string") return make(importerNamed(unwrappedKeyAlgorithm, undefined, undefined, undefined));
    else if ((unwrappedKeyAlgorithm as Params).name === "HMAC")
      return make(hmacImporter((unwrappedKeyAlgorithm as Params).hash, (unwrappedKeyAlgorithm as Params).length));
    else if ((unwrappedKeyAlgorithm as Params).name === "AES-GCM") return make(gcmImporter(undefined));
    else return make(importerNamed((unwrappedKeyAlgorithm as Params).name, (unwrappedKeyAlgorithm as Params).hash,
      (unwrappedKeyAlgorithm as Params).length, (unwrappedKeyAlgorithm as Params).namedCurve));
  } catch (e) {
    return Promise.reject(failure(e)) as Promise<CryptoKey>;
  }
}
