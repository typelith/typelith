// Run from the repository root with the repo loader. A throw, an unrelated diagnostic or a
// rejected control is a broken harness, never evidence of rejection.
import assert from "node:assert/strict";
import { DECL_FUNC } from "../../packages/compiler/src/hir/tree/segment.ts";
import { TypeTable } from "../../packages/compiler/src/hir/types/types.ts";
import { FK_NORMAL, MirBody, MirModule } from "../../packages/compiler/src/mir/ir/body.ts";
import { MirBuilder } from "../../packages/compiler/src/mir/ir/build.ts";
import {
  BIRTH_REGISTER_ZCT, BIRTH_SKIP_ZCT, F_PROVEN, MTY_UNDEFINED, OP_CALL_CLOSURE, OP_CLOSURE_MAKE, OP_CONST_STR, OP_CONVERT_CHECK,
  OP_OBJ_NEW, OP_RC_INC, OP_REP_BOX, OP_REP_UNBOX, PROOF_ALLOC, PROOF_PATH, REP_F64, REP_I64, REP_REF, REP_VALUE, VK_PARAM,
} from "../../packages/compiler/src/mir/ir/ops.ts";
import { certifyFunc, retSubOracle, STAGE_INSTANCE, verifyFunc } from "../../packages/compiler/src/mir/verification/verify.ts";

const types = new TypeTable();
const string = types.internString();
const number = types.internNumber();
const callee = "test:m.ts#returnsString";
const decl = { entryExport: false, moduleKey: "test:m.ts", defKey: callee, kind: DECL_FUNC, flags: 0,
  type: types.internFunc([{ params: [], returnType: string }]) };
const retSub = retSubOracle({ types, decl: key => key === callee ? decl : undefined });

function verdict(id, valid, producer = REP_REF) {
  const mod = new MirModule("test:m.ts", types);
  const body = new MirBody();
  const b = new MirBuilder(body, MTY_UNDEFINED);
  b.newEntryBlock();
  const p = body.newValue(VK_PARAM, types.internUnknown(), 0);
  body.setValueRep(p, REP_VALUE);
  function emit(code, type, rep, a, bb, subop = 0, flags = 0) {
    const r = b.emit(code, type, a, bb, subop, flags);
    body.setValueRep(r, rep);
    return r;
  }
  if (id === "B2") {
    body.setValueRep(p, valid ? REP_F64 : REP_I64);
    const obj = emit(OP_OBJ_NEW, types.internUnknown(), REP_REF, BIRTH_SKIP_ZCT, body.allocExtra([0, 0]));
    emit(OP_REP_BOX, types.internUnknown(), REP_VALUE, p, -1);
    b.emit(OP_RC_INC, MTY_UNDEFINED, obj, -1);
  } else if (id === "B1") {
    // A Birth 1 closure is counted only by the rc.inc after the window. A checked conversion (EFF_THROWS)
    // inside the window could leave the block with the object uncounted and outside the ZCT.
    const clo = emit(OP_CLOSURE_MAKE, decl.type, REP_REF, mod.internDef(callee), body.allocExtra([BIRTH_SKIP_ZCT, 0]));
    if (!valid) emit(OP_CONVERT_CHECK, string, REP_VALUE, p, string);
    b.emit(OP_RC_INC, MTY_UNDEFINED, clo, -1);
  } else if (id === 5) {
    const clo = emit(OP_CLOSURE_MAKE, decl.type, REP_REF, mod.internDef(callee), body.allocExtra([BIRTH_REGISTER_ZCT, 0]));
    emit(OP_CALL_CLOSURE, valid ? string : number, REP_VALUE, clo, body.allocExtra([0]), 0, F_PROVEN);
  } else {
    // Keep type IDs equal so only the representation distinguishes the cases.
    const v = id === 3
      ? emit(OP_REP_BOX, string, REP_VALUE, emit(OP_CONST_STR, string, producer, mod.internString("x"), 0), 0)
      : emit(OP_CONVERT_CHECK, string, REP_VALUE, p, string);
    emit(OP_REP_UNBOX, string, valid ? REP_REF : REP_F64, v, -1, id === 3 ? PROOF_ALLOC : PROOF_PATH, F_PROVEN);
  }
  b.ret(-1);
  const fn = { defIdx: mod.internDef("test:m.ts#f"), kind: FK_NORMAL, params: [p], hasSelf: false,
    env: -1, localSlots: [], declType: 0, retType: MTY_UNDEFINED, body };
  assert.deepEqual(verifyFunc(mod, fn, STAGE_INSTANCE), producer === REP_REF ? [] :
    [`test:m.ts#f: b0 const.str#0: expected rep ${REP_REF}`]);
  return certifyFunc(mod, fn, types, { retSub });
}

function check(id, poison, expected, rule) {
  const row = { kind: "certificate", id: String(id), control: false, rejected: null, rule, exception: null };
  try {
    assert.deepEqual(verdict(id === "A2" ? 3 : id, true), [], `canary ${id} control`);
    row.control = true;
    const errors = poison();
    if (errors.length === 0) row.rejected = false;
    assert.deepEqual(errors, expected, `canary ${id} rejection`);
    row.rejected = true;
  } catch (error) {
    row.exception = error.name;
    console.error(error);
    process.exitCode = 1;
  }
  console.log(JSON.stringify(row));
}

for (const id of [3, 4, 5]) {
  const rule = id === 5
    ? "call.closure#1: call.closure result typed without a return guard"
    : `rep.unbox#${id === 3 ? 2 : 1}: rep.unbox without a tag check or local proof evidence (R1 / R1′)`;
  check(id, () => verdict(id, false), [`test:m.ts#f: b0 ${rule}`], rule);
}

// A2 differs from poison 3 only in the producer. Both layers reject.
check("A2", () => verdict(3, false, REP_F64), [
  "test:m.ts#f: b0 const.str#0: invalid producer representation, definition or flags in MIRi",
  "test:m.ts#f: b0 rep.unbox#2: rep.unbox without a tag check or local proof evidence (R1 / R1′)",
], "const.str:F64 → box → proven unbox:F64");

check("B1", () => verdict("B1", false), ["test:m.ts#f: b0 closure.make#0: Birth 1 without a paired rc.inc right after the allocation"],
  "closure.make Birth 1 → convert.check → rc.inc");

check("B2", () => verdict("B2", false), ["test:m.ts#f: b0 obj.new#0: Birth 1 without a paired rc.inc right after the allocation"],
  "obj.new Birth 1 → rep.box(i64) → rc.inc");

await import("./hot-canaries.mjs");
