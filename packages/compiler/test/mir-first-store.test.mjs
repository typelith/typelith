// The first store into a slot of a new object (FIELD_FIRST): m4-insert-drc leaves the release of the old value out, and the
// certificate (formal/LithFormal/EngineMirCert/FirstStore.lean) accepts it only where nothing used the object since its allocation in
// the same block. What it does at run time is in tests/trace/own/field-first-store.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { FK_CTOR, FK_NORMAL, MirBody, MirModule } from "../src/mir/ir/body.ts";
import { MirBuilder } from "../src/mir/ir/build.ts";
import { fieldTier } from "../src/mir/legalization/m4-insert-drc.ts";
import { replayFirst } from "../src/mir/verification/mir-cert-verify.gen.ts";
import { certBody, certifyFunc } from "../src/mir/verification/verify.ts";
import {
  BIRTH_REGISTER_ZCT, FIELD_FIRST, MTY_UNDEFINED, OP_CLASS_NEW, OP_FIELD_GET, OP_FIELD_SET, OP_GLOBAL_SET, OP_RC_INC,
  REP_BOOL, REP_REF, REP_VALUE, SLOT_VAL, VK_PARAM, opInfo,
} from "../src/mir/ir/ops.ts";

const CLASS = "test:m.ts#C", types = { getType: () => undefined };
const view = {
  types, canonical: x => x, target: { pointerWidth: 64 }, decl: () => undefined,
  classInfo: key => key === CLASS ? { defKey: CLASS, fields: ["x", "y"].map((name, k) => ({ ownerDef: CLASS, name, mixed: true, slot: k + 1 })) } : undefined,
};
const operandIsValue = (op, p) => { const info = opInfo(op); return (p === 0 ? info.a : p === 1 ? info.b : info.xfix[p - 2]) === SLOT_VAL; };

/** `build` writes a function (`this`, a value, a condition) and returns the store in question; `first`: whether it is the first one. */
function check(first, build, kind = FK_NORMAL) {
  const mod = new MirModule("test:m.ts", types), body = new MirBody(), b = new MirBuilder(body, MTY_UNDEFINED);
  b.newEntryBlock();
  const [self, value, cond] = [REP_REF, REP_VALUE, REP_BOOL].map((rep, i) => { const v = body.newValue(VK_PARAM, MTY_UNDEFINED, i); body.setValueRep(v, rep); return v; });
  const fn = { defIdx: mod.internDef("test:m.ts#f"), kind, params: [self, value, cond], hasSelf: true, env: -1, localSlots: [], declType: 0, retType: MTY_UNDEFINED, body };
  const emit = (op, rep, a, d, subop = 0) => { const v = b.emit(op, MTY_UNDEFINED, a, d, subop); if (v >= 0) body.setValueRep(v, rep); return v; };
  const cls = mod.internDef(CLASS), names = ["x", "y"].map(n => mod.internString(n));
  const store = build({
    b, self, cond,
    make: () => emit(OP_CLASS_NEW, REP_REF, cls, BIRTH_REGISTER_ZCT),
    get: o => emit(OP_FIELD_GET, REP_VALUE, o, body.allocExtra([cls, names[0]])),
    leak: o => { emit(OP_GLOBAL_SET, 0, cls, o); },
    set: (o, f = 0) => {
      emit(OP_RC_INC, 0, value, 0);
      emit(OP_FIELD_SET, 0, o, body.allocExtra([cls, names[f], value]), FIELD_FIRST);
      return body.instsOf(b.cur).at(-1);
    },
  });
  if (b.cur >= 0 && !b.isDead) b.ret(-1);
  assert.equal(fieldTier(view, mod, fn, store) === FIELD_FIRST, first, "the plan");
  assert.equal(certifyFunc(mod, fn, types, { stackView: view }).length === 0, first, "the certificate");
  assert.equal(replayFirst(certBody(fn), op => opInfo(op).xfix.length, op => opInfo(op).xlist, operandIsValue), first, "the proof, whatever the plan says");
}

test("a store into a new object is the first one until the field is written or the object is handed on", () => {
  check(true, t => { const o = t.make(); t.get(o); t.set(o, 1); return t.set(o); });
  check(true, t => { const o = t.make(), i = t.set(o); t.leak(o); return i; });
  check(false, t => { const o = t.make(); t.set(o); return t.set(o); });
  check(false, t => { const o = t.make(); t.leak(o); return t.set(o); });
});

test("an object from elsewhere may have been written: a parameter, and `this` of a constructor", () => {
  check(false, t => t.set(t.self));
  check(false, t => t.set(t.self), FK_CTOR);
});

test("each turn of a loop makes its own object, and one made before the loop is written in the second turn", () => {
  for (const inside of [true, false]) check(inside, ({ b, cond, make, set }) => {
    const before = inside ? -1 : make(), head = b.newBlock(), end = b.newBlock();
    b.jump(head);
    b.cur = head;
    const i = set(inside ? make() : before);
    b.br(cond, head, end);
    b.sealBlock(head);
    b.sealBlock(end);
    b.cur = end;
    return i;
  });
});
