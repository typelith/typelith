// A generated file is restamped only by Lean modules it is generated from. The audit digest sees everything.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { auditDigest, auditInputs, outputs, stamp, stampInputs } from "../stamp.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const edited = changed => path => read(path) + (path === changed ? "\n-- edited\n" : "");
const restamped = changed => outputs.filter(o => stamp(o, "", edited(changed)) !== stamp(o, "")).map(o => o.split("/").at(-1));

test("the ABI tables depend only on the ABI specification and the generator", () => {
  for (const file of ["crates/lith-abi/src/abi.gen.rs", "packages/compiler/src/emit/ir/m5-abi.gen.ts"]) {
    assert.deepEqual(stampInputs("../" + file), ["LithFormal/AbiSpec.lean", "LithFormal/Boundary.lean",
      "LithFormal/EmitAbi.lean", "LithFormal/Gen.lean", "lakefile.toml", "lean-toolchain", "stamp.mjs"]);
  }
});
for (const [module, expected] of [
  ["LithFormal/EngineValueOpt/NumericRefinement.lean", []],
  ["LithFormal/EngineTypes/Inhabitation.lean", ["hot-commit-plan.gen.ts", "hot-layout.gen.ts", "hot-admit.gen.ts", "subtype.gen.ts"]],
  ["LithFormal/EngineHotReload/HotCommitPlan.lean", ["hot-commit-plan.gen.ts"]],
  ["LithFormal/EngineGc/Transitions.lean", ["gc_kernel.gen.rs"]],
  ["LithFormal/EngineGc/Counts.lean", []],
  ["Audit.lean", []],
]) test("an edit of " + module + " restamps " + (expected.join(", ") || "nothing"), () => {
  assert.deepEqual(restamped(module).sort(), [...expected].sort());
});
test("the generator restamps every output", () => {
  for (const file of ["LithFormal/Gen.lean", "stamp.mjs", "lean-toolchain", "lakefile.toml"]) assert.equal(restamped(file).length, outputs.length);
});
test("the audit digest covers every Lean source, the reviewed lists and the consumer bindings", () => {
  for (const file of ["Audit.lean", "audit.required", "consumers.mjs", "gc-consumers.mjs"]) assert.ok(auditInputs.includes(file));
  assert.equal(auditDigest(), read("audit.digest"));
  for (const file of auditInputs) assert.notEqual(auditDigest(edited(file)), auditDigest(), file);
});
test("an output without a generating module is an error", () => {
  assert.throws(() => stampInputs("../packages/compiler/src/mir/none.gen.ts"), /No Lean module generates/);
});
