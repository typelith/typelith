import { ed25519, p256, x25519 } from "lith:crypto";
const data = new TextEncoder().encode("abc");
for (const alg of [ed25519, p256]) {
  using key = alg.generate();
  console.log(alg.verify(alg.publicKey(key), data, alg.sign(key, data)));
}
using a = x25519();
using b = x25519();
const pub = a.publicKey();
using left = a.agree(b.publicKey());
using right = b.agree(pub);
console.log(left.equals(right));
