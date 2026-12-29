import { sha256, toHex } from "lith:crypto";
console.log(toHex(sha256.hash(new TextEncoder().encode("abc"))));
