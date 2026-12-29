// crypto.subtle: symmetric keys, derivation and the errors, against Node. Every rejection prints its name only.
const enc = new TextEncoder();
const hex = (b: ArrayBuffer): string => new Uint8Array(b).toHex();
const un = (s: string): Uint8Array => Uint8Array.fromHex(s);
async function fails(label: string, work: () => Promise<unknown>): Promise<void> {
  try { console.log(label, "no error", typeof await work()); } catch (e) { console.log(label, (e as Error).name); }
}
const show = (k: CryptoKey): string => k.type + " " + k.extractable + " " + k.algorithm.name + " " + k.usages.join(",");

// RFC 4231 cases 1 and 2, RFC 2202 case 2
const mac = await crypto.subtle.importKey("raw", un("0b".repeat(20)), { name: "HMAC", hash: "SHA-256" }, true, ["verify", "sign"]);
console.log(show(mac), hex(await crypto.subtle.sign("HMAC", mac, enc.encode("Hi There"))));
for (const hash of ["SHA-1", "SHA-256", "SHA-384", "sha-512"]) {
  const key = await crypto.subtle.importKey("raw", enc.encode("Jefe"), { name: "hmac", hash }, true, ["sign", "verify"]);
  const data = enc.encode("what do ya want for nothing?");
  const tag = await crypto.subtle.sign({ name: "Hmac" }, key, data);
  const bad = new Uint8Array(tag.slice(0));
  bad[0] = bad[0]! ^ 1;
  const jwk = await crypto.subtle.exportKey("jwk", key);
  console.log(hash, hex(tag), await crypto.subtle.verify("HMAC", key, tag, data), await crypto.subtle.verify("HMAC", key, bad, data),
    await crypto.subtle.verify("HMAC", key, new Uint8Array(tag).subarray(1), data), jwk.kty, jwk.k, jwk.alg, jwk.key_ops!.join(), jwk.ext);
  const again = await crypto.subtle.importKey("jwk", jwk, { name: "HMAC", hash }, false, ["verify"]);
  console.log(show(again), await crypto.subtle.verify("HMAC", again, tag, data));
}

// AES-GCM: NIST GCM test cases 2, 4 (128 bit) and 16 (256 bit)
const vectors: [string, string, string, string, string][] = [
  ["00000000000000000000000000000000", "000000000000000000000000", "00000000000000000000000000000000", "", "0388dace60b6a392f328c2b971b2fe78ab6e47d42cec13bdf53a67b21257bddf"],
  ["feffe9928665731c6d6a8f9467308308", "cafebabefacedbaddecaf888",
    "d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39",
    "feedfacedeadbeeffeedfacedeadbeefabaddad2",
    "42831ec2217774244b7221b784d0d49ce3aa212f2c02a4e035c17e2329aca12e21d514b25466931c7d8f6a5aac84aa051ba30b396a0aac973d58e0915bc94fbc3221a5db94fae95ae7121a47"],
  ["feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308", "cafebabefacedbaddecaf888",
    "d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39",
    "feedfacedeadbeeffeedfacedeadbeefabaddad2",
    "522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f66276fc6ece0f4e1768cddf8853bb2d551b"],
];
for (const [k, iv, plain, aad, want] of vectors) {
  const key = await crypto.subtle.importKey("raw", un(k), { name: "AES-GCM" }, true, ["encrypt", "decrypt"]);
  const p = aad === "" ? { name: "AES-GCM", iv: un(iv) } : { name: "aes-gcm", iv: un(iv), additionalData: un(aad), tagLength: 128 };
  const sealed = await crypto.subtle.encrypt(p, key, un(plain));
  console.log(hex(sealed) === want, hex(await crypto.subtle.decrypt(p, key, sealed)) === plain, (await crypto.subtle.exportKey("jwk", key)).alg);
  const bad = new Uint8Array(sealed.slice(0));
  bad[3] = bad[3]! ^ 0x80;
  await fails("tampered", () => crypto.subtle.decrypt(p, key, bad));
  await fails("short", () => crypto.subtle.decrypt(p, key, bad.subarray(0, 15)));
  await fails("aad", () => crypto.subtle.decrypt({ name: "AES-GCM", iv: un(iv), additionalData: un("00") }, key, sealed));
  await fails("tagLength", () => crypto.subtle.encrypt({ name: "AES-GCM", iv: un(iv), tagLength: 7 }, key, un(plain)));
}
const wrong = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
await fails("wrong key", () => crypto.subtle.decrypt({ name: "AES-GCM", iv: un(vectors[0]![1]) }, wrong, un(vectors[0]![4])));

// HKDF: RFC 5869 cases 1 and 3; PBKDF2: RFC 6070 cases 1 and 2, RFC 7914 §11
const ikm = await crypto.subtle.importKey("raw", un("0b".repeat(22)), "HKDF", false, ["deriveBits", "deriveKey"]);
console.log(show(ikm), hex(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: un("000102030405060708090a0b0c"), info: un("f0f1f2f3f4f5f6f7f8f9") }, ikm, 336)));
console.log(hex(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: un(""), info: un("") }, ikm, 336)));
const password = await crypto.subtle.importKey("raw", enc.encode("password"), "PBKDF2", false, ["deriveBits", "deriveKey"]);
for (const [hash, iterations] of [["SHA-1", 1], ["SHA-1", 2], ["SHA-256", 1000], ["SHA-384", 10], ["SHA-512", 10]] as [string, number][])
  console.log(hash, hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash, salt: enc.encode("salt"), iterations }, password, 160)));
const derived = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode("salt"), iterations: 3 }, password,
  { name: "AES-GCM", length: 256 }, true, ["encrypt"]);
console.log(show(derived), hex(await crypto.subtle.exportKey("raw", derived)));
const derivedMac = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-512", salt: un(""), info: un("01") }, ikm, { name: "HMAC", hash: "SHA-256" }, true, ["sign"]);
console.log(show(derivedMac), hex(await crypto.subtle.exportKey("raw", derivedMac)));

// wrap and unwrap
const wrapper = await crypto.subtle.importKey("raw", un("11".repeat(16)), { name: "AES-GCM" }, false, ["wrapKey", "unwrapKey"]);
const wp = { name: "AES-GCM", iv: un("22".repeat(12)) };
const wrapped = await crypto.subtle.wrapKey("raw", mac, wrapper, wp);
console.log(hex(wrapped));
const unwrapped = await crypto.subtle.unwrapKey("raw", wrapped, wrapper, wp, { name: "HMAC", hash: "SHA-256" }, true, ["sign"]);
console.log(show(unwrapped), hex(await crypto.subtle.exportKey("raw", unwrapped)));
const viaJwk = await crypto.subtle.unwrapKey("jwk", await crypto.subtle.wrapKey("jwk", mac, wrapper, wp), wrapper, wp, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
console.log(show(viaJwk));
await fails("unwrap jwk of raw", () => crypto.subtle.unwrapKey("jwk", wrapped, wrapper, wp, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]));

// errors
const raw16 = new Uint8Array(16);
const sealing = await crypto.subtle.importKey("raw", raw16, { name: "AES-GCM" }, false, ["encrypt"]);
await fails("export", () => crypto.subtle.exportKey("raw", sealing));
await fails("export hkdf", () => crypto.subtle.exportKey("raw", ikm));
await fails("export spki of secret", () => crypto.subtle.exportKey("spki", mac));
await fails("wrap hidden", () => crypto.subtle.wrapKey("raw", sealing, wrapper, wp));
await fails("usage", () => crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(12) }, sealing, raw16));
await fails("other algorithm", () => crypto.subtle.sign("HMAC", sealing, raw16));
await fails("not for sign", () => crypto.subtle.sign("AES-GCM", sealing, raw16));
await fails("unknown", () => crypto.subtle.sign("FOO", sealing, raw16));
await fails("unknown import", () => crypto.subtle.importKey("raw", raw16, "FOO", false, ["sign"]));
await fails("unknown hash", () => crypto.subtle.importKey("raw", raw16, { name: "HMAC", hash: "MD5" }, false, ["sign"]));
await fails("aes length", () => crypto.subtle.importKey("raw", new Uint8Array(15), { name: "AES-GCM" }, false, ["encrypt"]));
await fails("generate length", () => crypto.subtle.generateKey({ name: "AES-GCM", length: 100 }, false, ["encrypt"]));
await fails("bad usage", () => crypto.subtle.importKey("raw", raw16, { name: "AES-GCM" }, false, ["sign"]));
await fails("no usage", () => crypto.subtle.importKey("raw", raw16, { name: "AES-GCM" }, false, []));
await fails("no usage generate", () => crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, []));
await fails("empty hmac", () => crypto.subtle.importKey("raw", new Uint8Array(0), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]));
await fails("hmac length", () => crypto.subtle.importKey("raw", raw16, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign"]));
await fails("hmac length 0", () => crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256", length: 0 }, false, ["sign"]));
await fails("hkdf extractable", () => crypto.subtle.importKey("raw", raw16, "HKDF", true, ["deriveBits"]));
await fails("hkdf jwk", () => crypto.subtle.importKey("jwk", { kty: "oct", k: "AAAA" }, "HKDF", false, ["deriveBits"]));
await fails("hkdf usage", () => crypto.subtle.importKey("raw", raw16, "HKDF", false, ["sign"]));
await fails("derive odd", () => crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: raw16, info: raw16 }, ikm, 9));
await fails("derive null", () => crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: raw16, info: raw16 }, ikm, null));
await fails("derive long", () => crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: raw16, info: raw16 }, ikm, 8 * (255 * 32 + 1)));
await fails("no iterations", () => crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: raw16, iterations: 0 }, password, 128));
await fails("derive with hmac", () => crypto.subtle.deriveBits("HMAC", mac, 128));
const oct = { kty: "oct", k: "AAECAwQFBgcICQoLDA0ODw" };
const gcm = (jwk: JsonWebKey, ext = false): Promise<CryptoKey> => crypto.subtle.importKey("jwk", jwk, { name: "AES-GCM" }, ext, ["encrypt"]);
console.log(show(await gcm(oct)));
await fails("jwk kty", () => gcm({ kty: "RSA", k: oct.k }));
await fails("jwk alg", () => gcm({ kty: "oct", k: oct.k, alg: "A256GCM" }));
await fails("jwk use", () => gcm({ kty: "oct", k: oct.k, use: "sig" }));
await fails("jwk ops", () => gcm({ kty: "oct", k: oct.k, key_ops: ["decrypt"] }));
await fails("jwk ext", () => gcm({ kty: "oct", k: oct.k, ext: false }, true));
await fails("jwk k", () => gcm({ kty: "oct" }));
await fails("jwk bytes", () => crypto.subtle.importKey("raw", oct, { name: "AES-GCM" }, false, ["encrypt"]));

// The algorithm object, however it is made: only the name it has when it is read decides.
const text = enc.encode("x");
const reference = hex(await crypto.subtle.sign("HMAC", mac, text));
const bytes = un("0b".repeat(20));
const name: string = "HMAC";
const params = { name: "HMAC", hash: "SHA-256" };
const over = { name: "HMAC" } as object;
const variants: [string, () => Promise<CryptoKey>][] = [
  ["variable", () => crypto.subtle.importKey("raw", bytes, { name, hash: "SHA-256" }, false, ["sign"])],
  ["case", () => crypto.subtle.importKey("raw", bytes, { name: "hMaC", hash: "sha-256" }, false, ["sign"])],
  ["hash object", () => crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: { name: "SHA-256" } }, false, ["sign"])],
  ["stored", () => crypto.subtle.importKey("raw", bytes, params, false, ["sign"])],
  ["getter", () => crypto.subtle.importKey("raw", bytes, { get name(): string { return "HMAC"; }, hash: "SHA-256" }, false, ["sign"])],
  ["spread", () => crypto.subtle.importKey("raw", bytes, { name: "HKDF", ...over, hash: "SHA-256" } as { name: "HKDF"; hash: string }, false, ["sign"])],
];
for (const [label, make] of variants) console.log(label, hex(await crypto.subtle.sign("HMAC", await make(), text)) === reference);
params.name = "AES-GCM";
await fails("stored, then renamed", () => crypto.subtle.importKey("raw", bytes, params, false, ["sign"]));
const renamed = { name: "HMAC" as "HMAC", hash: "SHA-256" };
(renamed as { name: string }).name = "HKDF";
await fails("literal type, then renamed", () => crypto.subtle.importKey("raw", bytes, renamed, false, ["sign"]));
