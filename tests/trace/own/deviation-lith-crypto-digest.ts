// @deviation: #1 — Checks casts to literal option types.
import { createHash, digest } from "lith:crypto";
import type { Algorithm } from "lith:crypto";

try {
  createHash("md5" as unknown as Algorithm);
  console.log("no error");
} catch (e) {
  console.log("unknown algorithm:", (e as Error).message);
}
try {
  digest("SHA-3" as unknown as Algorithm, "x");
  console.log("no error");
} catch (e) {
  console.log("unknown algorithm:", (e as Error).message);
}
