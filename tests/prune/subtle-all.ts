// The name comes from a variable: every algorithm is linked, and the one named runs.
const data = new Uint8Array(3);
for (const name of ["HMAC", "hmac"]) {
  const key = await crypto.subtle.importKey("raw", new Uint8Array(32), { name, hash: "SHA-256" }, false, ["sign", "verify"]);
  const tag = await crypto.subtle.sign(name, key, data);
  console.log(new Uint8Array(tag).toHex(), await crypto.subtle.verify(name, key, tag, data));
}
