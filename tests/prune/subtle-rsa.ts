// importKey alone: the key is not one, so this only links the code
try {
  await crypto.subtle.importKey("spki", new Uint8Array(3), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
} catch (e) {
  console.log((e as Error).name);
}
