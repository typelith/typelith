// Run with a named mutation to require an actual nonzero rejection. Controls
// use the same body builder, layout oracle and production certification path.
import assert from "node:assert/strict";
import { MirModule, MirBody, FK_NORMAL } from "../../packages/compiler/src/mir/ir/body.ts";
import { MirBuilder } from "../../packages/compiler/src/mir/ir/build.ts";
import { CertScratch } from "../../packages/compiler/src/mir/verification/cert-scratch.ts";
import { certifyFunc } from "../../packages/compiler/src/mir/verification/verify.ts";
import {
  BIRTH_SKIP_ZCT, BIRTH_REGISTER_ZCT, FIELD_FIRST, FIELD_STACK, F_RT_COUNTS, MTY_UNDEFINED, OP_ALLOC_STACK, OP_CLASS_NEW, OP_FIELD_GET,
  OP_FIELD_SET, OP_GLOBAL_GET, OP_RC_DEC, OP_RC_INC, OP_TDZ_CHECK, REP_REF, REP_VALUE, VK_ALIAS, VK_PARAM,
} from "../../packages/compiler/src/mir/ir/ops.ts";

export const mutations = {
  throwing: /Birth 1 without a paired rc\.inc/,
  observing: /Birth 1 without a paired rc\.inc/,
  dropped: /operand projection/,
  alias: /operand projection/,
  backedge: /operand projection/,
  exception: /invalid exception edge/,
  loopLive: /lifetime/,
  unwindLive: /lifetime/,
  heapStore: /without F_RT_COUNTS/,
  firstRetain: /field\.set#\d+: bare Value store/,
  firstTwice: /field\.set#4: store through .* without F_RT_COUNTS/,
  uncounted: /release of a value read/,
  counted: /counted store into a stack/,
  layout: /field layout/,
  orphan: /orphan rc.dec/,
};

export function ledgerCase(mode, corrupt) {
  const types = { getType: () => undefined };
  const mod = new MirModule("test:m.ts", types);
  const body = new MirBody();
  const b = new MirBuilder(body, MTY_UNDEFINED);
  const entry = b.newEntryBlock();
  const p = body.newValue(VK_PARAM, MTY_UNDEFINED, 0);
  body.setValueRep(p, REP_VALUE);
  const fn = { defIdx: mod.internDef("test:m.ts#f"), kind: FK_NORMAL, params: [p], hasSelf: false,
    env: -1, localSlots: [], declType: 0, retType: MTY_UNDEFINED, body };
  const defKey = "test:m.ts#C", cls = mod.internDef(defKey), name = mod.internString("x");
  const stackView = { types, canonical: x => x, classInfo: key => key === defKey ?
    { defKey, fields: [{ ownerDef: defKey, name: "x", mixed: true, slot: 1 }] } : undefined };
  const emit = (op, rep, a, d, flags = 0, subop = 0) => {
    const v = b.emit(op, MTY_UNDEFINED, a, d, subop, flags);
    if (v >= 0) body.setValueRep(v, rep);
    return v;
  };
  const poison = key => corrupt && key === mode;
  const scratch = new CertScratch();
  if (mode === "throwing" || mode === "observing") {
    const v = emit(OP_CLASS_NEW, REP_REF, cls, BIRTH_SKIP_ZCT);
    if (poison("throwing")) emit(OP_TDZ_CHECK, 0, cls, name);
    else if (poison("observing")) emit(OP_RC_DEC, 0, p, 0);
    else emit(OP_GLOBAL_GET, REP_VALUE, cls, 0);
    emit(OP_RC_INC, 0, v, 0);
    b.ret(-1);
  } else if (mode === "heapStore") {
    // An object from elsewhere: the store into a new one is a first store
    const v = emit(OP_GLOBAL_GET, REP_REF, cls, 0);
    emit(OP_FIELD_SET, 0, v, body.allocExtra([cls, name, p]), corrupt ? 0 : F_RT_COUNTS);
    b.ret(-1);
  } else if (mode === "firstRetain" || mode === "firstTwice") {
    const v = emit(OP_CLASS_NEW, REP_REF, cls, BIRTH_REGISTER_ZCT);
    for (let n = poison("firstTwice") ? 2 : 1; n > 0; n--) {
      if (!poison("firstRetain")) emit(OP_RC_INC, 0, p, 0);
      emit(OP_FIELD_SET, 0, v, body.allocExtra([cls, name, p]), 0, FIELD_FIRST);
    }
    b.ret(-1);
  } else if (mode === "loopLive" || mode === "unwindLive") {
    const v = emit(OP_ALLOC_STACK, REP_REF, cls, 2);
    const use = b.newBlock();
    if (poison("unwindLive")) {
      const ex = b.addExplicitParam(use, MTY_UNDEFINED);
      body.setValueRep(ex, REP_VALUE);
      body.setUnwindBlock(entry, use);
      b.ret(-1);
      b.sealHandler(use, entry);
    } else b.jump(use);
    b.cur = use;
    emit(OP_FIELD_GET, REP_VALUE, v, body.allocExtra([cls, name]));
    if (poison("loopLive")) b.jump(use);
    else b.ret(-1);
    if (!poison("unwindLive")) b.sealBlock(use);
  } else if (mode === "exception") {
    const handler = b.newBlock();
    const ex = b.addExplicitParam(handler, MTY_UNDEFINED);
    body.setValueRep(ex, REP_VALUE);
    if (corrupt) body.setValueDef(ex, entry);
    body.setUnwindBlock(entry, handler);
    b.ret(-1);
    b.sealHandler(handler, entry);
    b.cur = handler;
    b.ret(-1);
  } else {
    const loop = b.newBlock();
    const param = b.addExplicitParam(loop, MTY_UNDEFINED);
    body.setValueRep(param, REP_VALUE);
    b.jump(loop, [p]);
    b.cur = loop;
    const v = emit(OP_ALLOC_STACK, REP_REF, cls, poison("layout") ? 3 : 2);
    const receiver = poison("alias") ? body.newValue(VK_ALIAS, MTY_UNDEFINED, v) : v;
    emit(OP_FIELD_SET, 0, v, body.allocExtra([cls, name, poison("dropped") ? v : p]),
      poison("counted") ? F_RT_COUNTS : 0, FIELD_STACK);
    const read = emit(OP_FIELD_GET, REP_VALUE, receiver, body.allocExtra([cls, name]));
    if (poison("uncounted")) emit(OP_RC_DEC, 0, read, 0);
    if (poison("orphan")) emit(OP_RC_DEC, 0, p, 0);
    b.jump(loop, [poison("backedge") ? v : p]);
    b.sealBlock(loop);
    if (poison("dropped") || poison("backedge")) {
      const project = scratch.project.bind(scratch);
      scratch.project = f => {
        const rows = project(f);
        const index = rows.useValues.findIndex((x, j) => x === v &&
          (poison("dropped") ? rows.useSlots[j] === 1 : rows.useInsts[j] === -1));
        assert.ok(index >= 0, "missing escaping operand mutation anchor");
        for (const key of ["useValues", "useSlots", "useInsts"]) rows[key] = rows[key].filter((_, j) => j !== index);
        return rows;
      };
    }
  }
  return certifyFunc(mod, fn, types, { stackView }, scratch);
}

if (import.meta.main) {
  const mode = process.argv[2];
  assert.ok(Object.hasOwn(mutations, mode));
  assert.deepEqual(ledgerCase(mode, false), []);
  const problems = ledgerCase(mode, true);
  if (problems.length === 0) console.error("SURVIVED", mode);
  else {
    assert.match(problems.join("\n"), mutations[mode]);
    console.error("REJECTED", mode, ...problems);
    process.exitCode = 1;
  }
}
