import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkGcConsumers } from "../gc-consumers.mjs";

const mutate = (file, change) => checkGcConsumers(name => {
  const text = readFileSync(new URL("../../crates/lith-runtime/src/gc/" + name, import.meta.url), "utf8");
  return name === file ? change(text) : text;
});

test("all GC exports have reviewed production calls", () => assert.deepEqual(checkGcConsumers(), []));
for (const [file, name] of [["collect.rs", "valid_candidate"], ["graph.rs", "solve"],
  ["graph.rs", "requeue"], ["graph.rs", "step_cascade_child"], ["count.rs", "step_cascade_child"], ["count.rs", "step_zct_sweep"]]) {
  test(file + " must call " + name + " on each reviewed path", () => {
    const call = (name === "solve" ? "super::solver::" : "super::kernel::") + name + "(";
    const errors = mutate(file, text => text.replace(call, '/* ' + call + ' */ "' + call + '" replacement(')
      + "\n#[cfg(test)] fn decoy() { " + call + "); }");
    assert.equal(errors.length, 1);
    assert.ok(errors[0].endsWith("#" + name));
  });
}
for (const [file, name, from, to] of [
  ["collect.rs", "valid_candidate", "super::kernel::valid_candidate(", "let _ = super::kernel::valid_candidate("],
  ["count.rs", "step_zct_sweep", "let step = super::kernel::step_zct_sweep(", "let _step = super::kernel::step_zct_sweep("],
]) {
  test(file + " must use what " + name + " answers", () => {
    const errors = mutate(file, text => text.replace(from, to));
    assert.equal(errors.length, 1);
    assert.ok(errors[0].endsWith("#" + name));
  });
}
test("both lowered drains must consume weak_enabled", () => {
  const errors = mutate("solver.rs", s => s.replace("if weak_enabled(marked(", "if other(marked("));
  assert.deepEqual(errors, ["Missing production call: solver.rs#drain -> gc_kernel.gen.rs#weak_enabled"]);
});
test("both propagation phases must drain", () => {
  const errors = mutate("solver.rs", s => s.replace("drain(&graph", "other(&graph"));
  assert.deepEqual(errors, ["Missing production call: solver.rs#solve -> solver.rs#drain"]);
});
test("new exports require review", () => {
  assert.deepEqual(mutate("gc_kernel.gen.rs", s => s + "\npub fn orphan() {}"), ["Unreviewed GC export: orphan"]);
});
