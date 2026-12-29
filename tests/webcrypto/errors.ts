// Which error comes first, and what the shortest, longest and wrongly sized inputs do: run against Node by e2e-subtle-interop.test.mjs.
const subtle = crypto.subtle;
const hex = (b: ArrayBuffer): string => new Uint8Array(b).toHex();
const filled = (n: number): Uint8Array => new Uint8Array(n).fill(7);
async function outcome(work: () => Promise<string>): Promise<string> {
  try { return await work(); } catch (e) { return (e as Error).name; }
}
type Make = AlgorithmIdentifier | HmacImportParams | EcKeyImportParams | RsaHashedImportParams;
type HkdfLike = { name: string; hash: string };
type Format = "raw" | "spki" | "pkcs8";

// ---- importKey: format, usages and data wrong in every combination ----
const makes: [string, Make, KeyUsage][] = [
  ["HMAC", { name: "HMAC", hash: "SHA-256" }, "sign"], ["AES-GCM", "AES-GCM", "encrypt"], ["HKDF", "HKDF", "deriveBits"], ["PBKDF2", "PBKDF2", "deriveKey"],
  ["Ed25519", "Ed25519", "verify"], ["P-256", { name: "ECDSA", namedCurve: "P-256" }, "verify"], ["P-384", { name: "ECDSA", namedCurve: "P-384" }, "sign"],
  ["PKCS1", { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, "verify"], ["PSS", { name: "RSA-PSS", hash: "SHA-512" }, "sign"],
];
const formats: Format[] = ["raw", "spki", "pkcs8"];
for (const [label, make, usage] of makes) {
  const wrong: KeyUsage = usage === "sign" || usage === "verify" ? "encrypt" : "sign";
  const lists: KeyUsage[][] = [[], [usage], [wrong], [usage, wrong], [usage, usage]];
  for (const format of formats) for (const usages of lists) {
    const answers: string[] = [];
    for (const n of [0, 1, 15, 16, 31, 32, 64, 65, 300]) answers.push(await outcome(async () => {
      const key = await subtle.importKey(format, filled(n), make, false, usages);
      return key.type + ":" + key.extractable + ":" + key.usages.join("+");
    }));
    console.log("import", label, format, "[" + usages.join() + "]", answers.join(" "));
  }
  const web: JsonWebKey[] = [{}, { kty: "oct" }, { kty: "oct", k: "" }, { kty: "oct", k: "AAAAAAAAAAAAAAAAAAAAAA" }, { kty: "EC", crv: "P-256" }, { kty: "EC", crv: "P-521", x: "AA", y: "AA" }, { kty: "OKP", crv: "Ed25519" },
    { kty: "OKP", crv: "X25519", x: "AA" }, { kty: "RSA" }, { kty: "RSA", e: "AQAB" }, { kty: "nope" }, { kty: "oct", k: "AAAAAAAAAAAAAAAAAAAAAA", ext: false }, { kty: "oct", k: "AAAAAAAAAAAAAAAAAAAAAA", use: "nope" },
    { kty: "oct", k: "AAAAAAAAAAAAAAAAAAAAAA", key_ops: [] }, { kty: "oct", k: "AAAAAAAAAAAAAAAAAAAAAA", alg: "nope" }];
  for (const usages of lists) {
    const answers: string[] = [];
    for (const jwk of web) answers.push(await outcome(async () => (await subtle.importKey("jwk", jwk, make, true, usages)).type));
    console.log("import", label, "jwk [" + usages.join() + "]", answers.join(" "));
  }
}
for (const name of ["", "nope", "SHA-256", "hmac ", "HMAC"]) console.log("import named", name, await outcome(async () => (await subtle.importKey("raw", filled(16), name, false, ["sign"])).type));
for (const hash of ["", "nope", "SHA256", "HMAC", "sha-1"]) console.log("import hash", hash, await outcome(async () => (await subtle.importKey("raw", filled(16), { name: "HMAC", hash }, false, ["encrypt"])).type));
for (const length of [0, 1, 7, 8, 120, 128, 129, 136, 256]) if (length % 8 === 0) console.log("import hmac length", length, await outcome(async () => (await subtle.importKey("raw", filled(16), { name: "HMAC", hash: "SHA-256", length }, false, ["sign"])).type));

// ---- generateKey ----
const generated: [string, () => Promise<CryptoKey | CryptoKeyPair>][] = [
  ["gcm 0", () => subtle.generateKey({ name: "AES-GCM", length: 0 }, false, ["encrypt"])], ["gcm 100", () => subtle.generateKey({ name: "AES-GCM", length: 100 }, false, ["encrypt"])],
  ["gcm no usage", () => subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [])], ["gcm length and usage", () => subtle.generateKey({ name: "AES-GCM", length: 100 }, false, ["sign"])],
  ["gcm length, no usage", () => subtle.generateKey({ name: "AES-GCM", length: 100 }, false, [])], ["hmac 0", () => subtle.generateKey({ name: "HMAC", hash: "SHA-256", length: 0 }, false, ["sign"])],
  ["hmac 0 and usage", () => subtle.generateKey({ name: "HMAC", hash: "SHA-256", length: 0 }, false, ["encrypt"])], ["hmac hash", () => subtle.generateKey({ name: "HMAC", hash: "nope" }, false, ["encrypt"])],
  ["hmac no usage", () => subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [])], ["ecdsa usage", () => subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["encrypt"])],
  ["ecdsa public only", () => subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["verify"])], ["ecdsa none", () => subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [])],
  ["ed25519 none", () => subtle.generateKey("Ed25519", false, [])], ["ed25519 usage", () => subtle.generateKey("Ed25519", false, ["deriveBits"])], ["hkdf", () => subtle.generateKey("HKDF", false, ["deriveBits"])],
];
for (const [label, make] of generated) console.log("generate", label, await outcome(async () => { await make(); return "made"; }));

// ---- operations: the wrong algorithm, the wrong key, the missing usage and the wrong parameter at once ----
const gcm = await subtle.importKey("raw", filled(16), "AES-GCM", false, ["encrypt"]), mac = await subtle.importKey("raw", filled(16), { name: "HMAC", hash: "SHA-256" }, true, ["sign"]);
const both = await subtle.importKey("raw", filled(32), "AES-GCM", true, ["encrypt", "decrypt", "wrapKey", "unwrapKey"]), kdf = await subtle.importKey("raw", filled(16), "HKDF", false, ["deriveBits"]);
const slow = await subtle.importKey("raw", filled(0), "PBKDF2", false, ["deriveBits", "deriveKey"]), ec = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]) as CryptoKeyPair;
const iv = filled(12), none = filled(0), data = filled(3);
const calls: [string, () => Promise<ArrayBuffer | boolean | CryptoKey>][] = [
  ["encrypt unknown", () => subtle.encrypt("nope", mac, data)], ["encrypt not a cipher", () => subtle.encrypt("HMAC", mac, data)], ["encrypt other key", () => subtle.encrypt({ name: "AES-GCM", iv }, mac, data)],
  ["encrypt other key, tag", () => subtle.encrypt({ name: "AES-GCM", iv, tagLength: 5 }, mac, data)], ["encrypt tag", () => subtle.encrypt({ name: "AES-GCM", iv, tagLength: 5 }, gcm, data)], ["encrypt empty iv", () => subtle.encrypt({ name: "AES-GCM", iv: none }, gcm, data)],
  ["decrypt usage", () => subtle.decrypt({ name: "AES-GCM", iv }, gcm, data)], ["decrypt usage, tag", () => subtle.decrypt({ name: "AES-GCM", iv, tagLength: 5 }, gcm, data)], ["decrypt empty", () => subtle.decrypt({ name: "AES-GCM", iv }, both, none)],
  ["decrypt short", () => subtle.decrypt({ name: "AES-GCM", iv }, both, filled(15))], ["decrypt wrong", () => subtle.decrypt({ name: "AES-GCM", iv }, both, filled(16))],
  ["sign unknown", () => subtle.sign("nope", gcm, data)], ["sign cipher", () => subtle.sign("AES-GCM", gcm, data)], ["sign other key", () => subtle.sign("HMAC", gcm, data)], ["sign ecdsa with hmac key", () => subtle.sign({ name: "ECDSA", hash: "SHA-256" }, mac, data)],
  ["sign ecdsa hash", () => subtle.sign({ name: "ECDSA", hash: "nope" }, mac, data)], ["sign with public", () => subtle.sign({ name: "ECDSA", hash: "SHA-256" }, ec.publicKey, data)], ["verify with private", () => subtle.verify({ name: "ECDSA", hash: "SHA-256" }, ec.privateKey, data, data)],
  ["verify usage", () => subtle.verify("HMAC", mac, data, data)], ["verify empty signature", () => subtle.verify({ name: "ECDSA", hash: "SHA-256" }, ec.publicKey, none, data)], ["verify long signature", () => subtle.verify({ name: "ECDSA", hash: "SHA-256" }, ec.publicKey, filled(65), data)],
  ["missing iv, other key", () => subtle.encrypt({ name: "AES-GCM" }, mac, data)], ["missing hash, other key", () => subtle.sign("ECDSA", mac, data)], ["missing salt, other key", () => subtle.deriveBits({ name: "HKDF", hash: "nope" } as HkdfLike, mac, 8)],
  ["missing saltLength, other key", () => subtle.sign("RSA-PSS", mac, data)], ["pbkdf2 as a string", () => subtle.deriveBits("PBKDF2", slow, 8)],
  ["derive unknown", () => subtle.deriveBits("nope", kdf, 8)], ["derive other key", () => subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: none, info: none }, slow, 8)], ["derive hash, other key", () => subtle.deriveBits({ name: "HKDF", hash: "nope", salt: none, info: none }, slow, 8)],
  ["derive null", () => subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: none, info: none }, kdf, null)], ["derive 0", () => subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: none, info: none }, kdf, 0)], ["derive 9", () => subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: none, info: none }, kdf, 9)],
  ["derive longest", () => subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: none, info: none }, kdf, 255 * 256)], ["derive too long", () => subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: none, info: none }, kdf, 255 * 256 + 8)],
  ["derive usage", () => subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: none, info: none }, kdf, { name: "AES-GCM", length: 128 }, false, ["encrypt"])], ["pbkdf2 0 iterations", () => subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: none, iterations: 0 }, slow, 8)],
  ["pbkdf2 empty secret and salt", () => subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: none, iterations: 1 }, slow, 256)], ["pbkdf2 length", () => subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: none, iterations: 1 }, slow, 12)],
  ["deriveKey usage of the result", () => subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: none, iterations: 1 }, slow, { name: "AES-GCM", length: 128 }, false, ["sign"])], ["deriveKey none", () => subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: none, iterations: 1 }, slow, { name: "AES-GCM", length: 128 }, false, [])],
  ["deriveKey length", () => subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: none, iterations: 1 }, slow, { name: "AES-GCM", length: 100 }, false, ["encrypt"])], ["deriveKey unknown, length", () => subtle.deriveKey("nope", slow, { name: "AES-GCM", length: 100 }, false, ["encrypt"])], ["deriveKey other key, length", () => subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: none, iterations: 1 }, kdf, { name: "AES-GCM", length: 100 }, false, ["encrypt"])],
  ["export", () => subtle.exportKey("raw", gcm)], ["export format", () => subtle.exportKey("spki", mac)], ["export format, not extractable", () => subtle.exportKey("spki", gcm)],
  ["export kdf", () => subtle.exportKey("raw", kdf)], ["export private as raw", () => subtle.exportKey("raw", ec.privateKey)], ["export public as pkcs8", () => subtle.exportKey("pkcs8", ec.publicKey)],
  ["wrap not extractable", () => subtle.wrapKey("raw", gcm, both, { name: "AES-GCM", iv })], ["wrap usage", () => subtle.wrapKey("raw", mac, gcm, { name: "AES-GCM", iv })], ["wrap other key", () => subtle.wrapKey("raw", mac, mac, { name: "AES-GCM", iv })],
  ["unwrap wrong", () => subtle.unwrapKey("raw", filled(32), both, { name: "AES-GCM", iv }, "AES-GCM", false, ["encrypt"])], ["unwrap usage", () => subtle.unwrapKey("raw", filled(32), gcm, { name: "AES-GCM", iv }, "AES-GCM", false, ["encrypt"])],
];
for (const [label, call] of calls) console.log("call", label, await outcome(async () => {
  const got = await call();
  return got instanceof ArrayBuffer ? got.byteLength + ":" + hex(got).slice(0, 64) : String(got);
}));

// ---- empty and long inputs ----
const long = new Uint8Array((1 << 20) + 1);
for (let i = 0; i < long.length; i++) long[i] = i * 31 + (i >> 8);
const digest = async (b: ArrayBuffer): Promise<string> => b.byteLength + ":" + hex(await subtle.digest("SHA-256", b));
const ring = await subtle.generateKey("Ed25519", false, ["sign", "verify"]) as CryptoKeyPair;
for (const input of [none, long]) {
  const sealed = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: input }, both, input);
  console.log(input.length, await digest(sealed), await digest(await subtle.decrypt({ name: "AES-GCM", iv, additionalData: input }, both, sealed)), await digest(await subtle.sign("HMAC", mac, input)));
  const long_key = await outcome(async () => await digest(await subtle.sign("HMAC", await subtle.importKey("raw", input, { name: "HMAC", hash: "SHA-512" }, false, ["sign"]), input)));
  console.log("hmac key", long_key);
  console.log(await subtle.verify("Ed25519", ring.publicKey, await subtle.sign("Ed25519", ring.privateKey, input), input), await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, ec.publicKey, await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, ec.privateKey, input), input));
  // Node refuses an info of more than 1024 bytes, a limit the specification does not have
  console.log(await digest(await subtle.deriveBits({ name: "HKDF", hash: "SHA-384", salt: input, info: input.subarray(0, 1000) }, kdf, 256)));
}
