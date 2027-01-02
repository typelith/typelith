import { RUNTIME_FILES, vendoredRuntime } from "../../packages/compiler/src/bindgen/emit-ts.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import hashes from "./sha256.json" with { type: "json" };

/** Node runs the generated modules with their types stripped: the runtime imports name the .ts files. */
export const asTs = (text) => text.replace(/(from "\.\/(?:runtime\/)?[a-z-]+)\.js"/g, '$1.ts"');
/** The runtime/ directory standalone output carries, written into `dir`. */
export function writeRuntime(dir) {
  mkdirSync(join(dir, "runtime"), { recursive: true });
  for (const f of RUNTIME_FILES) {
    const source = readFileSync(join(import.meta.dirname, "../../packages/compiler/src/bindgen", f), "utf8");
    writeFileSync(join(dir, "runtime", f), asTs(vendoredRuntime(source)));
  }
}

export function verify(path, text) {
  const actual = createHash("sha256").update(text).digest("hex");
  if (actual !== hashes[path]) {
    const file = join(mkdtempSync(join(tmpdir(), "bindgen-drift-")), basename(path));
    writeFileSync(file, text);
    assert.equal(actual, hashes[path], path + " drifted, inspect " + file);
  }
  return text;
}
