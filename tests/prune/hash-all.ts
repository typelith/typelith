import { sha1, sha256, sha384, sha512, toHex } from "lith:crypto";
const data = new TextEncoder().encode("abc");
for (const alg of [sha1, sha256, sha384, sha512]) console.log(toHex(alg.hash(data)));
