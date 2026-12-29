import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";

// Mutable tools and artifacts have no trusted installation generation.
// A digest belongs to these bytes only, even across equal-size, equal-mtime edits.
export function fileSha256(path) {
  return createHash("sha256").update(readFileSync(realpathSync(path))).digest("hex");
}
