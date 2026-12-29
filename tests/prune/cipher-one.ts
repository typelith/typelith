import { aes128Gcm, toHex } from "lith:crypto";
const data = new TextEncoder().encode("abc");
const sealed = aes128Gcm.seal(new Uint8Array(16), new Uint8Array(12), data, data);
console.log(toHex(aes128Gcm.open(new Uint8Array(16), new Uint8Array(12), sealed, data)));
