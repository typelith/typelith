// The algorithms lith leaves out: refused by name before the parameters, the format, the key's data and the usages
// are looked at, each of which is wrong here too. One line per algorithm; e2e-subtle-interop.test.mjs has the answers.
async function answer(work: () => Promise<unknown>): Promise<string> {
  try { await work(); return "ACCEPTED"; } catch (e) { return (e as Error).name + ": " + (e as Error).message; }
}
const none = new Uint8Array(0), usages: KeyUsage[] = ["sign", "encrypt"];
const cipher = await crypto.subtle.generateKey({ name: "AES-GCM", length: 128 }, false, ["encrypt", "wrapKey"]);
const secret = await crypto.subtle.importKey("raw", none, "HKDF", false, ["deriveBits", "deriveKey"]);
for (const name of ["RSA-OAEP", "AES-CBC", "AES-CTR", "ECDH", "X25519"]) {
  const wrong = { name, hash: "nope", namedCurve: "nope", length: 1 }, derives = name === "ECDH" || name === "X25519";
  const answers = [
    await answer(() => crypto.subtle.importKey("spki", none, wrong, true, usages)),
    await answer(() => crypto.subtle.importKey("jwk", {}, name, true, usages)),
    await answer(() => crypto.subtle.generateKey(wrong, true, usages)),
    await answer(() => derives ? crypto.subtle.deriveBits(wrong, secret, 9) : crypto.subtle.encrypt(wrong, cipher, none)),
    await answer(() => derives ? crypto.subtle.deriveKey(wrong, secret, "AES-GCM", true, usages) : crypto.subtle.wrapKey("raw", secret, cipher, wrong)),
    await answer(() => crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: none, info: none }, secret, wrong, true, usages)),
  ];
  console.log(name + " | " + [...new Set(answers)].join(" | "));
}
const size = { modulusLength: 1, publicExponent: none };
for (const name of ["RSASSA-PKCS1-v1_5", "RSA-PSS"]) {
  const wrong = { name, hash: "nope", ...size };
  console.log(name + " | " + await answer(() => crypto.subtle.generateKey(wrong, true, usages)));
}
