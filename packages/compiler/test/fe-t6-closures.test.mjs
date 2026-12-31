import { tirFixture } from "./fixtures/hir.mjs";
import { ownerOf } from "./support/decl-owner.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  NO_BIND,
  NO_NODE,
  asExprId,
  asLocalTypeId,
  asNodeId,
  makeDefKey,
  makeModuleKey,
} from "../src/hir/ids.ts";
import {
  AOP_ASSIGN,
  BOP_ADD,
  BOP_LT,
  BOP_MUL,
  BOP_SUB,
  FLAG_TDZ_CHECK,
  FLAG_TDZ_EARLY,
  HK_BLOCK,
  HK_BLOCK_EXPR,
  HK_BOX_GET,
  HK_BOX_NEW,
  HK_BOX_SET,
  HK_CALL_CLOSURE,
  HK_CALL_DIRECT,
  HK_CAPTURE_GET,
  HK_CLOSURE,
  HK_ELEM_SET,
  HK_EXPR_STMT,
  HK_GLOBAL_GET,
  HK_GLOBAL_SET,
  HK_LET,
  HK_LOCAL_GET,
  HK_LOCAL_SET,
  HK_LOOP,
  HK_NEW_DIRECT,
  HK_PROP_SET,
  HK_RETURN,
  HK_SUPER_CTOR,
  HK_THIS,
  NK_NONE,
  TK_CLASS_DECL,
  TK_CLASS_EXPR,
  VAR_CONST,
  VAR_LET,
  isTirOnlyKind,
  schemaOf,
} from "../src/hir/schema.ts";
import {
  BIND_CLASS,
  BIND_CONST,
  BIND_FLAG_BOXED,
  BIND_FLAG_CAPTURED,
  BIND_FLAG_PER_ITER,
  BIND_FLAG_TDZ,
  BIND_FUNC,
  BIND_IMPORT,
  BIND_LET,
  BIND_PARAM,
  DECL_CLASS,
  DECL_CTOR,
  DECL_FUNC,
  DECL_GLOBAL,
  DECL_METHOD,
  IMP_VALUE, IMP_FUNC,
  defRefIndex,
  DECL_FLAG_REFLECT,
  DECL_FLAG_STATIC,
  DECL_FIELD,
} from "../src/hir/tree/segment.ts";
import {
  createHirEditor,
  createTirBuilder,
  emitHeadSlice,
  forEachChild,
  readCallArgAt,
  readCallArgCount,
  readCaptureBinding,
  readCaptureSlot,
  readHeadSliceAt,
  readHeadSliceLen,
  readLetInit,
  readPropSetNameId,
  readLoopBody,
  readLoopCond,
  readLoopUpdate,
  readSliceAt,
  readSliceLen,
} from "../src/hir/tree/ops.ts";
import { isSubtypeOf } from "../src/hir/types/subtype-driver.ts";
import { TY_BOX, TY_UNKNOWN, TypeTable } from "../src/hir/types/types.ts";
import { compactWorkSeg } from "../src/hir/wire/wire.ts";
import { verifyHirSeg } from "../src/hir/verify/verify.ts";
import { dumpTreeSeg } from "../src/hir/tree/dump.ts";
import { runT3Normalize } from "../src/fe/passes/t3-normalize.ts";
import { runT4Desugar } from "../src/fe/passes/t4/t4-loops.ts";
import { assembleProgramIndex } from "../src/fe/assemble/program.ts";
import { runT5Bind } from "../src/fe/passes/t5/t5-calls.ts";
import { runT6Classes } from "../src/fe/passes/t6/t6-classes.ts";
import { runT6Closures } from "../src/fe/passes/t6/t6-closures.ts";

// ---- test helpers ----

function makeBaseContext(modName = "app:src/t6.ts") {
  const modKey = makeModuleKey("app", modName.replace(/^app:/, ""));
  const { work, tt: types, voidType: voidTy, undef: undefTy, bool: boolTy, num: numTy, str: strTy } = tirFixture(modKey);
  const unknownTy = types.internUnknown();
  const tb = createTirBuilder(work);
  const ed = createHirEditor(work);
  return { modKey, work, types, voidTy, undefTy, boolTy, numTy, strTy, unknownTy, tb, ed };
}

/** Stand-in in this section for std's TDZ language items (@lang tdzHole / tdzGet): t6 builds HK_CALL_DIRECT through it (t5-lang.ts) */
function tdzLangItems(work, types) {
  const unknownTy = types.internUnknown();
  const holeTy = types.internFunc([{ params: [], returnType: unknownTy }]);
  const getTy = types.internFunc([{ params: [{ name: "v", type: unknownTy }, { name: "name", type: types.internString() }], returnType: unknownTy }]);
  const items = new Map([
    ["tdzHole", { ref: work.addDecl("__rt_tdzHole", "__rt_tdzHole", DECL_FUNC, holeTy), type: holeTy }],
    ["tdzGet", { ref: work.addDecl("__rt_tdzGet", "__rt_tdzGet", DECL_FUNC, getTy), type: getTy }],
  ]);
  for (const it of items.values()) work.setDeclBody(it.ref, createHirEditor(work).block([]));
  return { items, langItem: (_w, _t, name) => items.get(name) };
}

/** HK_CALL_DIRECT nodes calling a given language item */
function langCallsTo(seg, ref) {
  const out = [];
  for (let i = 1; i < seg.nodeCount; i++) {
    const id = asNodeId(i);
    if (seg.kindOf(id) === HK_CALL_DIRECT && seg.slotA(id) === ref) out.push(id);
  }
  return out;
}

function bindForClasses(work, types) {
  runT3Normalize(work, { types });
  runT4Desugar(work, types);
  const program = assembleProgramIndex([work]);
  runT5Bind(work, types, program);
  runT6Classes(work, { types, program });
}

function flushTypes(work, types) {
  work.setTypeWords(types.toWords(work.strings));
}

function finalizeAndVerifyHir(work) {
  const hirSeg = compactWorkSeg(work, "hir");
  for (let i = 1; i < hirSeg.nodeCount; i++) {
    const kind = hirSeg.kindOf(asNodeId(i));
    assert.notEqual(kind, NK_NONE, `Unexpected NK_NONE hole at compacted #${i}`);
    assert.equal(
      isTirOnlyKind(kind),
      false,
      `TIR-only node ${schemaOf(kind).name} leaked into compacted STAGE_HIR`,
    );
  }
  const res = verifyHirSeg(hirSeg);
  assert.equal(
    res.ok,
    true,
    `verifyHirSeg failed:\n${JSON.stringify(res.diagnostics, null, 2)}\nDump:\n${dumpTreeSeg(hirSeg)}`,
  );
  assert.equal(res.diagnostics.length, 0);
  return hirSeg;
}

function collectKindsInSubtree(seg, rootId) {
  const kinds = [];
  const walk = (id) => {
    if (id === NO_NODE) return;
    const k = seg.kindOf(id);
    if (k === NK_NONE) return;
    kinds.push(k);
    forEachChild(seg, id, walk);
  };
  walk(rootId);
  return kinds;
}

function countKindAcrossSeg(seg, targetKind) {
  let count = 0;
  for (let i = 1; i < seg.nodeCount; i++) {
    if (seg.kindOf(asNodeId(i)) === targetKind) count++;
  }
  return count;
}

function findDeclByPath(seg, declPath) {
  for (let i = 0; i < seg.declCount; i++) {
    const d = seg.getDecl(i);
    if (d.declPath === declPath) return { index: i, decl: d };
  }
  return undefined;
}

function hasBoxTypeInTable(seg) {
  const tbl = TypeTable.fromWords(seg.typeWords, (s) => seg.strings.get(s));
  for (let i = 1; i <= tbl.size; i++) {
    if (tbl.getType(asLocalTypeId(i))?.tag === TY_BOX) return true;
  }
  return false;
}

// ---- test suite ----

describe("Lane 4C: t6-classes + t6-closures -> 55-node STAGE_HIR", () => {
  it("keeps base fields before defaults in the invocation prologue", () => {
    const { modKey, work, types, voidTy, numTy, ed } = makeBaseContext();
    const clsTy = types.internClass(makeDefKey(modKey, "C"));
    const cls = work.addDecl("C", "C", DECL_CLASS, clsTy);
    const ctorTy = types.internFunc([{ params: [], returnType: clsTy }]);
    const ctor = work.addDecl("C.constructor", "constructor", DECL_CTOR, ctorTy, 0, 0, ownerOf(work, "C"));
    const init = ed.block([ed.exprStmt(ed.litNum(numTy, 9))]);
    const body = ed.block([]);
    work.setDeclParameterInit(ctor, init);
    work.setDeclBody(ctor, body);
    const field = ed.objProp(work.internStr("x"), ed.litNum(numTy, 1), numTy);
    work.setRoots([emitHeadSlice(work, TK_CLASS_DECL, voidTy, cls, [NO_NODE, field])]);
    flushTypes(work, types);
    bindForClasses(work, types);
    assert.equal(work.getDecl(defRefIndex(ctor)).bodyNode, body);
    assert.equal(work.getDecl(defRefIndex(ctor)).parameterInit, init);
    assert.equal(readSliceLen(work, body), 0);
    assert.equal(readSliceLen(work, init), 2);
    assert.equal(work.kindOf(readSliceAt(work, init, 0)), HK_EXPR_STMT);
    runT6Closures(work, types);
    finalizeAndVerifyHir(work);
  });

  it("1. instance fields of a derived class are injected in order right after super(...); a base without an explicit constructor gets a synthesized default one", () => {
    const { modKey, work, types, voidTy, numTy, tb, ed } = makeBaseContext("app:src/derived-fields.ts");

    const baseDefKey = makeDefKey(modKey, "Base");
    const derivedDefKey = makeDefKey(modKey, "Derived");
    const baseTy = types.internClass(baseDefKey);
    const derivedTy = types.internClass(derivedDefKey);

    const baseDef = work.addDecl("Base", "Base", DECL_CLASS, baseTy);
    const baseBind = work.addBind("Base", baseTy, BIND_CLASS, baseDef);
    const derivedDef = work.addDecl("Derived", "Derived", DECL_CLASS, derivedTy);

    // class Base { a = 10; } (no explicit constructor -> Base.constructor is synthesized)
    const propA = work.internStr("a");
    const baseFieldA = ed.objProp(propA, ed.litNum(numTy, 10), numTy);
    const baseClassDecl = emitHeadSlice(work, TK_CLASS_DECL, voidTy, baseDef, [NO_NODE, baseFieldA]);

    // class Derived extends Base {
    //   b = 20;
    //   c = this.b + 5;
    //   constructor(x: number) {
    //     const pre = x + 1;
    //     super();
    //     this.c = this.c + pre;
    //   }
    // }
    const derivedCtorTy = types.internFunc([{ params: [{ name: "x", type: numTy }], returnType: derivedTy }]);
    const derivedCtorDef = work.addDecl("Derived.constructor", "constructor", DECL_CTOR, derivedCtorTy, 0, 0, ownerOf(work, "Derived"));
    const paramX = work.addBind("x", numTy, BIND_PARAM, derivedCtorDef);
    const localPre = work.addBind("pre", numTy, BIND_CONST);

    const propB = work.internStr("b");
    const propC = work.internStr("c");

    const letPre = ed.letStmt(
      localPre,
      ed.binary(numTy, BOP_ADD, tb.ident(numTy, paramX), ed.litNum(numTy, 1)),
      VAR_CONST,
    );
    const superStmt = ed.exprStmt(ed.superCtor(voidTy, ed.thisExpr(derivedTy), baseDef, []));
    const afterSuperAssign = ed.exprStmt(
      tb.assign(
        numTy,
        AOP_ASSIGN,
        ed.prop(numTy, ed.thisExpr(derivedTy), propC),
        ed.binary(numTy, BOP_ADD, ed.prop(numTy, ed.thisExpr(derivedTy), propC), tb.ident(numTy, localPre)),
      ),
    );
    work.setDeclBody(derivedCtorDef, ed.block([letPre, superStmt, afterSuperAssign]));

    const fieldB = ed.objProp(propB, ed.litNum(numTy, 20), numTy);
    const fieldC = ed.objProp(
      propC,
      ed.binary(numTy, BOP_ADD, ed.prop(numTy, ed.thisExpr(derivedTy), propB), ed.litNum(numTy, 5)),
      numTy,
    );
    const derivedClassDecl = emitHeadSlice(work, TK_CLASS_DECL, voidTy, derivedDef, [
      tb.ident(baseTy, baseBind),
      fieldB,
      fieldC,
    ]);

    work.setRoots([baseClassDecl, derivedClassDecl]);
    flushTypes(work, types);

    bindForClasses(work, types);

    runT6Closures(work, types);
    const hirSeg = finalizeAndVerifyHir(work);

    // Base got a synthesized default constructor whose entry writes this.a = 10
    const baseCtor = findDeclByPath(hirSeg, "Base.constructor");
    assert.ok(baseCtor !== undefined);
    assert.equal(readSliceLen(hirSeg, baseCtor.decl.bodyNode), 1);

    // strict statement order of Derived.constructor: [0] let pre, [1] super(), [2] this.b = 20, [3] this.c = ..., [4] this.c = this.c + pre
    const dCtor = findDeclByPath(hirSeg, "Derived.constructor");
    assert.ok(dCtor !== undefined);
    const body = dCtor.decl.bodyNode;
    assert.equal(readSliceLen(hirSeg, body), 5);

    const s0 = readSliceAt(hirSeg, body, 0);
    const s1 = readSliceAt(hirSeg, body, 1);
    const s2 = readSliceAt(hirSeg, body, 2);
    const s3 = readSliceAt(hirSeg, body, 3);
    const s4 = readSliceAt(hirSeg, body, 4);

    assert.equal(hirSeg.kindOf(s0), HK_LET);
    assert.equal(hirSeg.kindOf(asNodeId(hirSeg.slotA(s1))), HK_SUPER_CTOR);

    const ps2 = hirSeg.at(asNodeId(hirSeg.slotA(s2)), HK_PROP_SET);
    assert.equal(hirSeg.strings.get(readPropSetNameId(hirSeg, ps2)), "b");

    const ps3 = hirSeg.at(asNodeId(hirSeg.slotA(s3)), HK_PROP_SET);
    assert.equal(hirSeg.strings.get(readPropSetNameId(hirSeg, ps3)), "c");

    const ps4 = hirSeg.at(asNodeId(hirSeg.slotA(s4)), HK_PROP_SET);
    assert.equal(hirSeg.strings.get(readPropSetNameId(hirSeg, ps4)), "c");
  });

  it("2. static fields and static {} blocks merge into @static_init in source order and are replaced by HK_CALL_DIRECT at the class declaration", () => {
    const { modKey, work, types, voidTy, numTy, tb, ed } = makeBaseContext("app:src/static-init.ts");

    const cfgKey = makeDefKey(modKey, "Config");
    const cfgTy = types.internClass(cfgKey);
    const cfgDef = work.addDecl("Config", "Config", DECL_CLASS, cfgTy);
    const cfgBind = work.addBind("Config", cfgTy, BIND_CLASS, cfgDef);

    const countDef = work.addDecl("Config.count", "count", DECL_FIELD, numTy, DECL_FLAG_STATIC, NO_NODE, ownerOf(work, "Config"));
    const stepDef = work.addDecl("Config.step", "step", DECL_FIELD, numTy, DECL_FLAG_STATIC, NO_NODE, ownerOf(work, "Config"));
    assert.ok(countDef > 0 && stepDef > 0);

    // class Config {
    //   static count = 1;
    //   static { Config.count = Config.count + 10; }
    //   static step = Config.count * 2;
    // }
    const countStr = work.internStr("count");
    const stepStr = work.internStr("step");

    const statCount = ed.objProp(countStr, ed.litNum(numTy, 1), numTy);
    work.setFlags(statCount, DECL_FLAG_STATIC);

    const staticBlock = ed.block([
      ed.exprStmt(
        tb.assign(
          numTy,
          AOP_ASSIGN,
          ed.prop(numTy, tb.ident(cfgTy, cfgBind), countStr),
          ed.binary(numTy, BOP_ADD, ed.prop(numTy, tb.ident(cfgTy, cfgBind), countStr), ed.litNum(numTy, 10)),
        ),
      ),
    ]);

    const statStep = ed.objProp(
      stepStr,
      ed.binary(numTy, BOP_MUL, ed.prop(numTy, tb.ident(cfgTy, cfgBind), countStr), ed.litNum(numTy, 2)),
      numTy,
    );
    work.setFlags(statStep, DECL_FLAG_STATIC);

    const clsDecl = emitHeadSlice(work, TK_CLASS_DECL, voidTy, cfgDef, [
      NO_NODE,
      statCount,
      staticBlock,
      statStep,
    ]);
    work.setRoots([clsDecl]);
    flushTypes(work, types);

    bindForClasses(work, types);

    runT6Closures(work, types);
    const hirSeg = finalizeAndVerifyHir(work);

    // the original class declaration position is replaced by HK_EXPR_STMT(HK_CALL_DIRECT(Config.@static_init))
    assert.equal(hirSeg.roots.length, 1);
    const rootStmt = asNodeId(hirSeg.roots[0]);
    assert.equal(hirSeg.kindOf(rootStmt), HK_EXPR_STMT);
    const callNode = asNodeId(hirSeg.slotA(rootStmt));
    assert.equal(hirSeg.kindOf(callNode), HK_CALL_DIRECT);

    const staticInit = findDeclByPath(hirSeg, "Config.@static_init");
    assert.ok(staticInit !== undefined);
    assert.equal(defRefIndex(hirSeg.slotA(callNode)), staticInit.index);
    assert.equal(findDeclByPath(hirSeg, "Config.@new"), undefined, "Static member accesses must not spuriously create @new factory");

    // the @static_init body holds, in source order: [0] count = 1, [1] static { ... }, [2] step = count * 2
    const initBody = staticInit.decl.bodyNode;
    assert.equal(readSliceLen(hirSeg, initBody), 3);
    assert.equal(hirSeg.kindOf(asNodeId(hirSeg.slotA(readSliceAt(hirSeg, initBody, 0)))), HK_GLOBAL_SET);
    assert.equal(hirSeg.kindOf(readSliceAt(hirSeg, initBody, 1)), HK_BLOCK);
    assert.equal(hirSeg.kindOf(asNodeId(hirSeg.slotA(readSliceAt(hirSeg, initBody, 2)))), HK_GLOBAL_SET);
  });

  it("3. a class as a first-class value synthesizes an @new factory + TK_CLASS_EXPR with a static block initializes statics first + dynamic new C(42) becomes HK_CALL_CLOSURE", () => {
    const { modKey, work, types, voidTy, numTy, tb, ed } = makeBaseContext("app:src/class-values.ts");

    const boxClsKey = makeDefKey(modKey, "NumBox");
    const boxClsTy = types.internClass(boxClsKey);
    const ctorFnTy = types.internFunc([{ params: [{ name: "v", type: numTy }], returnType: boxClsTy }]);

    const boxClsDef = work.addDecl("NumBox", "NumBox", DECL_CLASS, boxClsTy);
    const boxClsBind = work.addBind("NumBox", ctorFnTy, BIND_CLASS, boxClsDef);

    const boxCtorDef = work.addDecl("NumBox.constructor", "constructor", DECL_CTOR, ctorFnTy, 0, 0, ownerOf(work, "NumBox"));
    const vParam = work.addBind("v", numTy, BIND_PARAM, boxCtorDef);
    const valStr = work.internStr("val");
    work.setDeclBody(
      boxCtorDef,
      ed.block([
        ed.exprStmt(tb.assign(numTy, AOP_ASSIGN, ed.prop(numTy, ed.thisExpr(boxClsTy), valStr), tb.ident(numTy, vParam))),
      ]),
    );
    const clsDecl = emitHeadSlice(work, TK_CLASS_DECL, voidTy, boxClsDef, [NO_NODE]);

    // const C = NumBox; const inst = new C(42);
    const cBind = work.addBind("C", ctorFnTy, BIND_CONST);
    const instBind = work.addBind("inst", boxClsTy, BIND_CONST);
    const letC = ed.letStmt(cBind, tb.ident(ctorFnTy, boxClsBind), VAR_CONST);
    const letInst = ed.letStmt(instBind, tb.newExpr(boxClsTy, tb.ident(ctorFnTy, cBind), [ed.litNum(numTy, 42)]), VAR_CONST);

    // const ExprC = class { static tag = 7; };
    const exprClsKey = makeDefKey(modKey, "ExprCls");
    const exprClsTy = types.internClass(exprClsKey);
    const exprCtorFnTy = types.internFunc([{ params: [], returnType: exprClsTy }]);
    const exprClsDef = work.addDecl("ExprCls", "ExprCls", DECL_CLASS, exprClsTy);
    work.addDecl("ExprCls.tag", "tag", DECL_FIELD, numTy, DECL_FLAG_STATIC, NO_NODE, ownerOf(work, "ExprCls"));
    const tagProp = ed.objProp(work.internStr("tag"), ed.litNum(numTy, 7), numTy);
    work.setFlags(tagProp, DECL_FLAG_STATIC);
    const clsExpr = emitHeadSlice(work, TK_CLASS_EXPR, exprCtorFnTy, exprClsDef, [NO_NODE, tagProp]);
    const exprCBind = work.addBind("ExprC", exprCtorFnTy, BIND_CONST);
    const letExprC = ed.letStmt(exprCBind, asExprId(clsExpr), VAR_CONST);

    work.setRoots([clsDecl, letC, letInst, letExprC]);
    flushTypes(work, types);

    bindForClasses(work, types);

    runT6Closures(work, types);
    const hirSeg = finalizeAndVerifyHir(work);

    // 1) the NumBox.@new factory is (v) => return HK_NEW_DIRECT(NumBox, [HK_LOCAL_GET(v)])
    const numBoxNew = findDeclByPath(hirSeg, "NumBox.@new");
    assert.ok(numBoxNew !== undefined);
    const factoryRet = readSliceAt(hirSeg, numBoxNew.decl.bodyNode, 0);
    assert.equal(hirSeg.kindOf(factoryRet), HK_RETURN);
    const newDirectNode = asNodeId(hirSeg.slotA(factoryRet));
    assert.equal(hirSeg.kindOf(newDirectNode), HK_NEW_DIRECT);
    assert.equal(readCallArgCount(hirSeg, newDirectNode), 1);
    assert.equal(hirSeg.kindOf(readCallArgAt(hirSeg, newDirectNode, 0)), HK_LOCAL_GET);

    // 2) the initial value of `const C = NumBox` is a zero-capture HK_CLOSURE(NumBox.@new, [])
    const loweredLetC = asNodeId(hirSeg.roots[1]);
    assert.equal(hirSeg.kindOf(loweredLetC), HK_LET);
    const cInit = asNodeId(hirSeg.slotA(loweredLetC));
    assert.equal(hirSeg.kindOf(cInit), HK_CLOSURE);
    assert.equal(defRefIndex(hirSeg.slotA(cInit)), numBoxNew.index);
    assert.equal(readHeadSliceLen(hirSeg, cInit), 0);

    // 3) `new C(42)` was rewritten to HK_CALL_CLOSURE(HK_LOCAL_GET(C), [42])
    const loweredLetInst = asNodeId(hirSeg.roots[2]);
    const instInit = asNodeId(hirSeg.slotA(loweredLetInst));
    assert.equal(hirSeg.kindOf(instInit), HK_CALL_CLOSURE);
    assert.equal(hirSeg.kindOf(asNodeId(hirSeg.slotA(instInit))), HK_LOCAL_GET);
    assert.equal(readCallArgCount(hirSeg, instInit), 1);

    // 4) a TK_CLASS_EXPR with static fields becomes HK_BLOCK_EXPR([call ExprCls.@static_init], HK_CLOSURE(ExprCls.@new))
    const loweredLetExprC = asNodeId(hirSeg.roots[3]);
    const exprInit = asNodeId(hirSeg.slotA(loweredLetExprC));
    assert.equal(hirSeg.kindOf(exprInit), HK_BLOCK_EXPR);
    assert.equal(readHeadSliceLen(hirSeg, exprInit), 1);
    const initCallStmt = readHeadSliceAt(hirSeg, exprInit, 0);
    assert.equal(hirSeg.kindOf(asNodeId(hirSeg.slotA(initCallStmt))), HK_CALL_DIRECT);
    assert.equal(hirSeg.kindOf(asNodeId(hirSeg.slotA(exprInit))), HK_CLOSURE);
  });

  it("4. immutable closure capture (no boxes, no TY_BOX, multi-level pass-through HK_CAPTURE_GET) vs mutable capture (TY_BOX + HK_BOX_NEW/GET/SET)", () => {
    // 4a. immutable capture: function makeAdder(k) { const base = 100; return (x) => () => base + k + x; }
    {
      const { work, types, numTy, tb, ed } = makeBaseContext("app:src/immutable-capture.ts");
      const innerFnTy = types.internFunc([{ params: [], returnType: numTy }]);
      const midFnTy = types.internFunc([{ params: [{ name: "x", type: numTy }], returnType: innerFnTy }]);
      const outerFnTy = types.internFunc([{ params: [{ name: "k", type: numTy }], returnType: midFnTy }]);

      const outerDef = work.addDecl("makeAdder", "makeAdder", DECL_FUNC, outerFnTy);
      const kParam = work.addBind("k", numTy, BIND_PARAM, outerDef);
      const baseBind = work.addBind("base", numTy, BIND_CONST);
      const xParam = work.addBind("x", numTy, BIND_PARAM);

      const innerArrow = tb.arrowFn(
        innerFnTy,
        asNodeId(0),
        ed.binary(
          numTy,
          BOP_ADD,
          ed.binary(numTy, BOP_ADD, tb.ident(numTy, baseBind), tb.ident(numTy, kParam)),
          tb.ident(numTy, xParam),
        ),
        [],
      );
      const midArrow = tb.arrowFn(midFnTy, asNodeId(0), innerArrow, [tb.ident(numTy, xParam)]);

      work.setDeclBody(
        outerDef,
        ed.block([
          ed.letStmt(baseBind, ed.litNum(numTy, 100), VAR_CONST),
          ed.returnStmt(midArrow),
        ]),
      );
      flushTypes(work, types);

      runT6Closures(work, types);

      const hirSeg = finalizeAndVerifyHir(work);
      assert.equal(countKindAcrossSeg(hirSeg, HK_BOX_NEW), 0);
      assert.equal(countKindAcrossSeg(hirSeg, HK_BOX_GET), 0);
      assert.equal(countKindAcrossSeg(hirSeg, HK_BOX_SET), 0);
      assert.equal(hasBoxTypeInTable(hirSeg), false);
      assert.ok(countKindAcrossSeg(hirSeg, HK_CAPTURE_GET) >= 5);
    }

    // 4b. mutable capture: function makeCounter() { let count = 0; const inc = () => { count = count + 1; return count; }; count = 5; return inc; }
    {
      const { work, types, numTy, tb, ed } = makeBaseContext("app:src/mutable-capture.ts");
      const incFnTy = types.internFunc([{ params: [], returnType: numTy }]);
      const outerFnTy = types.internFunc([{ params: [], returnType: incFnTy }]);

      const outerDef = work.addDecl("makeCounter", "makeCounter", DECL_FUNC, outerFnTy);
      const countBind = work.addBind("count", numTy, BIND_LET);
      const incBind = work.addBind("inc", incFnTy, BIND_CONST);

      const incArrow = tb.arrowFn(
        incFnTy,
        asNodeId(0),
        ed.block([
          ed.exprStmt(
            tb.assign(
              numTy,
              AOP_ASSIGN,
              tb.ident(numTy, countBind),
              ed.binary(numTy, BOP_ADD, tb.ident(numTy, countBind), ed.litNum(numTy, 1)),
            ),
          ),
          ed.returnStmt(tb.ident(numTy, countBind)),
        ]),
        [],
      );

      work.setDeclBody(
        outerDef,
        ed.block([
          ed.letStmt(countBind, ed.litNum(numTy, 0), VAR_LET),
          ed.letStmt(incBind, incArrow, VAR_CONST),
          ed.exprStmt(tb.assign(numTy, AOP_ASSIGN, tb.ident(numTy, countBind), ed.litNum(numTy, 5))),
          ed.returnStmt(tb.ident(incFnTy, incBind)),
        ]),
      );
      flushTypes(work, types);

      runT6Closures(work, types);

      const bFlags = work.getBind(countBind).kindAndFlags;
      assert.notEqual(bFlags & BIND_FLAG_CAPTURED, 0);
      assert.notEqual(bFlags & BIND_FLAG_BOXED, 0);

      const hirSeg = finalizeAndVerifyHir(work);
      assert.equal(hasBoxTypeInTable(hirSeg), true);
      assert.equal(countKindAcrossSeg(hirSeg, HK_BOX_NEW), 1);
      assert.equal(countKindAcrossSeg(hirSeg, HK_BOX_SET), 2); // inner + outer writes both go through HK_BOX_SET
      assert.equal(countKindAcrossSeg(hirSeg, HK_BOX_GET), 2); // both inner reads go through HK_BOX_GET
    }
  });

  for (const hasTest of [true, false]) it(`5. for (let i = 0; ${hasTest ? "i < 3" : ""}; i++) refreshes the capture box before running the update`, () => {
    const { work, types, boolTy, numTy, tb, ed } = makeBaseContext("app:src/for-per-iter-box.ts");
    const cbTy = types.internFunc([{ params: [], returnType: numTy }]);
    const arrTy = types.internArray(cbTy);
    const runTy = types.internFunc([{ params: [], returnType: arrTy }]);

    const runDef = work.addDecl("collectLoopClosures", "collectLoopClosures", DECL_FUNC, runTy);
    const fnsBind = work.addBind("fns", arrTy, BIND_CONST);
    const iBind = work.addBind("i", numTy, BIND_LET);

    // for (let i = 0; i < 3; i = i + 1) { fns[i] = () => i; }
    const forInit = tb.varStmt(VAR_LET, tb.ident(numTy, iBind), ed.litNum(numTy, 0));
    const forCond = ed.binary(boolTy, BOP_LT, tb.ident(numTy, iBind), ed.litNum(numTy, 3));
    const forUpd = tb.assign(
      numTy,
      AOP_ASSIGN,
      tb.ident(numTy, iBind),
      ed.binary(numTy, BOP_ADD, tb.ident(numTy, iBind), ed.litNum(numTy, 1)),
    );
    const arrowCapturingI = tb.arrowFn(cbTy, asNodeId(0), tb.ident(numTy, iBind), []);
    const forBody = ed.block([
      ed.exprStmt(
        tb.assign(
          cbTy,
          AOP_ASSIGN,
          ed.elem(cbTy, tb.ident(arrTy, fnsBind), tb.ident(numTy, iBind)),
          arrowCapturingI,
        ),
      ),
    ]);
    const forStmt = hasTest
      ? tb.forStmt(forInit, forCond, forUpd, forBody)
      : tb.forStmt(forInit, NO_NODE, forUpd, ed.block([ed.ifStmt(forCond, forBody, ed.breakStmt())]));

    work.setDeclBody(
      runDef,
      ed.block([
        ed.letStmt(fnsBind, ed.arrayLit(arrTy, []), VAR_CONST),
        forStmt,
        ed.returnStmt(tb.ident(arrTy, fnsBind)),
      ]),
    );
    flushTypes(work, types);

    runT3Normalize(work, { types });
    runT4Desugar(work, types);
    assert.notEqual(work.getBind(iBind).kindAndFlags & BIND_FLAG_PER_ITER, 0);

    runT6Closures(work, types);

    const hirSeg = finalizeAndVerifyHir(work);
    // 1 initial HK_BOX_NEW(0) before the loop + 1 per-iteration refresh HK_BOX_NEW(HK_BOX_GET(box_i)) in the body = 2 HK_BOX_NEW
    assert.equal(countKindAcrossSeg(hirSeg, HK_BOX_NEW), 2);
    assert.equal(countKindAcrossSeg(hirSeg, HK_LOOP), 1);

    // the refresh statement in HK_LOOP is strictly before the trailing `i = i + 1` (HK_BOX_SET)
    const fnDecl = findDeclByPath(hirSeg, "collectLoopClosures");
    assert.ok(fnDecl !== undefined);
    const outerLoopWrap = readSliceAt(hirSeg, fnDecl.decl.bodyNode, 1);
    const loopNode = readSliceAt(hirSeg, outerLoopWrap, 1);
    assert.equal(hirSeg.kindOf(loopNode), HK_LOOP);
    assert.equal(readLoopCond(hirSeg, loopNode) !== NO_NODE, hasTest);
    assert.equal(readSliceLen(hirSeg, readLoopBody(hirSeg, loopNode)), 1);
    const update = readLoopUpdate(hirSeg, loopNode);
    assert.equal(hirSeg.kindOf(update), HK_BLOCK);
    assert.equal(readSliceLen(hirSeg, update), 2);
    const refreshStmt = readSliceAt(hirSeg, update, 0);
    const updateStmt = readSliceAt(hirSeg, update, 1);
    assert.ok(collectKindsInSubtree(hirSeg, refreshStmt).includes(HK_BOX_NEW));
    assert.ok(collectKindsInSubtree(hirSeg, updateStmt).includes(HK_BOX_SET));
  });

  // The rotating box of a per-iteration head binding is skipped only when nothing ever writes the binding.
  for (const [label, where, boxed] of [
    ["invariant", "none", false],
    ["written in the body", "body", true],
    ["written by a closure", "closure", true],
    ["written in the update clause", "update", true],
  ]) it(`5b. for (let n = 3; ...) n captured by a closure (${label}) ${boxed ? "keeps a rotating box" : "is captured by value, not boxed or rotated"}`, () => {
    const { work, types, boolTy, numTy, tb, ed } = makeBaseContext("app:src/for-invariant-binding.ts");
    const cbTy = types.internFunc([{ params: [], returnType: numTy }]);
    const arrTy = types.internArray(cbTy);
    const runTy = types.internFunc([{ params: [], returnType: arrTy }]);
    const runDef = work.addDecl("collectInvariant", "collectInvariant", DECL_FUNC, runTy);
    const fnsBind = work.addBind("fns", arrTy, BIND_CONST);
    const kBind = work.addBind("k", numTy, BIND_LET);
    const nBind = work.addBind("n", numTy, BIND_LET);
    const inc = (b) => tb.assign(numTy, AOP_ASSIGN, tb.ident(numTy, b), ed.binary(numTy, BOP_ADD, tb.ident(numTy, b), ed.litNum(numTy, 1)));

    // for (let n = 3; k < n; k = k + 1 | n = n + 1) { fns[k] = () => n | () => n = n + 1; [n = n + 1;] }
    const forInit = tb.varStmt(VAR_LET, tb.ident(numTy, nBind), ed.litNum(numTy, 3));
    const forCond = ed.binary(boolTy, BOP_LT, tb.ident(numTy, kBind), tb.ident(numTy, nBind));
    const forUpd = inc(where === "update" ? nBind : kBind);
    const arrow = tb.arrowFn(cbTy, asNodeId(0), where === "closure" ? inc(nBind) : tb.ident(numTy, nBind), []);
    const bodyStmts = [ed.exprStmt(tb.assign(cbTy, AOP_ASSIGN, ed.elem(cbTy, tb.ident(arrTy, fnsBind), tb.ident(numTy, kBind)), arrow))];
    if (where === "body") bodyStmts.push(ed.exprStmt(inc(nBind)));
    work.setDeclBody(
      runDef,
      ed.block([
        ed.letStmt(fnsBind, ed.arrayLit(arrTy, []), VAR_CONST),
        ed.letStmt(kBind, ed.litNum(numTy, 0), VAR_LET),
        tb.forStmt(forInit, forCond, forUpd, ed.block(bodyStmts)),
        ed.returnStmt(tb.ident(arrTy, fnsBind)),
      ]),
    );
    flushTypes(work, types);
    runT3Normalize(work, { types });
    runT4Desugar(work, types);
    assert.notEqual(work.getBind(nBind).kindAndFlags & BIND_FLAG_PER_ITER, 0);

    runT6Closures(work, types);
    const hirSeg = finalizeAndVerifyHir(work);
    assert.equal(countKindAcrossSeg(hirSeg, HK_BOX_NEW), boxed ? 2 : 0);
  });

  it("6. nested arrow functions capture the outer method's lexical this and are rewritten to HK_CAPTURE_GET (the method's own HK_THIS stays)", () => {
    const { modKey, work, types, numTy, tb, ed } = makeBaseContext("app:src/arrow-this.ts");

    const clsKey = makeDefKey(modKey, "Accumulator");
    const clsTy = types.internClass(clsKey);
    const innerArrowTy = types.internFunc([{ params: [{ name: "b", type: numTy }], returnType: numTy }]);
    const outerArrowTy = types.internFunc([{ params: [{ name: "a", type: numTy }], returnType: innerArrowTy }]);
    const methodTy = types.internFunc([{ params: [], returnType: outerArrowTy }]);

    work.addDecl("Accumulator", "Accumulator", DECL_CLASS, clsTy);
    const methodDef = work.addDecl("Accumulator.make", "make", DECL_METHOD, methodTy, 0, 0, ownerOf(work, "Accumulator"));
    const aParam = work.addBind("a", numTy, BIND_PARAM);
    const bParam = work.addBind("b", numTy, BIND_PARAM);
    const seedStr = work.internStr("seed");

    // make() {
    //   const _touch = this.seed;
    //   return (a) => (b) => this.seed + a + b;
    // }
    const touchBind = work.addBind("_touch", numTy, BIND_CONST);
    const innerArrow = tb.arrowFn(
      innerArrowTy,
      asNodeId(0),
      ed.binary(
        numTy,
        BOP_ADD,
        ed.binary(numTy, BOP_ADD, ed.prop(numTy, ed.thisExpr(clsTy), seedStr), tb.ident(numTy, aParam)),
        tb.ident(numTy, bParam),
      ),
      [tb.ident(numTy, bParam)],
    );
    const outerArrow = tb.arrowFn(outerArrowTy, asNodeId(0), innerArrow, [tb.ident(numTy, aParam)]);

    work.setDeclBody(
      methodDef,
      ed.block([
        ed.letStmt(touchBind, ed.prop(numTy, ed.thisExpr(clsTy), seedStr), VAR_CONST),
        ed.returnStmt(outerArrow),
      ]),
    );
    flushTypes(work, types);

    runT6Closures(work, types);

    const hirSeg = finalizeAndVerifyHir(work);

    // Accumulator.make keeps its own HK_THIS (read of _touch + capture argument passed to the outerArrow closure), while the two arrow bodies have 0 HK_THIS
    for (let dIdx = 0; dIdx < hirSeg.declCount; dIdx++) {
      const d = hirSeg.getDecl(dIdx);
      if (d.bodyNode === NO_NODE) continue;
      const bodyKinds = collectKindsInSubtree(hirSeg, d.bodyNode);
      if (d.declPath === "Accumulator.make") {
        assert.equal(bodyKinds.includes(HK_THIS), true);
      } else {
        assert.equal(
          bodyKinds.includes(HK_THIS),
          false,
          `Arrow function ${d.declPath} must not retain HK_THIS`,
        );
        assert.equal(bodyKinds.includes(HK_CAPTURE_GET), true);
      }
    }

    // the HK_CAPTURE_GET of the this capture slot in the innermost arrow: slot === 0 and binding === NO_BIND
    let sawThisCaptureGet = false;
    for (let i = 1; i < hirSeg.nodeCount; i++) {
      const nid = asNodeId(i);
      if (hirSeg.is(nid, HK_CAPTURE_GET) && readCaptureBinding(hirSeg, nid) === NO_BIND) {
        assert.equal(readCaptureSlot(hirSeg, nid), 0);
        sawThisCaptureGet = true;
      }
    }
    assert.equal(sawThisCaptureGet, true);
  });

  it("7. block-local TK_FUNC_DECL hoisting, recursive named TK_FN_EXPR, fully typed global / local / property / index reads and writes, final verifyHirSeg check", () => {
    const { work, types, numTy, tb, ed } = makeBaseContext("app:src/full-finalize.ts");

    // an imported constant and a mutable module-level global
    const impDef = work.addImport(makeModuleKey("std", "math.ts"), "BASE_OFFSET", IMP_VALUE, numTy);
    const impBind = work.addBind("BASE_OFFSET", numTy, BIND_IMPORT, impDef);

    const globDef = work.addDecl("gTotal", "gTotal", DECL_GLOBAL, numTy);
    const globBind = work.addBind("gTotal", numTy, BIND_LET, globDef);

    // top-level initializer statement: `let gTotal = BASE_OFFSET;`
    const initGlobalStmt = ed.letStmt(globBind, tb.ident(numTy, impBind), VAR_LET);

    // main(arr: number[], boxObj: { v: number }): number
    const arrTy = types.internArray(numTy);
    const objTy = types.internObject({ members: [{ name: "v", type: numTy }] });
    const unaryFnTy = types.internFunc([{ params: [{ name: "n", type: numTy }], returnType: numTy }]);
    const mainTy = types.internFunc([
      {
        params: [
          { name: "arr", type: arrTy },
          { name: "boxObj", type: objTy },
        ],
        returnType: numTy,
      },
    ]);

    const mainDef = work.addDecl("main", "main", DECL_FUNC, mainTy);
    const arrParam = work.addBind("arr", arrTy, BIND_PARAM, mainDef);
    const objParam = work.addBind("boxObj", objTy, BIND_PARAM, mainDef);

    // a local function declared after its call in the block: `const r1 = bump(3); function bump(n) { return n + factor; }` (factor is declared before bump)
    const factorBind = work.addBind("factor", numTy, BIND_CONST);
    const bumpDef = work.addDecl("main.bump", "bump", DECL_FUNC, unaryFnTy);
    const bumpBind = work.addBind("bump", unaryFnTy, BIND_FUNC, bumpDef);
    const bumpParam = work.addBind("n", numTy, BIND_PARAM, bumpDef);
    const bumpDeclStmt = tb.funcDecl(
      bumpDef,
      ed.block([ed.returnStmt(ed.binary(numTy, BOP_ADD, tb.ident(numTy, bumpParam), tb.ident(numTy, factorBind)))]),
      [tb.ident(numTy, bumpParam)],
    );

    // named self-recursive function expression: `const fact = function selfFact(k) { return selfFact(k - 1); };`
    const selfFactDef = work.addDecl("main.selfFact", "selfFact", DECL_FUNC, unaryFnTy);
    const selfFactBind = work.addBind("selfFact", unaryFnTy, BIND_CONST, selfFactDef);
    const kParam = work.addBind("k", numTy, BIND_PARAM, selfFactDef);
    const selfFactExpr = tb.fnExpr(
      unaryFnTy,
      selfFactDef,
      ed.block([
        ed.returnStmt(
          ed.callClosure(
            numTy,
            tb.ident(unaryFnTy, selfFactBind),
            [ed.binary(numTy, BOP_SUB, tb.ident(numTy, kParam), ed.litNum(numTy, 1))],
          ),
        ),
      ]),
      [tb.ident(numTy, kParam)],
    );

    const accBind = work.addBind("acc", numTy, BIND_LET);
    const factVarBind = work.addBind("fact", unaryFnTy, BIND_CONST);
    const vProp = work.internStr("v");

    work.setDeclBody(
      mainDef,
      ed.block([
        ed.letStmt(factorBind, ed.litNum(numTy, 5), VAR_CONST),
        ed.letStmt(accBind, ed.callClosure(numTy, tb.ident(unaryFnTy, bumpBind), [ed.litNum(numTy, 3)]), VAR_LET),
        // second write of an unboxed local -> HK_LOCAL_SET
        ed.exprStmt(
          tb.assign(
            numTy,
            AOP_ASSIGN,
            tb.ident(numTy, accBind),
            ed.binary(numTy, BOP_ADD, tb.ident(numTy, accBind), ed.litNum(numTy, 1)),
          ),
        ),
        // property lvalue write -> HK_PROP_SET
        ed.exprStmt(
          tb.assign(numTy, AOP_ASSIGN, ed.prop(numTy, tb.ident(objTy, objParam), vProp), tb.ident(numTy, accBind)),
        ),
        // element lvalue write -> HK_ELEM_SET
        ed.exprStmt(
          tb.assign(
            numTy,
            AOP_ASSIGN,
            ed.elem(numTy, tb.ident(arrTy, arrParam), ed.litNum(numTy, 0)),
            tb.ident(numTy, accBind),
          ),
        ),
        // global read and write -> HK_GLOBAL_SET + HK_GLOBAL_GET
        ed.exprStmt(
          tb.assign(
            numTy,
            AOP_ASSIGN,
            tb.ident(numTy, globBind),
            ed.binary(numTy, BOP_ADD, tb.ident(numTy, globBind), tb.ident(numTy, accBind)),
          ),
        ),
        ed.letStmt(factVarBind, selfFactExpr, VAR_CONST),
        bumpDeclStmt,
        ed.returnStmt(
          ed.binary(
            numTy,
            BOP_ADD,
            tb.ident(numTy, globBind),
            ed.callClosure(numTy, tb.ident(unaryFnTy, factVarBind), [ed.litNum(numTy, 2)]),
          ),
        ),
      ]),
    );

    work.setRoots([initGlobalStmt]);
    // factor is captured by the block-hoisted bump and initialized later: a TDZ box, needing std's tdzHole / tdzGet
    const tdz = tdzLangItems(work, types);
    flushTypes(work, types);

    bindForClasses(work, types);
    runT6Closures(work, { types, langItem: tdz.langItem });

    const hirSeg = finalizeAndVerifyHir(work);

    assert.ok(countKindAcrossSeg(hirSeg, HK_LOCAL_GET) > 0);
    assert.equal(countKindAcrossSeg(hirSeg, HK_LOCAL_SET), 1);
    assert.ok(countKindAcrossSeg(hirSeg, HK_GLOBAL_GET) >= 3);
    assert.equal(countKindAcrossSeg(hirSeg, HK_GLOBAL_SET), 2);
    assert.equal(countKindAcrossSeg(hirSeg, HK_PROP_SET), 1);
    assert.equal(countKindAcrossSeg(hirSeg, HK_ELEM_SET), 1);

    const recursive = findDeclByPath(hirSeg, "main.selfFact");
    assert.ok(recursive);
    const kinds = collectKindsInSubtree(hirSeg, recursive.decl.bodyNode);
    assert.ok(kinds.includes(HK_CAPTURE_GET));
    assert.ok(!kinds.includes(HK_BOX_GET));
    const selfClosures = [];
    for (let i = 1; i < hirSeg.nodeCount; i++) {
      const node = asNodeId(i);
      if (hirSeg.kindOf(node) === HK_CLOSURE && hirSeg.slotA(node) === selfFactDef) selfClosures.push(node);
    }
    assert.equal(selfClosures.length, 1);
    assert.equal(hirSeg.flagsOf(selfClosures[0]), 1);

    // bump in the block was hoisted to the front of main's block (before acc's initializer)
    const mainDecl = findDeclByPath(hirSeg, "main");
    assert.ok(mainDecl !== undefined);
    const mainBody = mainDecl.decl.bodyNode;
    // factor is captured by bump and is a forward declaration when bump is created in the block (empty box put first + bump closure hoisted)
    const firstThreeKinds = [
      hirSeg.kindOf(readSliceAt(hirSeg, mainBody, 0)),
      hirSeg.kindOf(readSliceAt(hirSeg, mainBody, 1)),
      hirSeg.kindOf(readSliceAt(hirSeg, mainBody, 2)),
    ];
    assert.equal(firstThreeKinds[0], HK_LET);
    assert.equal(firstThreeKinds[1], HK_LET);
    assert.equal(hirSeg.kindOf(readLetInit(hirSeg, readSliceAt(hirSeg, mainBody, 1))), HK_CLOSURE);
  });

  it("8. arrow functions inside instance field initializers capture the synthesized constructor's this; a class declaration without static members becomes an empty HK_BLOCK([])", () => {
    const { modKey, work, types, voidTy, numTy, tb, ed } = makeBaseContext("app:src/field-arrow-this.ts");

    const widgetKey = makeDefKey(modKey, "Widget");
    const widgetTy = types.internClass(widgetKey);
    const cbTy = types.internFunc([{ params: [], returnType: numTy }]);
    const widgetDef = work.addDecl("Widget", "Widget", DECL_CLASS, widgetTy);
    const widgetBind = work.addBind("Widget", widgetTy, BIND_CLASS, widgetDef);

    // class Widget {
    //   offset = 10;
    //   cb = () => this.offset + 1;
    // }
    // const w = new Widget();
    const offsetStr = work.internStr("offset");
    const cbStr = work.internStr("cb");

    const fieldOffset = ed.objProp(offsetStr, ed.litNum(numTy, 10), numTy);
    const arrowInField = tb.arrowFn(
      cbTy,
      asNodeId(0),
      ed.binary(numTy, BOP_ADD, ed.prop(numTy, ed.thisExpr(widgetTy), offsetStr), ed.litNum(numTy, 1)),
      [],
    );
    const fieldCb = ed.objProp(cbStr, arrowInField, cbTy);

    const clsDecl = emitHeadSlice(work, TK_CLASS_DECL, voidTy, widgetDef, [NO_NODE, fieldOffset, fieldCb]);
    const wBind = work.addBind("w", widgetTy, BIND_CONST);
    const letW = ed.letStmt(wBind, tb.newExpr(widgetTy, tb.ident(widgetTy, widgetBind), []), VAR_CONST);

    work.setRoots([clsDecl, letW]);
    flushTypes(work, types);

    bindForClasses(work, types);
    runT6Closures(work, types);

    const hirSeg = finalizeAndVerifyHir(work);

    // a TK_CLASS_DECL without static members is replaced in place by an empty HK_BLOCK([])
    const root0 = asNodeId(hirSeg.roots[0]);
    assert.equal(hirSeg.kindOf(root0), HK_BLOCK);
    assert.equal(readSliceLen(hirSeg, root0), 0);

    // `new Widget()` becomes HK_NEW_DIRECT
    const root1 = asNodeId(hirSeg.roots[1]);
    assert.equal(hirSeg.kindOf(asNodeId(hirSeg.slotA(root1))), HK_NEW_DIRECT);

    // the synthesized constructor passes the HK_THIS capture to the arrow function; the arrow body has no HK_THIS
    const ctorDecl = findDeclByPath(hirSeg, "Widget.constructor");
    assert.ok(ctorDecl !== undefined);
    const closures = [];
    for (let i = 1; i < hirSeg.nodeCount; i++) if (hirSeg.kindOf(asNodeId(i)) === HK_CLOSURE) closures.push(asNodeId(i));
    assert.equal(closures.length, 1);
    assert.equal(hirSeg.kindOf(readHeadSliceAt(hirSeg, closures[0], 0)), HK_THIS);
  });

  it("9. captured and mutated parameters are boxed vs a classic for loop not captured by closures keeps unboxed local reads and writes", () => {
    const { work, types, boolTy, numTy, tb, ed } = makeBaseContext("app:src/param-box-and-plain-for.ts");

    const stepFnTy = types.internFunc([{ params: [], returnType: numTy }]);
    const outerFnTy = types.internFunc([{ params: [{ name: "start", type: numTy }], returnType: stepFnTy }]);

    const outerDef = work.addDecl("makeStepper", "makeStepper", DECL_FUNC, outerFnTy);
    const startParam = work.addBind("start", numTy, BIND_PARAM, outerDef);
    const jBind = work.addBind("j", numTy, BIND_LET);

    // an ordinary for (let j = 0; j < 2; j = j + 1) { start = start + j; } not captured by any closure
    const plainFor = tb.forStmt(
      tb.varStmt(VAR_LET, tb.ident(numTy, jBind), ed.litNum(numTy, 0)),
      ed.binary(boolTy, BOP_LT, tb.ident(numTy, jBind), ed.litNum(numTy, 2)),
      tb.assign(numTy, AOP_ASSIGN, tb.ident(numTy, jBind), ed.binary(numTy, BOP_ADD, tb.ident(numTy, jBind), ed.litNum(numTy, 1))),
      ed.block([
        ed.exprStmt(
          tb.assign(
            numTy,
            AOP_ASSIGN,
            tb.ident(numTy, startParam),
            ed.binary(numTy, BOP_ADD, tb.ident(numTy, startParam), tb.ident(numTy, jBind)),
          ),
        ),
      ]),
    );

    const stepArrow = tb.arrowFn(
      stepFnTy,
      asNodeId(0),
      ed.block([
        ed.exprStmt(
          tb.assign(
            numTy,
            AOP_ASSIGN,
            tb.ident(numTy, startParam),
            ed.binary(numTy, BOP_ADD, tb.ident(numTy, startParam), ed.litNum(numTy, 1)),
          ),
        ),
        ed.returnStmt(tb.ident(numTy, startParam)),
      ]),
      [],
    );

    work.setDeclBody(outerDef, ed.block([plainFor, ed.returnStmt(stepArrow)]));
    flushTypes(work, types);

    runT4Desugar(work, types);
    runT6Closures(work, types);

    // the parameter start is captured and mutable -> 1 box; the loop variable j is not captured by a closure -> never boxed, perIterRefreshes === 0
    assert.equal(work.getBind(jBind).kindAndFlags & BIND_FLAG_BOXED, 0);
    assert.notEqual(work.getBind(startParam).kindAndFlags & BIND_FLAG_BOXED, 0);

    const hirSeg = finalizeAndVerifyHir(work);
    assert.equal(countKindAcrossSeg(hirSeg, HK_BOX_NEW), 1);
    assert.ok(countKindAcrossSeg(hirSeg, HK_LOCAL_SET) >= 1, "Unboxed loop variable j must use HK_LOCAL_SET");
  });

  it("10. a local let binding shared across switch case branches is boxed up front and passes STAGE_HIR verification", () => {
    const { work, types, numTy, tb, ed } = makeBaseContext("app:src/switch-shared-box.ts");
    const fnTy = types.internFunc([{ params: [{ name: "tag", type: numTy }], returnType: numTy }]);
    const fnDef = work.addDecl("switchShared", "switchShared", DECL_FUNC, fnTy);
    const tagParam = work.addBind("tag", numTy, BIND_PARAM, fnDef);
    const sharedBind = work.addBind("shared", numTy, BIND_LET);

    const case0 = ed.caseClause(ed.litNum(numTy, 0), [
      ed.letStmt(sharedBind, ed.litNum(numTy, 10), VAR_LET),
      ed.breakStmt(),
    ]);
    const case1 = ed.caseClause(ed.litNum(numTy, 1), [
      ed.exprStmt(tb.assign(numTy, AOP_ASSIGN, tb.ident(numTy, sharedBind), ed.litNum(numTy, 20))),
      ed.returnStmt(tb.ident(numTy, sharedBind)),
    ]);
    const swStmt = ed.switchStmt(tb.ident(numTy, tagParam), [case0, case1]);

    work.setDeclBody(fnDef, ed.block([swStmt, ed.returnStmt(ed.litNum(numTy, 0))]));
    const tdz = tdzLangItems(work, types);
    flushTypes(work, types);

    runT6Closures(work, { types, langItem: tdz.langItem });

    const hirSeg = finalizeAndVerifyHir(work);
    assert.equal(countKindAcrossSeg(hirSeg, HK_BOX_NEW), 1);
    assert.equal(countKindAcrossSeg(hirSeg, HK_BOX_SET), 2);
    // the read and write of case 1 may be in the TDZ (the declaration of case 0 skipped): the read is checked, the write evaluates the right side first and then reads the box once to check for the hole
    assert.equal(countKindAcrossSeg(hirSeg, HK_BOX_GET), 2);
    // both reads go through @lang tdzGet(box, "shared"); the box is born before the switch, in the TDZ: its initial value is @lang tdzHole()
    const checks = langCallsTo(hirSeg, tdz.items.get("tdzGet").ref);
    assert.equal(checks.length, 2);
    for (const c of checks) {
      assert.equal(hirSeg.kindOf(readCallArgAt(hirSeg, c, 0)), HK_BOX_GET);
      assert.equal(hirSeg.strings.get(hirSeg.slotA(readCallArgAt(hirSeg, c, 1))), "shared");
    }
    assert.equal(langCallsTo(hirSeg, tdz.items.get("tdzHole").ref).length, 1);
  });

  it("11. a local accessed before its declaration in the same function (not through a closure): boxed, the TDZ box is created at the start of the root block, reads are checked", () => {
    const { work, types, numTy, tb, ed } = makeBaseContext("app:src/early-in-owner.ts");
    const fnTy = types.internFunc([{ params: [], returnType: numTy }]);
    const fnDef = work.addDecl("early", "early", DECL_FUNC, fnTy);
    const yBind = work.addBind("y", numTy, BIND_CONST);
    const xBind = work.addBind("x", numTy, BIND_CONST);
    const plainBind = work.addBind("plain", numTy, BIND_CONST);
    // { const plain = 1; const y = x; { const x = 2; } return y + plain; }: x is declared in an inner block and read earlier, outside
    const root = ed.block([
      ed.letStmt(plainBind, ed.litNum(numTy, 1), VAR_CONST),
      ed.letStmt(yBind, tb.ident(numTy, xBind), VAR_CONST),
      ed.block([ed.letStmt(xBind, ed.litNum(numTy, 2), VAR_CONST)]),
      ed.returnStmt(ed.binary(numTy, BOP_ADD, tb.ident(numTy, yBind), tb.ident(numTy, plainBind))),
    ]);
    work.setDeclBody(fnDef, root);
    const tdz = tdzLangItems(work, types);
    flushTypes(work, types);

    runT6Closures(work, { types, langItem: tdz.langItem });
    const hirSeg = finalizeAndVerifyHir(work);
    assert.equal(countKindAcrossSeg(hirSeg, HK_BOX_NEW), 1); // only x; plain and y cost nothing
    const body = findDeclByPath(hirSeg, "early").decl.bodyNode;
    const first = readSliceAt(hirSeg, body, 0);
    assert.equal(hirSeg.kindOf(first), HK_LET);
    const boxNew = readLetInit(hirSeg, first);
    assert.equal(hirSeg.kindOf(boxNew), HK_BOX_NEW);
    // A1: replay the actual T6 capture-cell type after the HIR table round trip.
    const table = TypeTable.fromWords(hirSeg.typeWords, s => hirSeg.strings.get(s));
    const cellId = hirSeg.typeOf(boxNew);
    const cell = table.getType(cellId);
    assert.equal(cell.tag, TY_BOX);
    assert.equal(table.getType(cell.inner).tag, TY_UNKNOWN);
    assert.equal(isSubtypeOf(table, cellId, table.internObjectKeyword()), true);
    const hole = asNodeId(hirSeg.slotA(boxNew));
    assert.equal(hirSeg.kindOf(hole), HK_CALL_DIRECT);
    assert.equal(hirSeg.slotA(hole), tdz.items.get("tdzHole").ref);
    const checks = langCallsTo(hirSeg, tdz.items.get("tdzGet").ref);
    assert.equal(checks.length, 1);
    assert.equal(hirSeg.strings.get(hirSeg.slotA(readCallArgAt(hirSeg, checks[0], 1))), "x");
  });

  it("12. a top-level function with @reflect may be called during the first run of user code without static references: globals initialized after the read are checked", () => {
    for (const reflect of [false, true]) {
      const { work, types, numTy, voidTy, tb, ed } = makeBaseContext(`app:src/reflect-${reflect}.ts`);
      const voidFn = types.internFunc([{ params: [], returnType: voidTy }]);
      const numFn = types.internFunc([{ params: [], returnType: numTy }]);
      const effDef = work.addDecl("eff", "eff", DECL_FUNC, voidFn);
      work.addBind("eff", voidFn, BIND_FUNC, effDef);
      work.setDeclBody(effDef, ed.block([]));
      const rDef = work.addDecl("r", "r", DECL_FUNC, numFn, reflect ? DECL_FLAG_REFLECT : 0);
      work.addBind("r", numFn, BIND_FUNC, rDef);
      const gDef = work.addDecl("G", "G", DECL_GLOBAL, numTy);
      const gBind = work.addBind("G", numTy, BIND_CONST, gDef);
      work.setDeclBody(rDef, ed.block([ed.returnStmt(tb.ident(numTy, gBind))]));
      // eff(); const G = 1;
      work.setRoots([ed.exprStmt(ed.callDirect(voidTy, effDef, [])), ed.letStmt(gBind, ed.litNum(numTy, 1), VAR_CONST)]);
      flushTypes(work, types);
      runT6Closures(work, types);
      const hirSeg = finalizeAndVerifyHir(work);
      const body = findDeclByPath(hirSeg, "r").decl.bodyNode;
      const ret = readSliceAt(hirSeg, body, 0);
      const get = asNodeId(hirSeg.slotA(ret));
      assert.equal(hirSeg.kindOf(get), HK_GLOBAL_GET);
      assert.equal((hirSeg.flagsOf(get) & FLAG_TDZ_CHECK) !== 0, reflect, `reflect=${reflect}`);
    }
  });

  it("13. importing another application module (possibly cyclic, entered early): reads checked only for that reason carry FLAG_TDZ_EARLY, ones checked anyway do not", () => {
    const { work, types, numTy, voidTy, tb, ed } = makeBaseContext("app:src/early-flag.ts");
    work.addImport(makeModuleKey("app", "src/other.ts"), "helper", IMP_FUNC, types.internFunc([{ params: [], returnType: voidTy }]));
    const numFn = types.internFunc([{ params: [], returnType: numTy }]);
    const gDef = work.addDecl("G", "G", DECL_GLOBAL, numTy);
    const gBind = work.addBind("G", numTy, BIND_CONST, gDef);
    // late(): G is referenced only after G is initialized; early(): G is called before G's declaration
    const mk = (name) => {
      const def = work.addDecl(name, name, DECL_FUNC, numFn);
      work.addBind(name, numFn, BIND_FUNC, def);
      work.setDeclBody(def, ed.block([ed.returnStmt(tb.ident(numTy, gBind))]));
      return def;
    };
    const earlyDef = mk("early");
    const lateDef = mk("late");
    work.setRoots([
      ed.exprStmt(ed.callDirect(numTy, earlyDef, [])),
      ed.letStmt(gBind, ed.litNum(numTy, 1), VAR_CONST),
      ed.exprStmt(ed.callDirect(numTy, lateDef, [])),
    ]);
    flushTypes(work, types);
    runT6Closures(work, types);
    const hirSeg = finalizeAndVerifyHir(work);
    const flagsOf = (name) => {
      const ret = readSliceAt(hirSeg, findDeclByPath(hirSeg, name).decl.bodyNode, 0);
      return hirSeg.flagsOf(asNodeId(hirSeg.slotA(ret))) & (FLAG_TDZ_CHECK | FLAG_TDZ_EARLY);
    };
    assert.equal(flagsOf("late"), FLAG_TDZ_CHECK | FLAG_TDZ_EARLY);
    assert.equal(flagsOf("early"), FLAG_TDZ_CHECK);
  });

  it("boxes a deferred read-only capture even when the closure follows the declaration", () => {
    const { work, types, numTy, tb, ed } = makeBaseContext("app:src/readonly.ts");
    const inner = types.internFunc([{ params: [], returnType: numTy }]);
    const outer = types.internFunc([{ params: [], returnType: inner }]);
    const def = work.addDecl("outer", "outer", DECL_FUNC, outer);
    const bind = work.addBind("n", numTy, BIND_LET);
    work.setDeclBody(def, ed.block([
      ed.letStmt(bind, asExprId(NO_NODE), VAR_LET),
      ed.returnStmt(tb.arrowFn(inner, asNodeId(0), tb.ident(numTy, bind), [])),
    ]));
    const tdz = tdzLangItems(work, types);
    flushTypes(work, types);
    runT6Closures(work, { types, langItem: tdz.langItem });
    const hir = finalizeAndVerifyHir(work);
    assert.equal(countKindAcrossSeg(hir, HK_BOX_NEW), 1);
    for (const name of ["tdzHole", "tdzGet"]) assert.equal(langCallsTo(hir, tdz.items.get(name).ref).length, 1);
  });

  it("keeps an unflagged, unassigned top-level numeric binding out of SSA", () => {
    const { work, types, numTy, tb, ed } = makeBaseContext("app:src/deferred.ts");
    const def = work.addDecl("n", "n", DECL_GLOBAL, numTy);
    const bind = work.addBind("n", numTy, BIND_LET, def);
    work.setRoots([ed.letStmt(bind, asExprId(NO_NODE), VAR_LET), ed.exprStmt(tb.ident(numTy, bind))]);
    flushTypes(work, types);
    runT6Closures(work, types);
    const hir = finalizeAndVerifyHir(work);
    const read = asNodeId(hir.slotA(hir.roots[1]));
    assert.equal(hir.kindOf(read), HK_GLOBAL_GET);
    assert.equal(hir.flagsOf(read) & (FLAG_TDZ_CHECK | FLAG_TDZ_EARLY), FLAG_TDZ_CHECK);
  });

  it("14. a module global with BIND_FLAG_TDZ (let x!: T): stays a global slot, reads carry FLAG_TDZ_CHECK without EARLY, writes are not checked", () => {
    const { work, types, numTy, tb, ed } = makeBaseContext("app:src/definite-unassigned.ts");
    const numFn = types.internFunc([{ params: [], returnType: numTy }]);
    const boxDef = work.addDecl("box", "box", DECL_GLOBAL, numTy);
    const boxBind = work.addBind("box", numTy, BIND_LET | BIND_FLAG_TDZ, boxDef);
    const handleDef = work.addDecl("handle", "handle", DECL_GLOBAL, numTy);
    const handleBind = work.addBind("handle", numTy, BIND_LET | BIND_FLAG_TDZ, handleDef);
    const rdDef = work.addDecl("readBox", "readBox", DECL_FUNC, numFn);
    work.addBind("readBox", numFn, BIND_FUNC, rdDef);
    work.setDeclBody(rdDef, ed.block([ed.returnStmt(tb.ident(numTy, boxBind))]));
    // let box!: number; let handle!: number; handle; box = 1; handle = 2; handle;
    work.setRoots([
      ed.letStmt(boxBind, asExprId(NO_NODE), VAR_LET),
      ed.letStmt(handleBind, asExprId(NO_NODE), VAR_LET),
      ed.exprStmt(tb.ident(numTy, handleBind)),
      ed.exprStmt(tb.assign(numTy, AOP_ASSIGN, tb.ident(numTy, boxBind), ed.litNum(numTy, 1))),
      ed.exprStmt(tb.assign(numTy, AOP_ASSIGN, tb.ident(numTy, handleBind), ed.litNum(numTy, 2))),
      ed.exprStmt(tb.ident(numTy, handleBind)),
    ]);
    flushTypes(work, types);
    runT6Closures(work, types);
    const hirSeg = finalizeAndVerifyHir(work);
    const fnRet = readSliceAt(hirSeg, findDeclByPath(hirSeg, "readBox").decl.bodyNode, 0);
    const fnGet = asNodeId(hirSeg.slotA(fnRet));
    assert.equal(hirSeg.kindOf(fnGet), HK_GLOBAL_GET);
    assert.equal(hirSeg.flagsOf(fnGet) & (FLAG_TDZ_CHECK | FLAG_TDZ_EARLY), FLAG_TDZ_CHECK);
    // Top-level-only `handle!: number` stays global with checked reads and unchecked writes.
    const rootExpr = (i) => asNodeId(hirSeg.slotA(hirSeg.roots[i]));
    const firstRead = rootExpr(2);
    const boxWrite = rootExpr(3);
    const handleWrite = rootExpr(4);
    const secondRead = rootExpr(5);
    assert.equal(hirSeg.kindOf(firstRead), HK_GLOBAL_GET);
    assert.equal(hirSeg.flagsOf(firstRead) & (FLAG_TDZ_CHECK | FLAG_TDZ_EARLY), FLAG_TDZ_CHECK);
    assert.equal(hirSeg.kindOf(boxWrite), HK_GLOBAL_SET);
    assert.equal(hirSeg.flagsOf(boxWrite) & (FLAG_TDZ_CHECK | FLAG_TDZ_EARLY), 0);
    assert.equal(hirSeg.kindOf(handleWrite), HK_GLOBAL_SET);
    assert.equal(hirSeg.flagsOf(handleWrite) & (FLAG_TDZ_CHECK | FLAG_TDZ_EARLY), 0);
    assert.equal(hirSeg.kindOf(secondRead), HK_GLOBAL_GET);
    assert.equal(hirSeg.flagsOf(secondRead) & (FLAG_TDZ_CHECK | FLAG_TDZ_EARLY), FLAG_TDZ_CHECK);
  });

  it("new C() on a TDZ-checked HK_GLOBAL_GET preserves FLAG_TDZ_CHECK onto HK_NEW_DIRECT and emits readyCheck in t6-classes", async () => {
    const { runT5Bind } = await import("../src/fe/passes/t5/t5-calls.ts");
    const { runT6Classes } = await import("../src/fe/passes/t6/t6-classes.ts");
    const { assembleProgramIndex } = await import("../src/fe/assemble/program.ts");

    const { work, types, voidTy, tb, ed } = makeBaseContext("app:src/new-tdz.ts");
    const clsTy = types.internClass(makeDefKey("app:src/new-tdz.ts", "C"), []);
    const clsRef = work.addDecl("C", "C", DECL_CLASS, clsTy);
    work.addBind("C", clsTy, BIND_CLASS, clsRef);
    const fnTy = types.internFunc([{ params: [], returnType: clsTy }]);
    const makeRef = work.addDecl("make", "make", DECL_FUNC, fnTy);
    work.addBind("make", fnTy, BIND_FUNC, makeRef);
    const checkedCallee = ed.globalGet(clsTy, clsRef, FLAG_TDZ_CHECK);
    work.setDeclBody(makeRef, ed.block([ed.returnStmt(tb.newExpr(clsTy, checkedCallee, []))]));
    const clsNode = emitHeadSlice(work, TK_CLASS_DECL, voidTy, clsRef, [NO_NODE]);
    work.setRoots([clsNode, ed.exprStmt(ed.callDirect(voidTy, makeRef, []))]);
    flushTypes(work, types);

    const prog = assembleProgramIndex(new Map([[work.moduleKey, work]]));
    runT5Bind(work, types, prog);
    let sawFlaggedNew = false;
    for (let i = 1; i < work.nodeCount; i++) {
      const id = asNodeId(i);
      if (work.kindOf(id) === HK_NEW_DIRECT && (work.flagsOf(id) & FLAG_TDZ_CHECK) !== 0) sawFlaggedNew = true;
    }
    assert.equal(sawFlaggedNew, true, "t5 must preserve FLAG_TDZ_CHECK on HK_NEW_DIRECT");

    runT6Classes(work, { types, program: prog });
    runT6Closures(work, types);
    const hir = finalizeAndVerifyHir(work);
    const readyDecl = findDeclByPath(hir, "@declared.C");
    assert.ok(readyDecl !== undefined, "t6-classes must declare @declared.C ready slot");
    const makeBody = findDeclByPath(hir, "make").decl.bodyNode;
    const retStmt = readSliceAt(hir, makeBody, 0);
    const retArg = asNodeId(hir.slotA(retStmt));
    assert.equal(hir.kindOf(retArg), HK_BLOCK_EXPR, "HK_NEW_DIRECT with FLAG_TDZ_CHECK must wrap in readyCheck blockExpr");
  });

  it("in-tree expression-bodied arrow with parameterInit is not re-analyzed as earlyInOwner TDZ boxes", () => {
    const { work, types, numTy, tb, ed } = makeBaseContext("app:src/arrow-param-init.ts");
    const pairTy = types.internTuple([{ kind: 0, type: numTy }, { kind: 0, type: numTy }], true);
    const fnTy = types.internFunc([{ params: [{ name: "p", type: pairTy }], returnType: numTy }]);
    const kBind = work.addBind("k", numTy, BIND_LET);
    const vBind = work.addBind("v", numTy, BIND_LET);
    const pat = tb.patArray([tb.patElem(tb.ident(numTy, kBind)), tb.patElem(tb.ident(numTy, vBind))], pairTy);
    const arrow = tb.arrowFn(
      fnTy,
      asNodeId(0),
      ed.binary(numTy, BOP_ADD, tb.ident(numTy, kBind), tb.ident(numTy, vBind)),
      [pat],
    );
    const fBind = work.addBind("f", fnTy, BIND_CONST);
    work.setRoots([ed.letStmt(fBind, arrow, VAR_CONST)]);
    flushTypes(work, types);

    runT4Desugar(work, types);
    runT6Closures(work, types);
    const hir = finalizeAndVerifyHir(work);
    for (let i = 1; i < hir.nodeCount; i++) {
      const k = hir.kindOf(asNodeId(i));
      assert.notEqual(k, HK_BOX_NEW, "destructured arrow parameter bindings must not be spuriously TDZ-boxed");
    }
  });
});
