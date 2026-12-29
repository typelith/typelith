// The public API generates ephemeral keys. Compare both directions.
import { x25519, toHex } from "lith:crypto";
const a = x25519();
const b = x25519();
// agree consumes its ephemeral key. Export both public keys first.
const ap = a.publicKey();
const bp = b.publicKey();
const left = a.agree(bp);
const right = b.agree(ap);
console.log(left.length, right.length, toHex(left) === toHex(right));
