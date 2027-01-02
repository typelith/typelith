// lith:crypto on Node, for the Node reference process (tools/corpus/reference.mjs).
import {
  createCipheriv, createDecipheriv, createHash as nodeCreateHash, createHmac, createPrivateKey,
  createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, pbkdf2Sync, randomBytes as nodeRandomBytes,
  sign as nodeSign, timingSafeEqual as nodeTimingSafeEqual, verify as nodeVerify,
} from "node:crypto";
import { inspect } from "node:util";

const NAMES = {
  "SHA-1": "sha1", "SHA-256": "sha256", "SHA-384": "sha384", "SHA-512": "sha512",
  sha1: "sha1", sha256: "sha256", sha384: "sha384", sha512: "sha512",
};
function nodeName(algorithm) {
  if (!Object.hasOwn(NAMES, algorithm)) throw new Error("Digest method not supported");
  return NAMES[algorithm];
}
function integer(v, min, max) {
  if (!Number.isSafeInteger(v) || v < min || v > max) throw new RangeError("Integer out of range");
  return v;
}
const encoder = new TextEncoder();
const bytesOf = (data) => (typeof data === "string" ? encoder.encode(data) : data);
const plain = (b) => new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
export const toHex = (b) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("hex");

const SECRET_TOKEN = Symbol("SecretKey");
const DIGEST_TOKEN = Symbol("DigestAlgorithm");

export class SecretKey {
  #bytes;
  #byteLength;
  constructor(token, bytes) {
    if (token !== SECRET_TOKEN || !(bytes instanceof Uint8Array)) throw new TypeError("Illegal constructor");
    this.#bytes = bytes;
    this.#byteLength = bytes.length;
  }
  static from(bytes) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected a Uint8Array");
    const copy = bytes.slice();
    bytes.fill(0);
    return new SecretKey(SECRET_TOKEN, copy);
  }
  static generate(length) {
    return new SecretKey(SECRET_TOKEN, plain(nodeRandomBytes(integer(length, 1, 2147483647))));
  }
  static #bytesOf(key) {
    if (!(key instanceof SecretKey)) throw new TypeError("Expected a SecretKey");
    if (key.#bytes === null) throw new TypeError("SecretKey is closed");
    return key.#bytes;
  }
  get length() { return SecretKey.#bytesOf(this).length; }
  equals(other) {
    const a = SecretKey.#bytesOf(this), b = SecretKey.#bytesOf(other);
    return a.length === b.length && nodeTimingSafeEqual(a, b);
  }
  exportBytes() { return SecretKey.#bytesOf(this).slice(); }
  close() { if (this.#bytes !== null) { this.#bytes.fill(0); this.#bytes = null; } }
  [Symbol.dispose]() { this.close(); }
  toJSON() { throw new TypeError("Cannot serialize SecretKey to JSON"); }
  get [Symbol.toStringTag]() { return "SecretKey"; }
  [inspect.custom](_depth, options, inspectFn) {
    return `SecretKey { length: ${inspectFn(this.#byteLength, options)} }`;
  }
}

function withSecret(key, fn) {
  const out = key.exportBytes();
  try { return fn(out); } finally { out.fill(0); }
}

function makeDigest(name) {
  return {
    [DIGEST_TOKEN]: name,
    start() {
      let h = nodeCreateHash(name);
      const live = () => {
        if (!h) throw Object.assign(new Error("Digest already called"), { code: "ERR_CRYPTO_HASH_FINALIZED" });
        return h;
      };
      return {
        update(data) { live().update(data); },
        finish() { const out = plain(live().digest()); h = null; return out; },
      };
    },
    hash: (data) => plain(nodeCreateHash(name).update(data).digest()),
    hmac: (key, data) => plain(createHmac(name, key).update(data).digest()),
  };
}
export const sha1 = makeDigest("sha1");
export const sha256 = makeDigest("sha256");
export const sha384 = makeDigest("sha384");
export const sha512 = makeDigest("sha512");

function digestName(alg) {
  const name = alg?.[DIGEST_TOKEN];
  if (typeof name !== "string") throw new TypeError("Expected a DigestAlgorithm");
  return name;
}

export class Hash {
  #hash;
  constructor(alg) { this.#hash = nodeCreateHash(typeof alg === "string" ? nodeName(alg) : digestName(alg)); }
  update(data) { this.#hash.update(bytesOf(data)); return this; }
  digest(enc) { const out = plain(this.#hash.digest()); return enc === "hex" ? toHex(out) : out; }
}
export const createHash = (alg) => new Hash(nodeName(alg));
export const hash = (alg, data) => new Hash(nodeName(alg)).update(data).digest();
export const digest = (alg, data) => hash(alg, data);

export function hmac(alg, key, data) {
  const name = digestName(alg), msg = bytesOf(data);
  if (key instanceof SecretKey) return withSecret(key, (b) => plain(createHmac(name, b).update(msg).digest()));
  if (typeof key === "string") {
    const raw = bytesOf(key);
    try { return plain(createHmac(name, raw).update(msg).digest()); } finally { raw.fill(0); }
  }
  if (key instanceof Uint8Array) return plain(createHmac(name, key).update(msg).digest());
  throw new TypeError("Expected a SecretKey, Uint8Array or string");
}

export function hkdf(alg, key, salt, info, length) {
  const name = digestName(alg);
  if (key instanceof SecretKey) {
    const outLen = integer(length, 0, 255 * 64);
    return withSecret(key, (b) => SecretKey.from(new Uint8Array(hkdfSync(name, b, salt, info, outLen))));
  }
  if (key instanceof Uint8Array) return SecretKey.from(new Uint8Array(hkdfSync(name, key, salt, info, integer(length, 0, 255 * 64))));
  throw new TypeError("Expected a SecretKey or Uint8Array");
}

export function pbkdf2(alg, password, salt, iterations, length) {
  const name = digestName(alg);
  const run = (iter, outLen, b) => SecretKey.from(plain(pbkdf2Sync(b, salt, iter, outLen, name)));
  if (password instanceof SecretKey) {
    const iter = integer(iterations, 1, 2147483647), outLen = integer(length, 1, 2147483647);
    return withSecret(password, (b) => run(iter, outLen, b));
  }
  if (typeof password === "string") {
    const iter = integer(iterations, 1, 2147483647), outLen = integer(length, 1, 2147483647), raw = bytesOf(password);
    try { return run(iter, outLen, raw); } finally { raw.fill(0); }
  }
  if (password instanceof Uint8Array) return run(integer(iterations, 1, 2147483647), integer(length, 1, 2147483647), password);
  throw new TypeError("Expected a SecretKey, Uint8Array or string");
}

export const randomBytes = (size) => plain(nodeRandomBytes(integer(size, 0, 2147483647)));
export function randomInt(min, max) {
  const upper = max === undefined ? min : max, lower = max === undefined ? 0 : min;
  if (!Number.isSafeInteger(lower) || !Number.isSafeInteger(upper)) throw new RangeError("Expected safe integers");
  const span = integer(upper - lower, 1, 281474976710655), limit = 281474976710656 - (281474976710656 % span);
  for (;;) {
    const b = randomBytes(6);
    let v = 0;
    for (let i = 0; i < 6; i++) v = v * 256 + b[i];
    if (v < limit) return lower + (v % span);
  }
}
export function randomUUIDv7() {
  const b = randomBytes(16);
  let ms = Date.now();
  for (let i = 5; i >= 0; i--) { b[i] = ms % 256; ms = Math.floor(ms / 256); }
  b[6] = (b[6] & 15) | 112;
  b[8] = (b[8] & 63) | 128;
  const h = toHex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
export function timingSafeEqual(a, b) {
  if (a.length !== b.length) throw new RangeError("Input buffers must have the same byte length");
  return nodeTimingSafeEqual(a, b);
}

function cipher(name, keyLen) {
  const opts = name === "chacha20-poly1305" ? { authTagLength: 16 } : undefined;
  return {
    seal: (key, nonce, data, aad) => withSecret(key, (kb) => {
      if (kb.length !== keyLen || nonce.length !== 12) throw new Error("Invalid key or nonce");
      const c = createCipheriv(name, kb, nonce, opts);
      c.setAAD(aad, { plaintextLength: data.length });
      return plain(Buffer.concat([c.update(data), c.final(), c.getAuthTag()]));
    }),
    open: (key, nonce, sealed, aad) => withSecret(key, (kb) => {
      if (kb.length !== keyLen || nonce.length !== 12 || sealed.length < 16) throw new Error("Invalid key, nonce or tag");
      const body = sealed.subarray(0, sealed.length - 16), tag = sealed.subarray(sealed.length - 16);
      const c = createDecipheriv(name, kb, nonce, opts);
      c.setAAD(aad, { plaintextLength: body.length });
      c.setAuthTag(tag);
      return plain(Buffer.concat([c.update(body), c.final()]));
    }),
  };
}
export const aes128Gcm = cipher("aes-128-gcm", 16);
export const aes256Gcm = cipher("aes-256-gcm", 32);
export const chacha20Poly1305 = cipher("chacha20-poly1305", 32);

const spkiKey = (prefix, raw) => createPublicKey({ key: Buffer.concat([Buffer.from(prefix, "hex"), raw]), type: "spki", format: "der" });
const privateOf = (key, kind) => withSecret(key, (kb) => {
  const priv = createPrivateKey({ key: Buffer.from(kb), format: "der", type: "pkcs8" });
  if (priv.asymmetricKeyType !== kind) throw new Error("Invalid key type");
  return priv;
});

export const ed25519 = {
  generate: () => SecretKey.from(plain(generateKeyPairSync("ed25519").privateKey.export({ format: "der", type: "pkcs8" }))),
  publicKey: (key) => { const s = createPublicKey(privateOf(key, "ed25519")).export({ format: "der", type: "spki" }); return plain(s.subarray(s.length - 32)); },
  sign: (key, data) => plain(nodeSign(null, data, privateOf(key, "ed25519"))),
  verify(raw, data, sig) {
    if (raw.length !== 32 || sig.length !== 64) return false;
    try { return nodeVerify(null, data, spkiKey("302a300506032b6570032100", raw), sig); } catch { return false; }
  },
};
export const p256 = {
  generate: () => SecretKey.from(plain(generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "der", type: "pkcs8" }))),
  publicKey: (key) => { const s = createPublicKey(privateOf(key, "ec")).export({ format: "der", type: "spki" }); return plain(s.subarray(s.length - 65)); },
  sign: (key, data) => plain(nodeSign("sha256", data, { key: privateOf(key, "ec"), dsaEncoding: "ieee-p1363" })),
  verify(raw, data, sig) {
    if (raw.length !== 65 || raw[0] !== 4 || sig.length !== 64) return false;
    try { return nodeVerify("sha256", data, { key: spkiKey("3059301306072a8648ce3d020106082a8648ce3d030107034200", raw), dsaEncoding: "ieee-p1363" }, sig); } catch { return false; }
  },
};

export function x25519() {
  let pair = generateKeyPairSync("x25519");
  return {
    publicKey() {
      if (!pair) throw new Error("Key already used");
      const spki = pair.publicKey.export({ format: "der", type: "spki" });
      return plain(spki.subarray(spki.length - 32));
    },
    agree(peer) {
      if (!pair) throw new Error("Key already used");
      const own = pair;
      pair = null;
      return SecretKey.from(plain(diffieHellman({ privateKey: own.privateKey, publicKey: spkiKey("302a300506032b656e032100", peer) })));
    },
    close() { pair = null; },
    [Symbol.dispose]() { pair = null; },
  };
}
