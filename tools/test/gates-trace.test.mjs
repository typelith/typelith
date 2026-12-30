// tools/gates/trace.mjs: what counts as read, and what as missing in the graph.
import assert from "node:assert/strict";
import { test } from "node:test";
import { inputsOf, units } from "../gates/scope.mjs";
import { holesOf, readsOf } from "../gates/trace.mjs";

const inputs = inputsOf();

test("a file that is opened, listed or looked for is read, one that is only asked about is not", () => {
  const lines = ["O+tools/gates/../gates.mjs", "S-packages/none.ts", "O-out/none", "O-nowhere/none", "S+package.json", "O+out/x", "D+LICENSES/"];
  const reads = readsOf(lines, inputs);
  assert.deepEqual([...reads.keys()], ["tools/gates.mjs", "packages/none.ts", "LICENSES/Apache-2.0.txt", "LICENSES/LLVM.txt", "LICENSES/MIT.txt"]);
  assert.equal(reads.get("packages/none.ts"), "looked for");
  // who walks the repository only opens what it uses
  assert.deepEqual([...readsOf([...lines, "D+packages", "O+tsconfig.json"], inputs).keys()], ["tools/gates.mjs", "packages/none.ts", "tsconfig.json"]);
});

test("a hole is a file outside of what the unit reads", () => {
  const unit = units(inputs).find(({ file }) => file === "packages/compiler/test/gate-surface.test.mjs");
  const holes = (...files) => holesOf(unit, new Map(files.map(file => [file, "opened"])), inputs).map(([file]) => file);
  assert.deepEqual(holes("tools/lib/typescript.mjs", "packages/db/src/index.ts", "docs/README.md", "tools/gates/shard.mjs"), ["packages/db/src/index.ts"]);
});
