import assert from "node:assert/strict";
import { test } from "node:test";
import { ledgerCase, mutations } from "../../../formal/canaries/ledger.mjs";
import { birthEffectsOk, birthQuietAt } from "../src/mir/verification/mir-cert-verify.gen.ts";
import { EFF_CALL, EFF_THROWS, EFF_OBSERVE, OPS, REP_REF, opInfo } from "../src/mir/ir/ops.ts";

for (const [mode, diagnostic] of Object.entries(mutations)) {
  test(`execution ledger rejects ${mode}`, () => {
    assert.deepEqual(ledgerCase(mode, false), []);
    assert.match(ledgerCase(mode, true).join("\n"), diagnostic);
  });
}

test("every quiet opcode rejects a call, throw or observation effect", () => {
  let quiet = 0;
  assert.equal(birthEffectsOk(op => opInfo(op).effect), true);
  for (const row of OPS) {
    // One row of the opcode (sub-op 2 admits field.get's proven writable tier).
    if (!row || !birthQuietAt({ insts: Int32Array.of(row.op | 2 << 8, -1, 0, -1), values: Int32Array.of(REP_REF << 8) }, 0)) continue;
    for (const bit of [EFF_CALL, EFF_THROWS, EFF_OBSERVE]) {
      assert.equal(birthEffectsOk(op => opInfo(op).effect | (op === row.op ? bit : 0)), false, row.name);
    }
    quiet++;
  }
  // Rep.box, class.new, arr.new and field.get are metadata-checked like the other quiet opcodes.
  assert.equal(quiet, 11);
});
