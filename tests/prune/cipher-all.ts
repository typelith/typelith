import { SecretKey, aes128Gcm, aes256Gcm, chacha20Poly1305, toHex, type Cipher } from "lith:crypto";
const data = new TextEncoder().encode("abc");
function roundTrip(alg: Cipher, keyLength: number): void {
  using key = SecretKey.from(new Uint8Array(keyLength));
  const sealed = alg.seal(key, new Uint8Array(12), data, data);
  console.log(toHex(alg.open(key, new Uint8Array(12), sealed, data)));
}
roundTrip(aes128Gcm, 16);
roundTrip(aes256Gcm, 32);
roundTrip(chacha20Poly1305, 32);
