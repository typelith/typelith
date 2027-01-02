import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import hashes from "./sha256.json" with { type: "json" };

export function verify(path, text) {
  const actual = createHash("sha256").update(text).digest("hex");
  if (actual !== hashes[path]) {
    const file = join(mkdtempSync(join(tmpdir(), "bindgen-drift-")), basename(path));
    writeFileSync(file, text);
    assert.equal(actual, hashes[path], path + " drifted, inspect " + file);
  }
  return text;
}
