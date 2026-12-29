// crypto.subtle: signatures and the key formats, against Node. Signatures of ECDSA and RSA-PSS are random: they are only verified.
const enc = new TextEncoder();
const hex = (b: ArrayBuffer): string => new Uint8Array(b).toHex();
const un = (s: string): Uint8Array => Uint8Array.fromHex(s);
async function fails(label: string, work: () => Promise<unknown>): Promise<void> {
  try { console.log(label, "no error", typeof await work()); } catch (e) { console.log(label, (e as Error).name); }
}
const show = (k: CryptoKey): string => k.type + " " + k.extractable + " " + k.algorithm.name + " " + k.usages.join(",");
const members = (k: JsonWebKey): string => Object.keys(k).sort().join();
const data = enc.encode("the message"), other = enc.encode("another");

async function pair(label: string, keys: CryptoKeyPair, algorithm: { name: string; hash?: string }, jwkCheck: (k: JsonWebKey) => string): Promise<void> {
  const p = algorithm as { name: string; hash: string };
  console.log(label, show(keys.publicKey), "|", show(keys.privateKey));
  const sig = await crypto.subtle.sign(p, keys.privateKey, data);
  const bad = new Uint8Array(sig.slice(0));
  bad[5] = bad[5]! ^ 1;
  console.log(sig.byteLength, await crypto.subtle.verify(p, keys.publicKey, sig, data), await crypto.subtle.verify(p, keys.publicKey, sig, other),
    await crypto.subtle.verify(p, keys.publicKey, bad, data), await crypto.subtle.verify(p, keys.publicKey, bad.subarray(1), data));
  const pub = await crypto.subtle.exportKey("jwk", keys.publicKey), priv = await crypto.subtle.exportKey("jwk", keys.privateKey);
  console.log(jwkCheck(pub), members(pub), "|", jwkCheck(priv), members(priv));
  console.log((await crypto.subtle.exportKey("raw", keys.publicKey)).byteLength, (await crypto.subtle.exportKey("spki", keys.publicKey)).byteLength,
    (await crypto.subtle.exportKey("pkcs8", keys.privateKey)).byteLength);
  await fails("sign with public", () => crypto.subtle.sign(p, keys.publicKey, data));
  await fails("verify with private", () => crypto.subtle.verify(p, keys.privateKey, sig, data));
  await fails("public as pkcs8", () => crypto.subtle.exportKey("pkcs8", keys.publicKey));
  await fails("private as spki", () => crypto.subtle.exportKey("spki", keys.privateKey));
  await fails("private as raw", () => crypto.subtle.exportKey("raw", keys.privateKey));
}

const crv = (k: JsonWebKey): string => k.kty + " " + k.crv;
await pair("p256", await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]), { name: "ECDSA", hash: "SHA-256" }, crv);
await pair("p384", await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, ["sign", "verify"]), { name: "ECDSA", hash: "SHA-384" }, crv);
await pair("ed25519", await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]), { name: "Ed25519" }, crv);

// RFC 8032 §7.1 test 2: deterministic, through every format
const seed = "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb", point = "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c";
const ed = await crypto.subtle.importKey("pkcs8", un("302e020100300506032b657004220420" + seed), "Ed25519", true, ["sign"]);
console.log(hex(await crypto.subtle.sign("Ed25519", ed, un("72"))), hex(await crypto.subtle.exportKey("pkcs8", ed)));
const edJwk = await crypto.subtle.exportKey("jwk", ed);
console.log(edJwk.x, edJwk.d);
const edPublic = await crypto.subtle.importKey("raw", un(point), "Ed25519", true, ["verify"]);
console.log(hex(await crypto.subtle.exportKey("spki", edPublic)), await crypto.subtle.verify("Ed25519", edPublic, await crypto.subtle.sign("Ed25519", ed, data), data));
console.log(show(await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: edJwk.x!, d: edJwk.d! }, "Ed25519", false, ["sign"])));
await fails("ed mismatched jwk", () => crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: "AAAA" + edJwk.x!.slice(4), d: edJwk.d! }, "Ed25519", false, ["sign"]));

// RFC 6979 A.2.5: the P-256 key and its signature of "sample"
const px = "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6", py = "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299";
const p256 = await crypto.subtle.importKey("raw", un("04" + px + py), { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
const sample = un("efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8");
console.log(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, p256, sample, enc.encode("sample")), hex(await crypto.subtle.exportKey("spki", p256)));
const spki = await crypto.subtle.importKey("spki", await crypto.subtle.exportKey("spki", p256), { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
console.log(hex(await crypto.subtle.exportKey("raw", spki)) === "04" + px + py);
const scalar = un("c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721").toBase64({ alphabet: "base64url", omitPadding: true });
const b64 = (h: string): string => un(h).toBase64({ alphabet: "base64url", omitPadding: true });
const priv = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: b64(px), y: b64(py), d: scalar }, { name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
console.log(hex(await crypto.subtle.exportKey("pkcs8", priv)));
console.log(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, p256, await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, priv, data), data));

await fails("curve", () => crypto.subtle.importKey("raw", un("04" + px + py), { name: "ECDSA", namedCurve: "P-384" }, true, ["verify"]));
await fails("curve name", () => crypto.subtle.importKey("raw", un("04" + px + py), { name: "ECDSA", namedCurve: "P-1" }, true, ["verify"]));
await fails("spki curve", async () => crypto.subtle.importKey("spki", await crypto.subtle.exportKey("spki", p256), { name: "ECDSA", namedCurve: "P-384" }, true, ["verify"]));
await fails("spki as ed", async () => crypto.subtle.importKey("spki", await crypto.subtle.exportKey("spki", p256), "Ed25519", true, ["verify"]));
await fails("garbage spki", () => crypto.subtle.importKey("spki", un("3003020100"), { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]));
await fails("garbage pkcs8", () => crypto.subtle.importKey("pkcs8", un("ff"), "Ed25519", true, ["sign"]));
await fails("public usage", () => crypto.subtle.importKey("raw", un(point), "Ed25519", true, ["sign"]));
await fails("private no usage", () => crypto.subtle.importKey("pkcs8", un("302e020100300506032b657004220420" + seed), "Ed25519", true, []));
await fails("pair no sign", () => crypto.subtle.generateKey("Ed25519", true, ["verify"]));
await fails("jwk crv", () => crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-384", x: b64(px), y: b64(py) }, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]));
