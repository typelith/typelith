const data = new Uint8Array(3);
const key = await crypto.subtle.importKey("raw", new Uint8Array(32), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
const tag = await crypto.subtle.sign("HMAC", key, data);
console.log(new Uint8Array(tag).toHex(), await crypto.subtle.verify("HMAC", key, tag, data));
