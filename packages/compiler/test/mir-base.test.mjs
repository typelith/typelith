// Unit tests of the MIR basic containers: opcode table, Braun builder, text printing and counterexamples of the three verifier levels.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { MirBody } from "../src/mir/ir/body.ts";
import {
  BIRTH_REGISTER_ZCT, BIRTH_SKIP_ZCT, MTY_BOOLEAN, MTY_NUMBER, MTY_UNDEFINED,
  OPS, OP_CLASS_NEW, OP_LOCAL_GET, OP_NUM_BINOP, OP_NUM_CMP, OP_PROP_GET, OP_REP_UNBOX, REP_F64, REP_REF, REP_VALUE,
  SLOT_EXTRA, T_JUMP,
} from "../src/mir/ir/ops.ts";
import { runtimeCall } from "../src/mir/legalization/m4-legalize-rep.ts";
import { printFunc } from "../src/mir/ir/print.ts";
import { BOP_ADD, BOP_LT, NO_TYPES, addCounterLoop, lazyFunc as newFunc, numConst as num } from "./support/mir.mjs";
import { STAGE_GENERIC, STAGE_INSTANCE, certifyFunc, verifyFunc } from "../src/mir/verification/verify.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ABI = resolve(HERE, "../../../crates/lith-abi/src");
it("specializes tableGet only for the runtime module", () => {
  const { body, params } = newFunc(2);
  body.setValueRep(params[1], REP_F64);
  const sig = { params: [REP_REF, REP_VALUE], ret: REP_VALUE };
  const user = runtimeCall(NO_TYPES, body, "user:tables.ts#tableGet", params, sig);
  assert.deepEqual(user, { name: "tableGet", sig });
  const intrinsic = runtimeCall(NO_TYPES, body, "lith:internal:runtime#tableGet", params, sig);
  assert.equal(intrinsic.symbol, "lithrt_table_get_number");
  assert.deepEqual(intrinsic.sig.params, [REP_REF, REP_F64]);
  assert.equal(sig.params[1], REP_VALUE);
});

it("a block like another one has its region, and a new block invalidates handler snapshots", () => {
  const body = new MirBody();
  const handler = body.newBlockIn(-1);
  const src = body.newBlockIn(handler);
  const dest = body.newBlockIn(-1);
  body.setTerm(src, T_JUMP, -1, body.encodeEdge({ target: dest, args: [3, 7] }), -1);
  const handlers = body.handlerBlocks();
  assert.equal(body.handlerBlocks(), handlers);
  const mid = body.newBlockLike(src);
  body.setTerm(mid, T_JUMP, -1, body.encodeEdge(body.edges(src)[0]), -1);
  body.setEdges(src, [{ target: mid, args: [] }]);
  assert.equal(body.unwindBlock(mid), handler);
  assert.deepEqual(body.edges(src), [{ target: mid, args: [] }]);
  assert.deepEqual(body.edges(mid), [{ target: dest, args: [3, 7] }]);
  body.setUnwindBlock(src, -1);
  assert.ok(body.handlerBlocks().has(handler));
  body.setUnwindBlock(mid, -1);
  assert.equal(body.handlerBlocks().size, 0);
  assert.ok(handlers.has(handler));
});

/** `let x = p0; while (x < 10) x = x + 1; return x;` */
function counterLoop() {
  const t = newFunc(1);
  addCounterLoop(t);
  return t;
}

describe("mir/ops: opcode table", () => {
  it("numbers are unique, names are unique, extra descriptions appear only on SLOT_EXTRA", () => {
    const names = new Set();
    for (const info of OPS) {
      if (info === undefined) continue;
      assert.ok(!names.has(info.name), `duplicate opcode name ${info.name}`);
      names.add(info.name);
      if (info.b !== SLOT_EXTRA) assert.ok(info.xfix.length === 0 && !info.xlist, `${info.name}: extra description but b is not SLOT_EXTRA`);
    }
  });

  it("Birth constants match lith-abi abi.gen.rs", () => {
    const src = readFileSync(resolve(ABI, "abi.gen.rs"), "utf8");
    const value = (name) => Number(new RegExp(`pub const ${name}: u32 = (\\d+);`).exec(src)?.[1]);
    // also locks the two-state encoding against the generated Rust ABI.
    assert.equal(BIRTH_REGISTER_ZCT, 0);
    assert.equal(BIRTH_SKIP_ZCT, 1);
    assert.equal(BIRTH_REGISTER_ZCT, value("BIRTH_REGISTER_ZCT"));
    assert.equal(BIRTH_SKIP_ZCT, value("BIRTH_SKIP_ZCT"));
  });
});

describe("mir/build + print: Braun block-argument SSA", () => {
  it("loop variables become block parameters of the loop header, back edges pass arguments, printing is deterministic", () => {
    const t = counterLoop();
    const text = printFunc(t.mod, t.fn());
    assert.equal(text, `fn @"test:m.ts#f"(v0: number) -> number {
b0:
  jump b1(v0)
b1(v1: number):
  v2: number = const.num 10
  v3: boolean = num.cmp < v1, v2
  br v3, b2, b3
b2:
  v4: number = const.num 1
  v5: number = num.binop + v1, v4
  jump b1(v5)
b3:
  return v1
}`);
    assert.equal(printFunc(t.mod, t.fn()), text);
    assert.deepEqual(verifyFunc(t.mod, t.fn(), STAGE_GENERIC), []);
  });

  it("when both predecessors give the same value, the trivial block parameter is eliminated to an alias", () => {
    const t = newFunc(1);
    const { b, params } = t;
    const X = 1;
    b.declareVar(X, MTY_NUMBER);
    b.writeVar(X, b.cur, params[0]);
    const c = b.emit(OP_NUM_CMP, MTY_BOOLEAN, params[0], num(b, 0), BOP_LT);
    const l = b.newBlock();
    const r = b.newBlock();
    const join = b.newBlock();
    b.br(c, l, r);
    b.sealBlock(l);
    b.sealBlock(r);
    b.cur = l;
    b.jump(join);
    b.cur = r;
    b.jump(join);
    b.sealBlock(join);
    b.cur = join;
    b.ret(b.readVar(X));
    t.body.flattenAliases();
    assert.deepEqual(t.body.blockParams(join), []);
    assert.equal(t.body.termVal(join), params[0]);
    assert.deepEqual(verifyFunc(t.mod, t.fn(), STAGE_GENERIC), []);
  });
});

describe("mir/verify: counterexamples must be caught", () => {
  it("missing terminator", () => {
    const t = newFunc(0);
    t.b.ret(-1);
    t.b.newBlock(); // in the layout but without terminator
    const problems = verifyFunc(t.mod, t.fn(), STAGE_GENERIC);
    assert.ok(problems.some((p) => p.includes("missing terminator")), problems.join("\n"));
  });

  it("jump argument count differs from block parameter count", () => {
    const t = counterLoop();
    const entry = t.body.entryBlock;
    t.body.setTerm(entry, T_JUMP, -1, t.body.encodeEdge({ target: t.body.edges(entry)[0].target, args: [] }), -1);
    const problems = verifyFunc(t.mod, t.fn(), STAGE_GENERIC);
    assert.ok(problems.some((p) => p.includes("passes 0 args for 1 params")), problems.join("\n"));
  });

  it("a definition does not dominate its use", () => {
    const t = counterLoop();
    // the exit block uses a value defined in the loop body directly
    const [, , loopBody, exit] = t.body.blockOrder();
    const inBody = t.body.result(t.body.instsOf(loopBody).at(-1));
    t.body.setTermVal(exit, inBody);
    const problems = verifyFunc(t.mod, t.fn(), STAGE_GENERIC);
    assert.ok(problems.some((p) => p.includes("does not dominate")), problems.join("\n"));
  });

  it("an instance-zone opcode in MIR₁, or an allocation Birth raised before the quiet window is proven", () => {
    const t = newFunc(0);
    const obj = t.b.emit(OP_CLASS_NEW, 1, t.mod.internDef("test:m.ts#C"), BIRTH_SKIP_ZCT);
    t.b.emit(OP_REP_UNBOX, 1, obj, -1);
    t.b.ret(-1);
    const problems = verifyFunc(t.mod, t.fn(), STAGE_GENERIC);
    assert.ok(problems.some((p) => p.includes("instance-only op")), problems.join("\n"));
    assert.ok(problems.some((p) => p.includes("birth 1 (only m4-peephole-drc may upgrade to 1)")), problems.join("\n"));
  });

  it("a generic opcode left in MIRᵢ; rep.unbox → REP_REF without check or proof (R1)", () => {
    const t = newFunc(1);
    const p = t.params[0];
    t.body.setValueRep(p, REP_VALUE);
    const g = t.b.emit(OP_PROP_GET, 1, p, t.mod.internString("x"));
    t.body.setValueRep(g, REP_VALUE);
    const u = t.b.emit(OP_REP_UNBOX, 1, p, -1);
    t.body.setValueRep(u, REP_REF);
    t.b.ret(-1);
    const problems = verifyFunc(t.mod, t.fn(), STAGE_INSTANCE);
    assert.ok(problems.some((p) => p.includes("generic op left in MIRi")), problems.join("\n"));
    // R1 is the certificate's (mir-cert-verify.gen.ts, mir-cert.test.mjs has every rule's counterexample)
    const cert = certifyFunc(t.mod, t.fn(), NO_TYPES);
    assert.ok(cert.some((p) => p.includes("rep.unbox without a tag check")), cert.join("\n"));
  });

  it("a value defined in a try block used directly in the handler block (the exception edge leaves from the source block entry)", () => {
    const t = newFunc(1);
    const { b, body, params } = t;
    const handler = b.newBlock();
    const exc = b.addExplicitParam(handler, MTY_UNDEFINED);
    const tryBlock = b.newBlock();
    body.setUnwindBlock(tryBlock, handler);
    b.sealHandler(handler, b.cur);
    b.jump(tryBlock);
    b.sealBlock(tryBlock);
    b.cur = tryBlock;
    const inTry = b.emit(OP_NUM_BINOP, MTY_NUMBER, params[0], num(b, 1), BOP_ADD);
    b.ret(inTry);
    b.cur = handler;
    b.ret(inTry); // wrong: inTry is defined in tryBlock and an exception may be thrown before it
    void exc;
    const problems = verifyFunc(t.mod, t.fn(), STAGE_GENERIC);
    assert.ok(problems.some((p) => p.includes("does not dominate use in b" + handler)), problems.join("\n"));
    // using a value defined before the try is legal
    body.setTermVal(handler, params[0]);
    assert.deepEqual(verifyFunc(t.mod, t.fn(), STAGE_GENERIC), []);
  });

  it("a handler block must have exactly one parameter; local slot number out of range", () => {
    const t = newFunc(0);
    const { b, body } = t;
    const handler = b.newBlock();
    const tryBlock = b.newBlock();
    body.setUnwindBlock(tryBlock, handler);
    b.sealHandler(handler, b.cur);
    b.jump(tryBlock);
    b.sealBlock(tryBlock);
    b.cur = tryBlock;
    b.emit(OP_LOCAL_GET, MTY_NUMBER, 3, 0);
    b.ret(-1);
    b.cur = handler;
    b.ret(-1);
    const problems = verifyFunc(t.mod, t.fn(), STAGE_GENERIC);
    assert.ok(problems.some((p) => p.includes("exactly one param")), problems.join("\n"));
    assert.ok(problems.some((p) => p.includes("local slot 3 out of range")), problems.join("\n"));
  });

  it("values of MIR₁ must not have a rep yet", () => {
    const t = counterLoop();
    t.body.setValueRep(t.params[0], REP_F64);
    const problems = verifyFunc(t.mod, t.fn(), STAGE_GENERIC);
    assert.ok(problems.some((p) => p.includes("before m4-legalize-rep")), problems.join("\n"));
  });
});

it("grows MIR extra storage and clones it without sharing the live buffer", () => {
  const body = new MirBody();
  const words = Array.from({ length: 137 }, (_, i) => i - 68);
  assert.equal(body.allocExtra(words), 0);
  assert.equal(body.allocExtra([99]), words.length);
  const clone = body.clone();
  assert.deepEqual(clone.extra.toTrimmed(), Int32Array.from([...words, 99]));
  clone.extra.set(0, 42);
  assert.equal(body.extra.get(0), -68);
  assert.throws(() => clone.extra.get(words.length + 1), RangeError);
  assert.throws(() => clone.extra.set(words.length + 1, 0), RangeError);
  assert.throws(() => body.op(body.instCount), /IntVec index 0 out of bounds 0/);
});

it("programTypeContext.expandIface expands non-generic interfaces from the frozen pool with zero allocation", async () => {
  const { programTypeContext } = await import("../src/mir/ir/program-view.ts");
  const { TY_OBJECT, TY_STRING } = await import("../src/hir/types/types.ts");
  let toGlobalCalls = 0;
  const fakePool = {
    getType: (id) => id === 7 ? { tag: TY_OBJECT, members: [{ name: "label", type: 2, flags: 0, sym: 0 }], callSignatures: [], constructSignatures: [], flags: 0 } : id === 2 ? { tag: TY_STRING } : undefined,
    toGlobalType: (mod, lid) => {
      toGlobalCalls++;
      return mod === "app:types.ts" && lid === 3 ? 7 : 0;
    },
  };
  const fakeProgram = {
    classes: {
      isSubclassOf: () => false,
      getTypeParamVariance: () => "invariant",
      projectSuperclassArgs: () => undefined,
      getIface: (def) => def === "app:types.ts#Named"
        ? { defKey: "app:types.ts#Named", moduleKey: "app:types.ts", typeParamCount: 0, typeParamVariances: [], bodyLocalTypeId: 3 }
        : def === "app:types.ts#Box"
        ? { defKey: "app:types.ts#Box", moduleKey: "app:types.ts", typeParamCount: 1, typeParamVariances: ["covariant"], bodyLocalTypeId: 4 }
        : undefined,
    },
  };
  const ctx = programTypeContext(fakeProgram, fakePool);
  assert.equal(ctx.expandIface("app:types.ts#Named", []), 7);
  assert.equal(ctx.expandIface("app:types.ts#Named", [2]), undefined);
  assert.equal(ctx.expandIface("app:types.ts#Box", []), undefined);
  assert.equal(toGlobalCalls, 1);
});

it("admitsNullish is false for array/func/never and plain number/boolean emit a single guard", async () => {
  const { TypeTable } = await import("../src/hir/types/types.ts");
  const { REP_BOOL, REP_F64, REP_VALUE } = await import("../src/mir/ir/ops.ts");
  const { admitsNullish } = await import("../src/mir/ir/type-class.ts");
  const { CodeGen } = await import("../src/emit/functions/m5-codegen.ts");
  const { UnitBuilder } = await import("../src/emit/ir/m5-unit.ts");
  const { emitTypeCheck } = await import("../src/emit/functions/m5-type-check.ts");
  const { loadAbiManifest } = await import("../src/emit/runtime/rt-signature.ts");
  const { checkoutAbi, checkoutRtBindings } = await import("./support/rt-table.mjs");

  const t = new TypeTable();
  const numTy = t.internNumber();
  const boolTy = t.internBoolean();
  const arrTy = t.internArray(numTy);
  const fnTy = t.internFunc([{ params: [], returnType: numTy }]);
  const neverTy = t.internNever();
  assert.equal(admitsNullish(t, arrTy), false);
  assert.equal(admitsNullish(t, fnTy), false);
  assert.equal(admitsNullish(t, neverTy), false);
  assert.equal(admitsNullish(t, t.internUnion([arrTy, fnTy])), false);
  assert.equal(admitsNullish(t, t.internUnion([arrTy, t.internNull()])), true);

  const unit = new UnitBuilder("guard_dedup", loadAbiManifest(checkoutAbi), checkoutRtBindings);
  const cgNum = new CodeGen(unit);
  emitTypeCheck(cgNum, t, "%v", REP_VALUE, numTy, REP_F64);
  assert.equal(cgNum.lines.filter((l) => l.includes("br i1")).length, 1);

  const cgBool = new CodeGen(unit);
  emitTypeCheck(cgBool, t, "%v", REP_VALUE, boolTy, REP_BOOL);
  assert.equal(cgBool.lines.filter((l) => l.includes("br i1")).length, 1);
});
