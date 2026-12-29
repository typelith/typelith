import { aes128Gcm, aes256Gcm, chacha20Poly1305, toHex, type Cipher } from "lith:crypto";
const data = new TextEncoder().encode("abc");
function roundTrip(alg: Cipher, keyLength: number): void {
  const sealed = alg.seal(new Uint8Array(keyLength), new Uint8Array(12), data, data);
  console.log(toHex(alg.open(new Uint8Array(keyLength), new Uint8Array(12), sealed, data)));
}
roundTrip(aes128Gcm, 16);
roundTrip(aes256Gcm, 32);
roundTrip(chacha20Poly1305, 32);
