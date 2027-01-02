// The public API generates ephemeral keys. Compare both directions.
import { x25519 } from "lith:crypto";
using a = x25519();
using b = x25519();
// agree consumes its ephemeral key. Export both public keys first.
const ap = a.publicKey();
const bp = b.publicKey();
using left = a.agree(bp);
using right = b.agree(ap);
console.log(left.length, right.length, left.equals(right));
