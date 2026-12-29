// Everything a program can print about a key it was given: errors of every way to refuse it, and the key itself. The test looks for
// the key's bytes in the output (e2e-subtle-interop.test.mjs), also in that of the uncaught error at the end.
const SECRET = "Typelith-secret-0123456789abcdef"; // 32 bytes
const secret = new TextEncoder().encode(SECRET), k = secret.toBase64({ alphabet: "base64url", omitPadding: true });
const long = new Uint8Array(33);
long.set(secret);
const all: KeyUsage[] = ["encrypt", "decrypt", "wrapKey", "unwrapKey"];
function show(label: string, value: unknown): void {
  console.log(label, value);
  if (value instanceof Error) console.log(label, value.name, value.message, String(value));
  else console.log(label, String(value), JSON.stringify(value), Object.keys(value as object).join());
}
async function refused(label: string, work: () => Promise<unknown>): Promise<void> {
  try { await work(); console.log(label, "ACCEPTED"); } catch (e) { show(label, e); }
}
const oct = { kty: "oct", k };
await refused("gcm length", () => crypto.subtle.importKey("raw", long, "AES-GCM", true, all));
await refused("hmac length", () => crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256", length: 8 }, true, ["sign"]));
await refused("hkdf extractable", () => crypto.subtle.importKey("raw", secret, "HKDF", true, ["deriveBits"]));
await refused("jwk alg", () => crypto.subtle.importKey("jwk", { ...oct, alg: "A128GCM" }, "AES-GCM", true, all));
await refused("jwk kty", () => crypto.subtle.importKey("jwk", { ...oct, kty: k }, "AES-GCM", true, all));
await refused("jwk base64", () => crypto.subtle.importKey("jwk", { kty: "oct", k: k + "!" }, "AES-GCM", true, all));
await refused("jwk ext", () => crypto.subtle.importKey("jwk", { ...oct, ext: false }, "AES-GCM", true, all));
await refused("Ed25519 jwk", () => crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", d: k, x: k }, "Ed25519", true, ["sign"]));
await refused("Ed25519 pkcs8", () => crypto.subtle.importKey("pkcs8", long, "Ed25519", true, ["sign"]));
const p256 = { name: "ECDSA", namedCurve: "P-256" };
await refused("ECDSA jwk", () => crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", d: k, x: k, y: k }, p256, true, ["sign"]));
await refused("ECDSA pkcs8", () => crypto.subtle.importKey("pkcs8", secret, p256, true, ["sign"]));
await refused("unsupported", () => crypto.subtle.importKey("raw", secret, "AES-CBC", true, all));
for (const name of ["RSASSA-PKCS1-v1_5", "RSA-PSS"]) {
  const jwk = { kty: "RSA", n: k, e: "AQAB", d: k, p: k, q: k, dp: k, dq: k, qi: k };
  await refused(name + " jwk", () => crypto.subtle.importKey("jwk", jwk, { name, hash: "SHA-256" }, true, ["sign"]));
  await refused(name + " pkcs8", () => crypto.subtle.importKey("pkcs8", secret, { name, hash: "SHA-256" }, true, ["sign"]));
}

const key = await crypto.subtle.importKey("raw", secret, "AES-GCM", false, all);
const mac = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
const seed = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
show("gcm key", key);
show("hmac key", mac);
show("hkdf key", seed);
const iv = new Uint8Array(12), gcm = { name: "AES-GCM", iv };
await refused("export", () => crypto.subtle.exportKey("raw", key));
await refused("export hkdf", () => crypto.subtle.exportKey("raw", seed));
await refused("wrap", () => crypto.subtle.wrapKey("jwk", mac, key, gcm));
await refused("usage", () => crypto.subtle.encrypt(gcm, mac, secret));
await refused("decrypt", () => crypto.subtle.decrypt(gcm, key, secret));
// What the wrapping key opens is no JSON, a JSON that is no key, and bytes of a wrong length.
for (const text of ["{\"k\":\"" + k + "\",", "\"" + k + "\"", JSON.stringify({ kty: k, k })]) {
  const sealed = await crypto.subtle.encrypt(gcm, key, new TextEncoder().encode(text));
  await refused("unwrap jwk", () => crypto.subtle.unwrapKey("jwk", sealed, key, gcm, "AES-GCM", true, all));
}
const sealed = await crypto.subtle.encrypt(gcm, key, long);
await refused("unwrap raw", () => crypto.subtle.unwrapKey("raw", sealed, key, gcm, "AES-GCM", true, all));
console.log("end");
await crypto.subtle.importKey("jwk", { ...oct, alg: "A128GCM" }, "AES-GCM", true, all);
