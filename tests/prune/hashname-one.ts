import { hash, createHash, toHex } from "lith:crypto";
console.log(toHex(hash("sha256", "abc")), createHash("sha256").update("abc").digest("hex"));
