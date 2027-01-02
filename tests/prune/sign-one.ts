import { ed25519 } from "lith:crypto";
const data = new TextEncoder().encode("abc");
using key = ed25519.generate();
console.log(ed25519.verify(ed25519.publicKey(key), data, ed25519.sign(key, data)));
