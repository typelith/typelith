// util/unified-diff.ts: only the file that a diff was made for is changed, and the patch of Tokio in the toolchain is one it reads.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { applyDiff } from "../src/util/unified-diff.ts";

const diff = "text before\n--- a/x\n+++ b/x\n@@ -1,3 +1,2 @@\n one\n-two\n three\n@@ -5 +4,2 @@ context\n-five\n+5\n+6\n--- /dev/null\n+++ b/y\n@@ -0,0 +1 @@\n+new\n";

test("hunks go where they say", () => {
  assert.deepEqual([...applyDiff(diff, () => "one\ntwo\nthree\nfour\nfive\n")], [["x", "one\nthree\nfour\n5\n6\n"], ["y", "new\n"]]);
});

test("another file, or a diff that is cut off, is refused", () => {
  assert.throws(() => applyDiff(diff, () => "zero\none\ntwo\nthree\nfour\nfive\n"), /x:1 is not the line/);
  assert.throws(() => applyDiff(diff, () => "one\ntwo\nthree\n"), /x:5 is not the line/);
  assert.throws(() => applyDiff(diff.slice(0, diff.indexOf("+6")), () => "one\ntwo\nthree\nfour\nfive\n"), /ends early/);
  assert.throws(() => applyDiff("--- a/x\n+++ /dev/null\n@@ -1 +0,0 @@\n-one\n", () => "one\n"), /deletes/);
});

test("the patch of Tokio says one version of the interface in all three places", () => {
  const patch = readFileSync(new URL("../../../share/lith/tokio-1.55.1.patch", import.meta.url), "utf8");
  const versions = [/cargo:hosted=(\d+)/, /pub const VERSION: u32 = (\d+);/].map(pattern => patch.match(pattern)[1]);
  const ours = readFileSync(new URL("../../../crates/lith-abi/src/types.rs", import.meta.url), "utf8").match(/TOKIO_HOST_VERSION: u32 = (\d+);/)[1];
  assert.deepEqual(versions, [ours, ours]);
});
