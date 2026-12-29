// Run by both Node and Lith (packages/compiler/test/e2e-subtle-interop.test.mjs). As it is, it makes keys, signatures and
// ciphertexts and prints them as JSON; the test writes that JSON, made by the other, into GIVEN: then it prints one line per artifact.
const data = new TextEncoder().encode("interop"), plain = data.toHex(), hex = (b: ArrayBuffer): string => new Uint8Array(b).toHex(), un = (s: string): Uint8Array => Uint8Array.fromHex(s);
interface Artifact { label: string; pub: string; priv: string; jwk: JsonWebKey; out: string }
const iv = un("000102030405060708090a0b");
// lith does not generate RSA keys: the test writes one here.
const RSA_PUBLIC: string = "", RSA_PRIVATE: string = "";

interface Signer { label: string; make: { name: string; namedCurve?: string; hash?: string };
  use: { name: string; hash?: string; saltLength?: number } }
const signers: Signer[] = [
  { label: "ES256", make: { name: "ECDSA", namedCurve: "P-256" }, use: { name: "ECDSA", hash: "SHA-256" } },
  { label: "ES384", make: { name: "ECDSA", namedCurve: "P-384" }, use: { name: "ECDSA", hash: "SHA-384" } },
  { label: "Ed25519", make: { name: "Ed25519" }, use: { name: "Ed25519" } },
  { label: "RS256", make: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, use: { name: "RSASSA-PKCS1-v1_5" } },
  { label: "RS384", make: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-384" }, use: { name: "RSASSA-PKCS1-v1_5" } },
  { label: "RS512", make: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-512" }, use: { name: "RSASSA-PKCS1-v1_5" } },
  { label: "PS256", make: { name: "RSA-PSS", hash: "SHA-256" }, use: { name: "RSA-PSS", saltLength: 32 } },
  { label: "PS384", make: { name: "RSA-PSS", hash: "SHA-384" }, use: { name: "RSA-PSS", saltLength: 48 } },
  { label: "PS512", make: { name: "RSA-PSS", hash: "SHA-512" }, use: { name: "RSA-PSS", saltLength: 64 } },
];
const gcm = { name: "AES-GCM", iv };

async function formats(label: string, keys: CryptoKeyPair, out: ArrayBuffer): Promise<Artifact> {
  return { label, pub: hex(await crypto.subtle.exportKey("spki", keys.publicKey)), priv: hex(await crypto.subtle.exportKey("pkcs8", keys.privateKey)),
    jwk: await crypto.subtle.exportKey("jwk", keys.privateKey), out: hex(out) };
}
async function rsaPair(s: Signer): Promise<CryptoKeyPair> {
  return { publicKey: await crypto.subtle.importKey("spki", un(RSA_PUBLIC), s.make, true, ["verify"]),
    privateKey: await crypto.subtle.importKey("pkcs8", un(RSA_PRIVATE), s.make, true, ["sign"]) };
}
async function make(): Promise<Artifact[]> {
  const out: Artifact[] = [];
  for (const s of signers) {
    const keys = s.make.name.startsWith("RSA") ? await rsaPair(s) : await crypto.subtle.generateKey(s.make, true, ["sign", "verify"]) as CryptoKeyPair;
    out.push(await formats(s.label, keys, await crypto.subtle.sign(s.use, keys.privateKey, data)));
  }
  for (const length of [128, 256]) {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length }, true, ["encrypt", "decrypt"]);
    out.push({ label: "AES-GCM " + length, pub: "", priv: hex(await crypto.subtle.exportKey("raw", key)), jwk: await crypto.subtle.exportKey("jwk", key),
      out: hex(await crypto.subtle.encrypt(gcm, key, data)) });
  }
  return out;
}

async function check(list: Artifact[]): Promise<void> {
  let next = 0;
  const take = (): Artifact => list[next++]!;
  for (const s of signers) {
    const a = take(), pub = await crypto.subtle.importKey("spki", un(a.pub), s.make, true, ["verify"]);
    const priv = await crypto.subtle.importKey("pkcs8", un(a.priv), s.make, true, ["sign"]), jwk = await crypto.subtle.importKey("jwk", a.jwk, s.make, true, ["sign"]);
    console.log(a.label, await crypto.subtle.verify(s.use, pub, un(a.out), data), await crypto.subtle.verify(s.use, pub, un(a.out), iv),
      await crypto.subtle.verify(s.use, pub, await crypto.subtle.sign(s.use, priv, data), data), hex(await crypto.subtle.exportKey("pkcs8", jwk)) === a.priv,
      hex(await crypto.subtle.exportKey("spki", pub)) === a.pub);
  }
  for (const _ of [128, 256]) {
    const a = take(), key = await crypto.subtle.importKey("raw", un(a.priv), "AES-GCM", true, ["decrypt"]), jwk = await crypto.subtle.importKey("jwk", a.jwk, "AES-GCM", true, ["decrypt"]);
    console.log(a.label, hex(await crypto.subtle.decrypt(gcm, key, un(a.out))) === plain, hex(await crypto.subtle.decrypt(gcm, jwk, un(a.out))) === plain);
  }
}
const GIVEN: string = "";
if (GIVEN === "") console.log(JSON.stringify(await make()));
else await check(JSON.parse(GIVEN) as Artifact[]);
