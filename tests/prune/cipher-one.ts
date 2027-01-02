import { SecretKey, aes128Gcm, toHex } from "lith:crypto";
const data = new TextEncoder().encode("abc");
using key = SecretKey.from(new Uint8Array(16));
const sealed = aes128Gcm.seal(key, new Uint8Array(12), data, data);
console.log(toHex(aes128Gcm.open(key, new Uint8Array(12), sealed, data)));
