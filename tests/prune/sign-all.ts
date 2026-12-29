import { ed25519, p256, x25519, timingSafeEqual } from "lith:crypto";
const data = new TextEncoder().encode("abc");
for (const alg of [ed25519, p256]) {
  const key = alg.generate();
  console.log(alg.verify(alg.publicKey(key), data, alg.sign(key, data)));
}
const a = x25519();
const b = x25519();
const pub = a.publicKey();
console.log(timingSafeEqual(a.agree(b.publicKey()), b.agree(pub)));
