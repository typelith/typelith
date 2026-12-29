// Run each negative control as its own process too (--poison H1|H2|H3-admission).
import assert from "node:assert/strict";
import { checkHotPatch, hotGeneration } from "../../packages/compiler/src/driver/hot-reload/hot-admit.gen.ts";
import { fieldGuard } from "../../packages/compiler/src/emit/hot-reload/m5-hot-layout.ts";
import { missingFieldSeed } from "../../packages/compiler/src/mir/pipeline/hot-layout.gen.ts";
import { planPatchSteps } from "../../packages/compiler/src/emit/hot-reload/hot-commit-plan.gen.ts";
import {
  HOT_ABORTED_TYPES, HOT_ABORTED_IMAGE, HOT_ABORTED_INIT, HOT_APPLIED,
  SLOT_KIND_VALUE, SLOT_KIND_FLOAT64, SEG_EH_FRAME,
} from "../../packages/compiler/src/emit/ir/m5-abi.gen.ts";
import { SEG_EH_FRAME as llvmEH } from "../../packages/llvm/src/orc-remote.ts";
import { DECL_STRIDE, DECL_FLAG_ASYNC } from "../../packages/compiler/src/hir/tree/segment.ts";
import { TypeTable } from "../../packages/compiler/src/hir/types/types.ts";
import { MirBody, MirModule } from "../../packages/compiler/src/mir/ir/body.ts";
import { MirBuilder } from "../../packages/compiler/src/mir/ir/build.ts";
import { certBody } from "../../packages/compiler/src/mir/verification/verify.ts";
import {
  BIRTH_REGISTER_ZCT, F_PROVEN, MTY_UNDEFINED, OP_CALL_CLOSURE, OP_CLOSURE_MAKE,
  REP_F64, REP_REF, REP_VALUE,
} from "../../packages/compiler/src/mir/ir/ops.ts";

assert.equal(SEG_EH_FRAME, llvmEH);
const ctx = new TypeTable();
const cat = ctx.internClass("test:animals.ts#Cat");
const dog = ctx.internClass("test:animals.ts#Dog");
const number = ctx.internNumber();
const union = ctx.internUnion([number, ctx.internString()]);
const fn = ctx.internFunc([{ params: [], returnType: cat }]);
const dogFn = ctx.internFunc([{ params: [], returnType: dog }]);
const mod = new MirModule("test:animals.ts", ctx);
const callee = mod.internDef("test:animals.ts#pet");
const mir = new MirBody();
const builder = new MirBuilder(mir, MTY_UNDEFINED);
builder.newEntryBlock();
const closure = builder.emit(OP_CLOSURE_MAKE, fn, callee, mir.allocExtra([BIRTH_REGISTER_ZCT, 0]));
mir.setValueRep(closure, REP_REF);
const call = builder.emit(OP_CALL_CLOSURE, cat, closure, mir.allocExtra([0]), 0, F_PROVEN);
mir.setValueRep(call, REP_VALUE); // Closure trampoline boxes the DirectSig REP_REF return.
builder.ret(-1);
const body = certBody({ body: mir, params: [], env: -1 });
const words = (...xs) => Int32Array.from(xs);
const prior = { signature: fn, decls: new Int32Array(DECL_STRIDE), row: 0, hasEnv: true,
  params: words(REP_REF), result: REP_REF, captures: words(1) };
const slot = { key: 1, generation: 4, prior, next: prior, callers: words(2), edges: [] };
const caller = { key: 2, body, top: () => false, callable: t => t === fn, repFits: () => false,
  narrow: () => false, tier: () => 0, complete: () => false,
  returns: [{ callee, expected: cat, actualType: cat, expectedType: cat, edges: [] }] };
const snapshot = { ctx, changed: [{ ...caller, key: 1 }], retained: [caller], slots: [slot], fields: [] };
assert.equal(checkHotPatch(snapshot), true, "certified control");
assert.equal(hotGeneration(ctx, slot), 4);
const asyncDecls = prior.decls.slice();
asyncDecls[4] = DECL_FLAG_ASYNC;
for (const delta of [{ captures: words(1, 2) }, { captures: words(2) }, { hasEnv: false },
  { signature: dogFn }, { params: words(REP_F64) }, { result: REP_F64 }, { decls: asyncDecls }]) {
  const fork = { ...slot, next: { ...prior, ...delta } };
  assert.equal(hotGeneration(ctx, fork), 5);
  const change = { ...snapshot, slots: [fork] };
  assert.equal(checkHotPatch(change), false, "missing creator");
  assert.equal(checkHotPatch({ ...change, changed: [...snapshot.changed, caller], retained: [] }), true);
}

function reject(id, check, message) {
  if (process.argv[2] === "--poison" && process.argv[3] === id) check();
  assert.throws(check, { code: "ERR_ASSERTION", message: new RegExp(message) });
  console.log(JSON.stringify({ kind: "certificate", id, control: true, rejected: true, rule: message, exception: null }));
}
const poisoned = { ...caller, returns: [{ ...caller.returns[0], actualType: dog }] };
reject("H1", () => assert.equal(checkHotPatch({ ...snapshot, retained: [poisoned] }), true,
  "retained caller requires Cat, got Dog"), "retained caller requires Cat, got Dog");
assert.equal(checkHotPatch({ ...snapshot, changed: [poisoned] }), false, "changed MIR must pass too");

// Independent execution of the actual emitted plan. Jump past the named label on failure.
function execute(steps, fail) {
  let button = () => "old", other = () => 42, saved, pending = false, refresh = 0;
  const seen = [];
  for (let pc = 0; pc < steps.length; pc++) {
    const { tag, index } = steps[pc];
    const branch = label => {
      pc = steps.findIndex(s => s.tag === label);
      assert.ok(pc >= 0, label);
    };
    const done = status => [status, button(), other(), seen, pending, refresh];
    switch (tag) {
      case "regTypes": if (fail === tag) branch("abortTypes"); break;
      case "regImage": if (fail === tag) branch("abortImage"); break;
      case "saveSlots": saved = [button, other]; break;
      case "publish": button = () => "new"; other = () => 43; break;
      case "callModuleInit":
        seen.push([index, button()]);
        try { if (index === fail) throw Error("module_init"); }
        catch (e) { assert.equal(e.message, "module_init"); pending = true; branch("abortInit"); }
        break;
      case "restoreSavedSlots": [button, other] = saved; break;
      case "releaseException": assert.ok(pending); pending = false; break;
      case "refresh": refresh++; break;
      case "applied": return done(HOT_APPLIED);
      case "abortedInit": return done(HOT_ABORTED_INIT);
      case "abortedTypes": return done(HOT_ABORTED_TYPES);
      case "abortedImage": return done(HOT_ABORTED_IMAGE);
      default: assert.fail(tag);
    }
  }
  assert.fail("no status");
}
for (const types of [false, true]) for (const image of [false, true]) {
  const empty = planPatchSteps(types, image, []);
  assert.deepEqual(execute(empty, null), [HOT_APPLIED, "new", 43, [], false, 1]);
  assert.equal(empty.some(s => s.tag === "regTypes"), types);
  assert.equal(empty.some(s => s.tag === "regImage"), image);
  assert.equal(empty.some(s => s.tag === "abortInit"), false);
}
const steps = planPatchSteps(true, true, [9, 2, 5]);
const visits = [[9, "new"], [2, "new"], [5, "new"]];
assert.deepEqual(execute(steps, null), [HOT_APPLIED, "new", 43, visits, false, 1]);
assert.deepEqual(execute(steps, "regTypes"), [HOT_ABORTED_TYPES, "old", 42, [], false, 0]);
assert.deepEqual(execute(steps, "regImage"), [HOT_ABORTED_IMAGE, "old", 42, [], false, 0]);
const rolledBack = [HOT_ABORTED_INIT, "old", 42, visits.slice(0, 2), false, 0];
for (const [pos, [index]] of visits.entries()) {
  assert.deepEqual(execute(steps, index), [HOT_ABORTED_INIT, "old", 42, visits.slice(0, pos + 1), false, 0]);
}
assert.deepEqual(execute(steps, 2), rolledBack);
reject("H2", () => assert.deepEqual(execute(steps.filter(s => s.tag !== "restoreSavedSlots"), 2),
  rolledBack, "old callback lost"), "old callback lost");

const old = words(1, SLOT_KIND_FLOAT64, REP_F64);
const field = { prior: old, next: old.slice(), source: number, target: number, edges: [] };
assert.ok(checkHotPatch({ ...snapshot, fields: [field] }));
// Matching rows still need a legal physical codec, width and offset.
for (const row of [words(1, SLOT_KIND_FLOAT64, REP_VALUE), words(-1, SLOT_KIND_VALUE, REP_VALUE),
  words(1, SLOT_KIND_FLOAT64), words(1, SLOT_KIND_VALUE, REP_VALUE, 0)]) {
  assert.equal(checkHotPatch({ ...snapshot, fields: [{ ...field, prior: row, next: row.slice() }] }), false);
}
const wider = { ...field, next: words(1, SLOT_KIND_VALUE, REP_VALUE), target: union };
reject("H3-admission", () => assert.equal(checkHotPatch({ ...snapshot, fields: [wider] }), true,
  "old Float64 field cannot be read as Value"), "old Float64 field cannot be read as Value");
assert.equal(checkHotPatch({ ...snapshot, fields: [{ ...wider, target: number }] }), false);

for (const dev of [false, true]) for (const hot of [false, true]) {
  for (const stack of [false, true]) {
    const lookup = new Error("descriptor lookup");
    const probe = () => fieldGuard({ unit: { dev, hot } }, stack, { classInfo() { throw lookup; } });
    if (dev && hot && !stack) assert.throws(probe, e => e === lookup);
    else assert.equal(probe(), undefined);
  }
}
assert.equal(missingFieldSeed(true, true), "undefinedValue");
assert.equal(missingFieldSeed(false, false), "staleError");
assert.equal(missingFieldSeed(false, true), "seedExt");
// The slow path itself is covered by the lith-runtime test of `lith_hot_field` (object/ext/tests.rs, feature hot).
// The instanceof hit / miss / release controls left with the hotInstanceOf export : the specification's are
// `#guard`s in EngineHotReload/HotLayoutLens.lean, the production path's a lith-runtime test
// (isolate::units::tests::a_successor_row_inherits_its_predecessors_interval, feature hot).
