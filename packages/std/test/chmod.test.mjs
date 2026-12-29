// chmodSync as in Node: on Windows only the read-only attribute changes, and a failure is an error, not the end of the program.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { caseBinary } from "../../compiler/test/support/case-binary.mjs";

const root = mkdtempSync(join(tmpdir(), "chmod-"));
after(() => rmSync(root, { recursive: true, force: true }));

describe("lith:fs", () => {
  const cases = caseBinary({ chmod: `
import { chmodSync } from "lith:fs";
export function run() {
  chmodSync("kept", 0o444);
  chmodSync("back", 0o444);
  chmodSync("back", 0o644);
  try { chmodSync("missing", 0o644); } catch (e) { console.log((e as Error).message); }
}
` });
  it("sets and clears the write permission and throws ENOENT", () => {
    for (const name of ["kept", "back"]) writeFileSync(join(root, name), "x");
    assert.equal(cases.run("chmod", { cwd: root }), "ENOENT: no such file or directory, chmod 'missing'\n");
    assert.equal(statSync(join(root, "kept")).mode & 0o200, 0);
    assert.equal(statSync(join(root, "back")).mode & 0o200, 0o200);
  });
});
