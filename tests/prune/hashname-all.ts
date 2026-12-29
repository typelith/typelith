import { hash, createHash, toHex } from "lith:crypto";
for (const name of ["sha1", "sha256", "sha384", "sha512"] as const) console.log(toHex(hash(name, "abc")), createHash(name).update("abc").digest("hex"));
