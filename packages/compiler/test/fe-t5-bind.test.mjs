import { extractVoidSideEffectExprInSeg, isStaticNullOrUndefInSeg } from "../src/fe/passes/t5/t5-segutil.ts";
import { tirFixture } from "./fixtures/hir.mjs";
import { ownerOf } from "./support/decl-owner.mjs";
import { VARIANCE_INVARIANT, declareVariance } from "./support/decl-variance.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  NO_EXPANSION,
  NO_NODE,
  NO_TYPE,
  asBindingId,
  asDefRef,
  asExpansionId,
  asExprId,
  asNodeId,
  asStrId,
  makeDefKey,
  makeModuleKey,
} from "../src/hir/ids.ts";
import {
  AOP_ASSIGN,
  BOP_IN,
  BOP_INSTANCEOF,
  CONV_CHECK,
  CONV_COERCE,
  CONV_WIDEN,
  FLAG_CALL_SPREAD,
  FLAG_CALL_THIS,
  HK_ARRAY_LIT,
  HK_BINARY,
  HK_BLOCK,
  HK_BLOCK_EXPR,
  HK_BOX_NEW,
  HK_CALL_CLOSURE,
  HK_CALL_DIRECT,
  HK_CALL_METHOD,
  HK_CALL_SUPER,
  HK_CAPTURE_GET,
  HK_CLOSURE,
  HK_CONVERT,
  HK_ELEM,
  HK_EXPR_STMT,
  HK_GLOBAL_GET,
  HK_IF,
  HK_INTRINSIC,
  HK_LET,
  HK_LIT_NULL,
  HK_LIT_NUM,
  HK_LIT_STR,
  HK_LIT_UNDEF,
  HK_LOCAL_GET,
  HK_NEW_DIRECT,
  HK_OBJECT_LIT,
  HK_OBJ_PROP,
  HK_PROP,
  HK_PROP_SET,
  HK_SUPER_CTOR,
  HK_THIS,
  HK_TUPLE_LIT,
  NK_NONE,
  TK_ARROW_FN,
  TK_ASSIGN,
  TK_CLASS_DECL,
  TK_CLASS_EXPR,
  TK_FN_EXPR,
  TK_FUNC_DECL,
  TK_IDENT,
  TK_NEW,
  TK_OBJ_SHORTHAND,
  UOP_VOID,
  VAR_CONST,
  VAR_LET,
  schemaOf,
} from "../src/hir/schema.ts";
import {
  BIND_CLASS,
  BIND_CONST,
  BIND_FUNC,
  BIND_IMPORT,
  BIND_LET,
  BIND_PARAM,
  DECL_CLASS,
  DECL_CTOR,
  DECL_FUNC,
  DECL_GETTER,
  DECL_GLOBAL,
  DECL_METHOD,
  DECL_SETTER,
  EXP_TYPE_ONLY,
  IMP_CLASS,
  IMP_FUNC,
  IMP_NAMESPACE,
  IMP_VALUE,
  WorkSeg,
  defRefIndex,
  makeLocalDefRef,
  DECL_FIELD,
  DECL_FLAG_HASH_PRIVATE,
  DECL_FLAG_STATIC,
  DECL_IFACE,
} from "../src/hir/tree/segment.ts";
import {
  createHirEditor,
  createTirBuilder,
  emitHeadSlice,
  forEachChild,
  mapChildrenInPlace,
  readBinaryLeft,
  readBinaryOp,
  readBinaryRight,
  readCallArgAt,
  readCallArgCount,
  readCallRecvMember,
  readConvertExpr,
  readConvertKind,
  readElemIndex,
  readElemObject,
  readGlobalGetDef,
  readHeadSliceAt,
  readHeadSliceLen,
  readLetBinding,
  readLetInit,
  readLitNum,
  readLitStr,
  readPropNameId,
  readPropObject,
  readPropSetNameId,
  readPropSetObject,
  readPropSetValue,
  readSliceAt,
  readSliceLen,
} from "../src/hir/tree/ops.ts";

const readBlockExprStmtsLen = (seg, id) => readHeadSliceLen(seg, id);
const readBlockExprStmtsAt = (seg, id, i) => readHeadSliceAt(seg, id, i);
const readBlockExprValue = (seg, id) => asExprId(seg.slotA(id));
const readCallClosureCallee = (seg, id) => asExprId(seg.slotA(id));
const readCallDirectDef = (seg, id) => asDefRef(seg.slotA(id));
const readCallRecvReceiver = (seg, id) => asExprId(seg.slotA(id));
const readNewDirectClassDef = (seg, id) => asDefRef(seg.slotA(id));
const readObjPropNameId = (seg, id) => asStrId(seg.slotB(id));
const readObjPropValue = (seg, id) => asExprId(seg.slotA(id));
import { LIT_NUMBER, LIT_STRING, MEM_METHOD, MEM_OPTIONAL, TUP_REQ, TypeTable } from "../src/hir/types/types.ts";
import { compactWorkSeg } from "../src/hir/wire/wire.ts";
import { verifyHirSeg } from "../src/hir/verify/verify.ts";
import { DECL_SUPER, assembleProgramIndex } from "../src/fe/assemble/program.ts";
import { STDLIB_INTRINSIC_TABLE, lookupIntrinsicBind, typedArrayAccessLang } from "../src/fe/passes/t5/t5-libbind.ts";
import { T5_ELIMINATED_KINDS, runT5Bind as runT5BindReal } from "../src/fe/passes/t5/t5-calls.ts";
import { makeLangCall } from "../src/fe/passes/t5/t5-lang.ts";

// std language items (in production given by worker-entry from StdIndex): the test imports each as "test:std#<name>" and assertions recognize calls by it (the frontend
// calls language items directly, with no primitive in between)
const TEST_STD = "test:std";
// each language item carries the same function type as std (makeLangCall reports an ICE for an untyped one): those returning unknown in std (__rt_getProperty(o, key):
// unknown etc., packages/std/src/values/object.ts) still return unknown, the rest, whose results need no narrowing, void
const UNKNOWN_RESULT_LANG = new Set(["getProperty", "getElement", "setProperty", "setElement", "tdzHole", "tdzGet", "moduleNamespace", "typedArraySet"]);
const langItemType = (types, name) => types.internFunc([{
  params: [{ name: "args", type: types.internArray(types.internUnknown(), false), optional: false, rest: true }],
  returnType: UNKNOWN_RESULT_LANG.has(name) ? types.internUnknown() : types.internVoid(),
}]);
const testLangItem = (work, types, name) => {
  const type = langItemType(types, name);
  return { ref: work.addImport(TEST_STD, name, IMP_FUNC, type), type };
};
// lib files (ProjectSpec.libFileSet in production): builtin primitives are looked up by canonical lib path, independent of which .d.ts shard declares them
const TEST_LIB_FILES = new Set(["es5", "es2015.core", "es2015.reflect", "es2015.promise", "es2015.collection"].map((n) => makeModuleKey("std", `lib/lib.${n}.d.ts`)));
import { runT3Normalize } from "../src/fe/passes/t3-normalize.ts";
import { runT4Desugar } from "../src/fe/passes/t4/t4-loops.ts";
const runT5Bind = (work, tt, program, opts = {}) => {
  runT3Normalize(work, { types: tt });
  runT4Desugar(work, tt, { langItem: testLangItem });
  return runT5BindReal(work, tt, program, { langItem: testLangItem, libFiles: TEST_LIB_FILES, ...opts });
};
/** The target of HK_CALL_DIRECT / HK_NEW_DIRECT is the language item `name` */
const langOf = (seg, id) => {
  const key = seg.resolveDefKey(seg.slotA(id));
  return key.startsWith(`${TEST_STD}#`) ? key.slice(TEST_STD.length + 1) : undefined;
};
const langCalls = (seg, name) => collectReachableNodesByKind(seg, HK_CALL_DIRECT).filter((n) => langOf(seg, n) === name);
import { runT6Closures } from "../src/fe/passes/t6/t6-closures.ts";

// ---- shared helpers: assert all 9 target node kinds are gone, plus a minimal t6 mock close and verifyHirSeg check ----

function assertT5Eliminated(seg) {
  const eliminatedSet = new Set(T5_ELIMINATED_KINDS);
  assert.equal(eliminatedSet.size, 9, "T5_ELIMINATED_KINDS must contain all 9 target TIR kinds");

  for (let i = 1; i < seg.nodeCount; i++) {
    const id = asNodeId(i);
    const k = seg.kindOf(id);
    if (k === NK_NONE) continue;
    assert.equal(
      eliminatedSet.has(k),
      false,
      `Expected t5 target kind ${schemaOf(k).name} at node #${i} to be 100% eliminated`,
    );
  }
}

function collectReachableNodesByKind(seg, targetKind) {
  const visited = new Set();
  const matches = [];

  function walk(id) {
    if (id === NO_NODE || visited.has(id)) return;
    visited.add(id);
    if (seg.kindOf(id) === targetKind) matches.push(id);
    forEachChild(seg, id, walk);
  }

  for (let i = 0; i < seg.rootCount(); i++) walk(seg.rootAt(i));
  for (let d = 0; d < seg.declCount; d++) walk(seg.getDecl(d).bodyNode);
  return matches;
}

/**
 * Only mocks the typing the downstream t6 does (TK_IDENT / plain TK_ASSIGN / closure expressions / class shells / dynamic TK_NEW),
 * touching no node t5 owns, then calls the real compactWorkSeg(work, "hir") + verifyHirSeg(hirSeg).
 */
function finalizeMockT6AndVerifyHir(work, typeTable) {
  assertT5Eliminated(work);
  work.setTypeWords(typeTable.toWords(work.strings));
  const ed = createHirEditor(work);

  function lowerT6Only(id) {
    if (id === NO_NODE) return NO_NODE;
    const k = work.kindOf(id);
    if (k === NK_NONE) return id;

    if (k === TK_IDENT) {
      const bind = asBindingId(work.slotA(id));
      const ty = work.typeOf(id) !== NO_TYPE ? work.typeOf(id) : work.getBind(bind).typeId;
      const rep = work.withOrigin(id, () => ed.localGet(ty, bind));
      work.freeNode(id);
      return rep;
    }

    if (k === TK_OBJ_SHORTHAND) {
      const val = asExprId(lowerT6Only(asNodeId(work.slotA(id))));
      const key = asStrId(work.slotB(id));
      const ty = work.typeOf(id);
      const rep = work.withOrigin(id, () => ed.objProp(key, val, ty));
      work.freeNode(id);
      return rep;
    }

    if (k === TK_ASSIGN) {
      const ty = work.typeOf(id);
      const lhs = asNodeId(work.slotA(id));
      const rhs = asExprId(lowerT6Only(asNodeId(work.slotB(id))));
      const lk = work.kindOf(lhs);
      let rep;
      if (lk === TK_IDENT) {
        const bind = asBindingId(work.slotA(lhs));
        work.freeNode(lhs);
        rep = work.withOrigin(id, () => ed.localSet(ty, bind, rhs));
      } else if (lk === HK_PROP) {
        const obj = asExprId(lowerT6Only(asNodeId(work.slotA(lhs))));
        const propStr = asStrId(work.slotB(lhs));
        work.freeNode(lhs);
        rep = work.withOrigin(id, () => ed.propSet(ty, obj, propStr, rhs));
      } else if (lk === HK_ELEM) {
        const obj = asExprId(lowerT6Only(asNodeId(work.slotA(lhs))));
        const idx = asExprId(lowerT6Only(asNodeId(work.slotB(lhs))));
        work.freeNode(lhs);
        rep = work.withOrigin(id, () => ed.elemSet(ty, obj, idx, rhs));
      } else {
        throw new Error(`Unexpected lhs kind in mock t6: ${schemaOf(lk).name}`);
      }
      work.freeNode(id);
      return rep;
    }

    if (k === TK_NEW) {
      // dynamic constructor new Ctor(...args): t6 turns it into a closure factory call
      const ty = work.typeOf(id);
      const callee = asExprId(lowerT6Only(asNodeId(work.slotA(id))));
      const argc = readCallArgCount(work, id);
      const args = [];
      for (let i = 0; i < argc; i++) args.push(asExprId(lowerT6Only(readCallArgAt(work, id, i))));
      const rep = work.withOrigin(id, () => ed.callClosure(ty, callee, args));
      work.freeNode(id);
      return rep;
    }

    if (k === TK_ARROW_FN || k === TK_FN_EXPR || k === TK_FUNC_DECL) {
      const ty = work.typeOf(id) !== NO_TYPE ? work.typeOf(id) : typeTable.internUnknown();
      let funcDef = asDefRef(work.slotA(id));
      const body = lowerT6Only(readHeadSliceAt(work, id, 0));
      if ((funcDef ?? 0) === 0) {
        const fnBody = work.kindOf(body) === HK_BLOCK ? body : ed.block([ed.returnStmt(asExprId(body))]);
        funcDef = work.addDecl("$anonFn", "$anonFn", DECL_FUNC, ty, 0, fnBody);
      } else {
        work.setDeclBody(funcDef, body);
      }
      work.freeNode(id);
      return k === TK_FUNC_DECL ? ed.block([]) : ed.closure(ty, funcDef, []);
    }

    if (k === TK_CLASS_DECL || k === TK_CLASS_EXPR) {
      const len = readHeadSliceLen(work, id);
      for (let i = 0; i < len; i++) {
        const c = readHeadSliceAt(work, id, i);
        if (c !== NO_NODE) lowerT6Only(c);
      }
      const ty = work.typeOf(id) !== NO_TYPE ? work.typeOf(id) : typeTable.internUnknown();
      const clsRef = asDefRef(work.slotA(id));
      work.freeNode(id);
      return k === TK_CLASS_DECL ? ed.block([]) : ed.globalGet(ty, clsRef);
    }

    mapChildrenInPlace(work, id, lowerT6Only);
    return id;
  }

  const nextRoots = [];
  for (let i = 0; i < work.rootCount(); i++) nextRoots.push(lowerT6Only(work.rootAt(i)));
  work.setRoots(nextRoots);

  for (let d = 0; d < work.declCount; d++) {
    const decl = work.getDecl(d);
    if (decl.bodyNode !== NO_NODE) {
      work.setDeclBody(makeLocalDefRef(d), lowerT6Only(decl.bodyNode));
    }
  }

  work.setTypeWords(typeTable.toWords(work.strings));
  const hirSeg = compactWorkSeg(work, "hir");
  const ver = verifyHirSeg(hirSeg);
  assert.equal(ver.ok, true, `verifyHirSeg reported errors: ${JSON.stringify(ver.diagnostics)}`);
  assert.deepEqual(ver.diagnostics, []);
  return hirSeg;
}

function makeSimpleModule(pkg = "app", relPath = "main.ts") {
  const modKey = makeModuleKey(pkg, relPath);
  const { work, tt } = tirFixture(modKey);
  const ed = createHirEditor(work);
  const tb = createTirBuilder(work);
  return { modKey, work, tt, ed, tb };
}

// ============================================================================
// unit test suite
// ============================================================================

describe("fe/passes/t5-bind — STDLIB_INTRINSIC_TABLE & DefKey structured lookup", () => {
  it("resolves stdlib DefKeys (including re-export chains) and never guesses user symbols by name", () => {
    assert.equal(STDLIB_INTRINSIC_TABLE.size > 20, true);
    // A library declaration and a same-named user declaration both use ordinary std binding for arithmetic.
    const otherLib = makeModuleKey("std", "lib/lib.es2099.extra.d.ts");
    assert.equal(lookupIntrinsicBind(makeDefKey(otherLib, "Math.imul"), undefined, { libModules: new Set([otherLib]) }), undefined);
    assert.equal(lookupIntrinsicBind(makeDefKey(otherLib, "Math.imul"), undefined, { libModules: new Set() }), undefined);

    // canonical declaration keys of the real checker: Math members are in lib/lib.es2015.core.d.ts, Uint8Array in lib/lib.es5.d.ts
    const stdMod = makeModuleKey("std", "lib/lib.es2015.core.d.ts");
    const { work: stdSeg, tt: stdTt, num: numTy } = tirFixture(stdMod);
    const fnTy = stdTt.internFunc([{ params: [{ name: "a", type: numTy, optional: false, rest: false }, { name: "b", type: numTy, optional: false, rest: false }], returnType: numTy }]);
    const mathIfaceTy = stdTt.internIface(makeDefKey(stdMod, "Math"), []);
    const stdMathRef = stdSeg.addDecl("Math", "Math", DECL_GLOBAL, mathIfaceTy, 0, NO_NODE);
    const stdImulRef = stdSeg.addDecl("Math.imul", "imul", DECL_METHOD, fnTy, 0, NO_NODE);
    stdSeg.addExport("Math", stdMathRef);
    stdSeg.addExport("imul", stdImulRef);
    stdSeg.setTypeWords(stdTt.toWords(stdSeg.strings));
    const es5Mod = makeModuleKey("std", "lib/lib.es5.d.ts");
    const es5Seg = WorkSeg.createEmpty(es5Mod);
    const es5Tt = new TypeTable();
    const u8ClsTy = es5Tt.internClass(makeDefKey(es5Mod, "Uint8Array"), []);
    const stdU8Ref = es5Seg.addDecl("Uint8Array", "Uint8Array", DECL_CLASS, u8ClsTy, 0, NO_NODE);
    es5Seg.addExport("Uint8Array", stdU8Ref);
    es5Seg.setTypeWords(es5Tt.toWords(es5Seg.strings));

    // the re-export facade module re-exports Math
    const facadeMod = makeModuleKey("pkg", "reexport.ts");
    const facadeSeg = WorkSeg.createEmpty(facadeMod);
    const facadeTt = new TypeTable();
    const impImul = facadeSeg.addImport(stdMod, "imul", IMP_FUNC, fnTy);
    facadeSeg.addExport("myImul", impImul, stdMod);
    facadeSeg.setTypeWords(facadeTt.toWords(facadeSeg.strings));

    // the user module defines same-named classes `class Uint8Array` and `class Math { static imul() }`
    const { modKey, work, tt, ed, tb } = makeSimpleModule("app", "user.ts");
    const nTy = tt.internNumber();
    const userU8Def = makeDefKey(modKey, "Uint8Array");
    const userU8Ty = tt.internClass(userU8Def, []);
    const userMathDef = makeDefKey(modKey, "Math");
    const userMathTy = tt.internClass(userMathDef, []);
    const userImulSig = tt.internFunc([{ params: [{ name: "x", type: nTy, optional: false, rest: false }, { name: "y", type: nTy, optional: false, rest: false }], returnType: nTy }]);

    work.addDecl("Uint8Array", "Uint8Array", DECL_CLASS, userU8Ty, 0, NO_NODE);
    const userMathRef = work.addDecl("Math", "Math", DECL_CLASS, userMathTy, 0, NO_NODE);
    const userImulBody = ed.block([ed.returnStmt(ed.litNum(nTy, 0))]);
    const userImulRef = work.addDecl("Math.imul", "imul", DECL_METHOD, userImulSig, DECL_FLAG_STATIC, userImulBody, ownerOf(work, "Math"));

    // a real stdlib Uint8Array instance against an instance of the user's Uint8Array class
    const realStdU8Ty = tt.internClass(makeDefKey(es5Mod, "Uint8Array"), []);
    const realBufBind = work.addBind("realBuf", realStdU8Ty, BIND_PARAM);
    const fakeBufBind = work.addBind("fakeBuf", userU8Ty, BIND_PARAM);
    const userMathBind = work.addBind("Math", userMathTy, BIND_CLASS, userMathRef);

    // 1) realBuf[0] -> INTR_TYPED_ARRAY_GET; fakeBuf[0] stays a plain HK_ELEM (never judged by name)
    const readReal = ed.elem(nTy, tb.ident(realStdU8Ty, realBufBind), ed.litNum(nTy, 0));
    const readFake = ed.elem(nTy, tb.ident(userU8Ty, fakeBufBind), ed.litNum(nTy, 0));
    // 2) the user's Math.imul(3, 4) -> HK_CALL_DIRECT(userImulRef), never taken for INTR_MATH_IMUL
    const callUserImul = tb.call(
      nTy,
      ed.prop(userImulSig, tb.ident(userMathTy, userMathBind), work.internStr("imul")),
      [ed.litNum(nTy, 3), ed.litNum(nTy, 4)],
    );

    work.setRoots([
      ed.exprStmt(readReal),
      ed.exprStmt(readFake),
      ed.exprStmt(callUserImul),
    ]);
    work.setTypeWords(tt.toWords(work.strings));

    const buf = makeSimpleModule("std", "src/binary/buffer.ts");
    const implDef = makeDefKey(buf.modKey, "Uint8Array");
    buf.work.addDecl("Uint8Array", "Uint8Array", DECL_CLASS, buf.tt.internClass(implDef, []), 0, NO_NODE);
    buf.work.setTypeWords(buf.tt.toWords(buf.work.strings));
    const program = assembleProgramIndex([stdSeg, es5Seg, facadeSeg, buf.work, work], {
      libClassImpls: new Map([[makeDefKey(es5Mod, "Uint8Array"), implDef]]),
    });
    // the re-export chain is found by public name
    const reexportLookup = lookupIntrinsicBind(program.decls.publicKey(makeDefKey(facadeMod, "myImul")), program.decls, { libModules: TEST_LIB_FILES });
    assert.equal(program.decls.publicKey(makeDefKey(facadeMod, "myImul")), makeDefKey(stdMod, "Math.imul"));
    assert.equal(reexportLookup, undefined);

    runT5Bind(work, tt, program);

    assert.equal(collectReachableNodesByKind(work, HK_INTRINSIC).length, 0);
    assert.equal(langCalls(work, "taGetU8").length, 1);

    const remainingElems = collectReachableNodesByKind(work, HK_ELEM);
    assert.equal(remainingElems.length, 1, "User-defined class named Uint8Array must keep HK_ELEM");

    const directCalls = collectReachableNodesByKind(work, HK_CALL_DIRECT).filter((n) => langOf(work, n) === undefined);
    assert.equal(directCalls.length, 1);
    assert.equal(readCallDirectDef(work, work.at(directCalls[0], HK_CALL_DIRECT)), userImulRef);

    finalizeMockT6AndVerifyHir(work, tt);
  });
});

describe("fe/passes/t5-bind — 1. TK_REGEX + provenance", () => {
  it("reports an invalid constant pattern as the front-end diagnostic TSS1037 at the literal", () => {
    const { work, tt, tb, ed } = makeSimpleModule("app", "regex_bad.ts");
    const rxTy = tt.internClass(makeDefKey(makeModuleKey("std", "lib/lib.es5.d.ts"), "RegExp"), []);
    const rxNode = work.withPosOrigin(77, NO_NODE, () => tb.regex(rxTy, work.internStr("a(b"), work.internStr("")));
    work.setRoots([ed.exprStmt(rxNode)]);
    work.setTypeWords(tt.toWords(work.strings));
    const stats = runT5Bind(work, tt, assembleProgramIndex([work]));
    assert.equal(stats.diagnostics.length, 1);
    assert.equal(stats.diagnostics[0].code, "TSS1037");
    assert.equal(stats.diagnostics[0].pos, 77);
    assert.match(stats.diagnostics[0].message, /^Invalid regular expression: \/a\(b\/: /);
  });

  it("runs the host validator on unmodified text and maps its SyntaxError to TSS1037", () => {
    const { work, tt, tb, ed } = makeSimpleModule("app", "regex_host.ts");
    const rxTy = tt.internClass(makeDefKey(makeModuleKey("std", "lib/lib.es5.d.ts"), "RegExp"), []);
    const rx = work.withPosOrigin(81, NO_NODE, () => tb.regex(rxTy, work.internStr("ok"), work.internStr("ig")));
    work.setRoots([ed.exprStmt(rx)]);
    work.setTypeWords(tt.toWords(work.strings));
    const stats = runT5Bind(work, tt, assembleProgramIndex([work]), {
      validateRegExp(pattern, flags) {
        assert.deepEqual([pattern, flags], ["ok", "ig"]);
        throw new SyntaxError("host rejected pattern");
      },
    });
    assert.deepEqual(stats.diagnostics, [{ code: "TSS1037", message: "host rejected pattern", pos: 81 }]);
  });

  it("compiles TK_REGEX into a @lang regexFromPattern call keeping pos / origin / ExpansionId (tagged templates are ordinary calls after t4, fe-t4-template.test.mjs)", () => {
    const { work, tt, ed, tb } = makeSimpleModule("app", "regex.ts");
    const rxTy = tt.internClass(makeDefKey(makeModuleKey("std", "lib/lib.es5.d.ts"), "RegExp"), []);
    const regexPos = 120;
    const macroExp = asExpansionId(7);
    const rxNode = work.withPosOrigin(regexPos, NO_NODE, () =>
      work.withExpansion(macroExp, () =>
        tb.regex(rxTy, work.internStr("^[a-z]+$"), work.internStr("gi")),
      ),
    );
    const expectedRxOrigin = rxNode;
    work.setRoots([ed.exprStmt(rxNode)]);
    work.setTypeWords(tt.toWords(work.strings));
    const program = assembleProgramIndex([work]);

    const stats = runT5Bind(work, tt, program);
    assert.deepEqual(stats.diagnostics, []);

    // TK_REGEX -> HK_CALL_DIRECT(@lang regexFromPattern, [pattern, flags]) (built by t5), keeping pos / origin / ExpansionId
    const stmt0Expr = asExprId(work.slotA(work.rootAt(0)));
    assert.equal(work.kindOf(stmt0Expr), HK_CALL_DIRECT);
    assert.equal(langOf(work, stmt0Expr), "regexFromPattern");
    assert.equal(work.posOf(stmt0Expr), regexPos);
    assert.equal(work.originOf(stmt0Expr), expectedRxOrigin);
    assert.equal(work.expansionOf(stmt0Expr), macroExp);
    assert.deepEqual([0, 1].map((i) => readLitStr(work, work.at(readCallArgAt(work, stmt0Expr, i), HK_LIT_STR))),
      ["^[a-z]+$", "gi"]);

    finalizeMockT6AndVerifyHir(work, tt);
  });
});

describe("fe/passes/t5-bind — 3. TK_PRIVATE_NAME (#x field read/write, getter/setter, method, #x in o)", () => {
  it("lowers private field read/write to qualified HK_PROP/HK_PROP_SET, private methods/accessors to HK_CALL_DIRECT, and #x in obj to BOP_INSTANCEOF", () => {
    const { modKey, work, tt, ed, tb } = makeSimpleModule("app", "private.ts");
    const numTy = tt.internNumber();
    const boolTy = tt.internBoolean();
    const unkTy = tt.internUnknown();
    const vaultDef = makeDefKey(modKey, "Vault");
    const vaultTy = tt.internClass(vaultDef, []);

    const calcSig = tt.internFunc([{ params: [{ name: "delta", type: numTy, optional: false, rest: false }], returnType: numTy }]);
    const getterSig = tt.internFunc([{ params: [], returnType: numTy }]);
    const setterSig = tt.internFunc([{ params: [{ name: "v", type: numTy, optional: false, rest: false }], returnType: tt.internVoid() }]);

    const vaultClsRef = work.addDecl("Vault", "Vault", DECL_CLASS, vaultTy, 0, NO_NODE);
    work.addExport("Vault", vaultClsRef);
    work.addDecl("Vault.#secret", "#secret", DECL_FIELD, numTy, DECL_FLAG_HASH_PRIVATE, NO_NODE, ownerOf(work, "Vault"));
    const privMethodRef = work.addDecl("Vault.#add", "#add", DECL_METHOD, calcSig, DECL_FLAG_HASH_PRIVATE, ed.block([ed.returnStmt(ed.litNum(numTy, 1))]), ownerOf(work, "Vault"));
    const privGetterRef = work.addDecl("Vault.get$#double", "#double", DECL_GETTER, getterSig, DECL_FLAG_HASH_PRIVATE, ed.block([ed.returnStmt(ed.litNum(numTy, 2))]), ownerOf(work, "Vault"));
    const privSetterRef = work.addDecl("Vault.set$#double", "#double", DECL_SETTER, setterSig, DECL_FLAG_HASH_PRIVATE, ed.block([]), ownerOf(work, "Vault"));

    const otherBind = work.addBind("other", unkTy, BIND_PARAM);
    // tested inside the instance method Vault.inspect:
    // 1. this.#secret = 10 -> HK_PROP_SET("#secret") (member name; the receiver is statically the declaring class)
    // 2. this.#secret      -> HK_PROP("#secret")
    // 3. this.#add(5)      -> HK_CALL_DIRECT(privMethodRef, [this, 5])
    // 4. this.#double = 20 -> HK_BLOCK_EXPR + HK_CALL_DIRECT(privSetterRef, [this, valTmp])
    // 5. this.#double      -> HK_CALL_DIRECT(privGetterRef, [this])
    // 6. #secret in other  -> HK_BINARY(BOP_INSTANCEOF, other, HK_GLOBAL_GET(vaultClsRef))
    const thisNode1 = ed.thisExpr(vaultTy);
    const writeSecret = tb.assign(
      numTy,
      AOP_ASSIGN,
      tb.privateName(numTy, thisNode1, work.internStr("#secret")),
      ed.litNum(numTy, 10),
    );
    const readSecret = tb.privateName(numTy, ed.thisExpr(vaultTy), work.internStr("#secret"));
    const callPrivMethod = tb.call(
      numTy,
      tb.privateName(calcSig, ed.thisExpr(vaultTy), work.internStr("#add")),
      [ed.litNum(numTy, 5)],
    );
    const writePrivSetter = tb.assign(
      numTy,
      AOP_ASSIGN,
      tb.privateName(numTy, ed.thisExpr(vaultTy), work.internStr("#double")),
      ed.litNum(numTy, 20),
    );
    const readPrivGetter = tb.privateName(numTy, ed.thisExpr(vaultTy), work.internStr("#double"));
    const brandCheck = ed.binary(
      boolTy,
      BOP_IN,
      tb.privateName(unkTy, NO_NODE, work.internStr("#secret")),
      tb.ident(unkTy, otherBind),
    );

    const inspectSig = tt.internFunc([{ params: [{ name: "other", type: unkTy, optional: false, rest: false }], returnType: boolTy }]);
    const inspectBody = ed.block([
      ed.exprStmt(writeSecret),
      ed.exprStmt(readSecret),
      ed.exprStmt(callPrivMethod),
      ed.exprStmt(writePrivSetter),
      ed.exprStmt(readPrivGetter),
      ed.returnStmt(brandCheck),
    ]);
    const inspectRef = work.addDecl("Vault.inspect", "inspect", DECL_METHOD, inspectSig, 0, inspectBody, ownerOf(work, "Vault"));

    // lithEmitTir's class slice has no uninitialized fields (`#secret;` only has DECL_FIELD, checker/tir/classes.ts)
    const clsDeclNode = emitHeadSlice(work, TK_CLASS_DECL, NO_TYPE, vaultClsRef, [NO_NODE]);
    work.setRoots([clsDeclNode]);
    work.setTypeWords(tt.toWords(work.strings));

    const program = assembleProgramIndex([work]);
    runT5Bind(work, tt, program);

    const expectedName = "#secret";
    const bodyAfter = work.getDecl(defRefIndex(inspectRef)).bodyNode;
    assert.equal(readSliceLen(work, bodyAfter), 6);

    // 1. this.#secret = 10 -> HK_PROP_SET
    const s0 = asExprId(work.slotA(readSliceAt(work, bodyAfter, 0)));
    assert.equal(work.kindOf(s0), HK_PROP_SET);
    assert.equal(work.strings.get(readPropSetNameId(work, work.at(s0, HK_PROP_SET))), expectedName);

    // 2. this.#secret -> HK_PROP
    const s1 = asExprId(work.slotA(readSliceAt(work, bodyAfter, 1)));
    assert.equal(work.kindOf(s1), HK_PROP);
    assert.equal(work.strings.get(readPropNameId(work, work.at(s1, HK_PROP))), expectedName);

    // 3. this.#add(5) -> HK_CALL_DIRECT(privMethodRef, [this, 5])
    const s2 = asExprId(work.slotA(readSliceAt(work, bodyAfter, 2)));
    assert.equal(work.kindOf(s2), HK_CALL_DIRECT);
    assert.equal(readCallDirectDef(work, work.at(s2, HK_CALL_DIRECT)), privMethodRef);
    assert.equal(readCallArgCount(work, s2), 2);
    assert.equal(work.kindOf(readCallArgAt(work, s2, 0)), HK_THIS);

    // 4. this.#double = 20 -> HK_BLOCK_EXPR calling privSetterRef
    const s3 = asExprId(work.slotA(readSliceAt(work, bodyAfter, 3)));
    assert.equal(work.kindOf(s3), HK_BLOCK_EXPR);

    // 5. this.#double -> HK_CALL_DIRECT(privGetterRef, [this])
    const s4 = asExprId(work.slotA(readSliceAt(work, bodyAfter, 4)));
    assert.equal(work.kindOf(s4), HK_CALL_DIRECT);
    assert.equal(readCallDirectDef(work, work.at(s4, HK_CALL_DIRECT)), privGetterRef);
    assert.equal(readCallArgCount(work, s4), 1);

    // 6. #secret in other -> HK_BINARY(BOP_INSTANCEOF, other, HK_GLOBAL_GET(vaultClsRef))
    const retExpr = asExprId(work.slotA(readSliceAt(work, bodyAfter, 5)));
    assert.equal(work.kindOf(retExpr), HK_BINARY);
    const binView = work.at(retExpr, HK_BINARY);
    assert.equal(readBinaryOp(work, binView), BOP_INSTANCEOF);
    const rhsCls = readBinaryRight(work, binView);
    assert.equal(work.kindOf(rhsCls), HK_GLOBAL_GET);
    assert.equal(readGlobalGetDef(work, work.at(rhsCls, HK_GLOBAL_GET)), vaultClsRef);

    finalizeMockT6AndVerifyHir(work, tt);
    assert.equal(privSetterRef > 0, true);
  });
});

describe("fe/passes/t5-bind — 4. TK_SUPER_PROP & 5. TK_DELETE & 6. TK_DYNAMIC_IMPORT", () => {
  it("projects a base argument that references the subclass parameter only through function this", () => {
    const { modKey, work, tt } = makeSimpleModule("app", "receiver.ts");
    const base = makeDefKey(modKey, "Base");
    const sub = makeDefKey(modKey, "Sub");
    const t = tt.internTParam(sub, 0, "T", NO_TYPE, NO_TYPE);
    const callback = tt.internFunc([{ params: [], returnType: tt.internVoid() }], t);
    work.addDecl("Base", "Base", DECL_CLASS, tt.internClass(base, []), 0, NO_NODE);
    declareVariance(work, work.addDecl("Sub", "Sub", DECL_CLASS, tt.internClass(sub, [t]), 0, NO_NODE), [VARIANCE_INVARIANT]);
    work.addDecl("Sub.@super", "", DECL_SUPER, tt.internClass(base, [callback]), 0, NO_NODE, ownerOf(work, "Sub"));
    work.setTypeWords(tt.toWords(work.strings));
    const layout = assembleProgramIndex([work]).classes.getClass(sub);
    assert.equal(layout.superArgs[0].kind, "template");
  });

  it("lowers super.method / super.getter / super.setter = rhs to HK_CALL_SUPER with explicit receiver", () => {
    const { modKey, work, tt, ed, tb } = makeSimpleModule("app", "super.ts");
    const numTy = tt.internNumber();
    const voidTy = tt.internVoid();
    const baseDef = makeDefKey(modKey, "Base");
    const subDef = makeDefKey(modKey, "Sub");
    const baseTy = tt.internClass(baseDef, []);
    const subTy = tt.internClass(subDef, []);
    const mSig = tt.internFunc([{ params: [{ name: "n", type: numTy, optional: false, rest: false }], returnType: numTy }]);
    const gSig = tt.internFunc([{ params: [], returnType: numTy }]);
    const sSig = tt.internFunc([{ params: [{ name: "v", type: numTy, optional: false, rest: false }], returnType: voidTy }]);

    const baseClsRef = work.addDecl("Base", "Base", DECL_CLASS, baseTy, 0, NO_NODE);
    const baseMethodRef = work.addDecl("Base.compute", "compute", DECL_METHOD, mSig, 0, ed.block([ed.returnStmt(ed.litNum(numTy, 1))]), ownerOf(work, "Base"));
    const baseGetterRef = work.addDecl("Base.get$val", "val", DECL_GETTER, gSig, 0, ed.block([ed.returnStmt(ed.litNum(numTy, 7))]), ownerOf(work, "Base"));
    const baseSetterRef = work.addDecl("Base.set$val", "val", DECL_SETTER, sSig, 0, ed.block([]), ownerOf(work, "Base"));

    const subClsRef = work.addDecl("Sub", "Sub", DECL_CLASS, subTy, 0, NO_NODE);

    // inside Sub.test: super.compute(3), super.val, super.val = 99 (all passing NO_NODE to test the automatically synthesized HK_THIS receiver)
    const callSupMethod = tb.call(numTy, tb.superProp(mSig, NO_NODE, work.internStr("compute")), [ed.litNum(numTy, 3)]);
    const readSupGetter = tb.superProp(numTy, NO_NODE, work.internStr("val"));
    const writeSupSetter = tb.assign(numTy, AOP_ASSIGN, tb.superProp(numTy, NO_NODE, work.internStr("val")), ed.litNum(numTy, 99));

    const subTestBody = ed.block([
      ed.exprStmt(callSupMethod),
      ed.exprStmt(readSupGetter),
      ed.returnStmt(writeSupSetter),
    ]);
    work.addDecl("Sub.test", "test", DECL_METHOD, gSig, 0, subTestBody, ownerOf(work, "Sub"));
    work.setRoots([emitHeadSlice(work, TK_CLASS_DECL, NO_TYPE, subClsRef, [ed.globalGet(baseTy, baseClsRef)])]);
    work.setTypeWords(tt.toWords(work.strings));

    work.addDecl("Sub.@super", "", DECL_SUPER, baseTy, 0, NO_NODE, ownerOf(work, "Sub"));
    const program = assembleProgramIndex([work]);
    runT5Bind(work, tt, program);

    const superCalls = collectReachableNodesByKind(work, HK_CALL_SUPER);
    assert.equal(superCalls.length, 3);
    const seenTargets = new Set();
    for (const sc of superCalls) {
      const view = work.at(sc, HK_CALL_SUPER);
      const recv = readCallRecvReceiver(work, view);
      assert.equal(recv !== NO_NODE, true, "HK_CALL_SUPER must always carry an explicit receiver");
      seenTargets.add(readCallRecvMember(work, view));
    }
    assert.equal(seenTargets.has(baseMethodRef), true);
    assert.equal(seenTargets.has(baseGetterRef), true);
    assert.equal(seenTargets.has(baseSetterRef), true);

    finalizeMockT6AndVerifyHir(work, tt);
  });

  it("a static block and a static field initializer in the class slice are a static context for super.x", () => {
    const { modKey, work, tt, ed, tb } = makeSimpleModule("app", "static-super.ts");
    const numTy = tt.internNumber();
    const baseDef = makeDefKey(modKey, "Base");
    const subDef = makeDefKey(modKey, "Sub");
    const baseTy = tt.internClass(baseDef, []);
    const subTy = tt.internClass(subDef, []);
    const kSig = tt.internFunc([{ params: [], returnType: numTy }]);
    const baseClsRef = work.addDecl("Base", "Base", DECL_CLASS, baseTy, 0, NO_NODE);
    // only a static `k`: an instance-context `super.k()` would not find it
    const staticK = work.addDecl("Base.k", "k", DECL_METHOD, kSig, DECL_FLAG_STATIC, ed.block([ed.returnStmt(ed.litNum(numTy, 1))]), ownerOf(work, "Base"));
    const subClsRef = work.addDecl("Sub", "Sub", DECL_CLASS, subTy, 0, NO_NODE);
    const superK = () => tb.call(numTy, tb.superProp(kSig, NO_NODE, work.internStr("k")), []);
    const staticBlock = ed.block([ed.exprStmt(superK())]);
    const staticField = ed.objProp(work.internStr("f"), superK(), numTy);
    work.setFlags(staticField, DECL_FLAG_STATIC);
    work.setRoots([emitHeadSlice(work, TK_CLASS_DECL, NO_TYPE, subClsRef, [ed.globalGet(baseTy, baseClsRef), staticBlock, staticField])]);
    work.setTypeWords(tt.toWords(work.strings));

    work.addDecl("Sub.@super", "", DECL_SUPER, baseTy, 0, NO_NODE, ownerOf(work, "Sub"));
    const program = assembleProgramIndex([work]);
    runT5Bind(work, tt, program);
    // a static super method that does not use `this` is a direct call to it (an instance context would make an
    // HK_CALL_SUPER by name that finds no instance member)
    assert.equal(collectReachableNodesByKind(work, HK_CALL_SUPER).length, 0);
    const direct = collectReachableNodesByKind(work, HK_CALL_DIRECT).filter((n) => readCallDirectDef(work, work.at(n, HK_CALL_DIRECT)) === staticK);
    assert.equal(direct.length, 2);
  });

  it("lowers TK_DELETE on o[k] / o.prop to @lang deleteProperty and TK_DYNAMIC_IMPORT to the snapshot @lang importResolved", () => {
    // dynamically imported module app:dep.ts: exports the constant version, the function ping and the type-only interface SecretIface (type-only exports are skipped)
    const depMod = makeModuleKey("app", "dep.ts");
    const { work: depSeg, tt: depTt, num: depNumTy, str: depStrTy } = tirFixture(depMod);
    const depFnTy = depTt.internFunc([{ params: [], returnType: depStrTy }]);
    const depIfaceTy = depTt.internIface(makeDefKey(depMod, "SecretIface"), []);
    const depVerRef = depSeg.addDecl("version", "version", DECL_GLOBAL, depNumTy, 0, NO_NODE);
    const depPingRef = depSeg.addDecl("ping", "ping", DECL_FUNC, depFnTy, 0, createHirEditor(depSeg).block([createHirEditor(depSeg).returnStmt(createHirEditor(depSeg).litStr(depStrTy, "pong"))]));
    const depIfRef = depSeg.addDecl("SecretIface", "SecretIface", DECL_IFACE, depIfaceTy, 0, NO_NODE);
    depSeg.addExport("version", depVerRef);
    depSeg.addExport("ping", depPingRef);
    depSeg.addExport("SecretIface", depIfRef, undefined, EXP_TYPE_ONLY);
    depSeg.setTypeWords(depTt.toWords(depSeg.strings));

    // main module app:entry.ts
    const { work, tt, ed, tb } = makeSimpleModule("app", "entry.ts");
    const strTy = tt.internString();
    const numTy = tt.internNumber();
    const boolTy = tt.internBoolean();
    const dictTy = tt.internObject({ members: [], stringIndex: { valueType: numTy, readonly: false } });
    const promiseTy = tt.internClass(makeDefKey(makeModuleKey("std", "lib/lib.es2015.promise.d.ts"), "Promise"), [tt.internUnknown()]);

    const dictBind = work.addBind("dict", dictTy, BIND_PARAM);
    const idxBind = work.addBind("idx", numTy, BIND_PARAM);

    const delElem = tb.deleteExpr(boolTy, ed.elem(numTy, tb.ident(dictTy, dictBind), tb.ident(numTy, idxBind)));
    const delProp = tb.deleteExpr(boolTy, ed.prop(numTy, tb.ident(dictTy, dictBind), work.internStr("obsolete")));
    // the target is the namespace import record the checker writes (dynamicImport in checker/tir/expressions.ts)
    const dynImp = tb.dynamicImport(promiseTy, ed.litStr(strTy, "./dep.js"), work.addImport(depMod, "", IMP_NAMESPACE));

    work.setRoots([ed.exprStmt(delElem), ed.exprStmt(delProp), ed.exprStmt(dynImp)]);
    work.setTypeWords(tt.toWords(work.strings));

    const program = assembleProgramIndex([depSeg, work]);
    runT5Bind(work, tt, program);

    // delete dict[idx] (idx is a number and needs CONV_COERCE to string)
    const d0 = asExprId(work.slotA(work.rootAt(0)));
    assert.equal(work.kindOf(d0), HK_CALL_DIRECT);
    assert.equal(langOf(work, d0), "deleteProperty");
    const coercedKey = readCallArgAt(work, d0, 1);
    assert.equal(work.kindOf(coercedKey), HK_CONVERT);
    assert.equal(readConvertKind(work, work.at(coercedKey, HK_CONVERT)), CONV_COERCE);

    // delete dict.obsolete
    const d1 = asExprId(work.slotA(work.rootAt(1)));
    assert.equal(work.kindOf(d1), HK_CALL_DIRECT);
    assert.equal(langOf(work, d1), "deleteProperty");
    assert.equal(readLitStr(work, work.at(readCallArgAt(work, d1, 1), HK_LIT_STR)), "obsolete");

    // import("./dep.js") -> importResolved(HK_OBJECT_LIT({ version, ping }))
    const impExpr = asExprId(work.slotA(work.rootAt(2)));
    assert.equal(work.kindOf(impExpr), HK_CALL_DIRECT);
    assert.equal(langOf(work, impExpr), "importResolved");
    // the namespace object is the program-wide singleton of @lang moduleNamespace(moduleKey, build); `build` is a
    // zero-capture function of this module whose body returns the object literal (BUGS4-1)
    // std's __rt_moduleNamespace returns unknown: the namespace object is narrowed with a check (R1′)
    const nsChecked = readCallArgAt(work, impExpr, 0);
    assert.equal(work.kindOf(nsChecked), HK_CONVERT);
    assert.equal(readConvertKind(work, work.at(nsChecked, HK_CONVERT)), CONV_CHECK);
    const nsCall = asExprId(work.slotA(nsChecked));
    assert.equal(work.kindOf(nsCall), HK_CALL_DIRECT);
    assert.equal(langOf(work, nsCall), "moduleNamespace");
    const build = readCallArgAt(work, nsCall, 1);
    assert.equal(work.kindOf(build), HK_CLOSURE);
    const buildDecl = work.getDecl(defRefIndex(asDefRef(work.slotA(build))));
    assert.equal(work.kindOf(buildDecl.bodyNode), HK_BLOCK);
    const nsObj = asExprId(work.slotA(readSliceAt(work, buildDecl.bodyNode, 0)));
    assert.equal(work.kindOf(nsObj), HK_OBJECT_LIT);
    assert.equal(readSliceLen(work, nsObj), 2, "Must snapshot value/func exports and skip DECL_IFACE");
    const propNames = [];
    for (let i = 0; i < readSliceLen(work, nsObj); i++) {
      const prop = readSliceAt(work, nsObj, i);
      assert.equal(work.kindOf(prop), HK_OBJ_PROP);
      const name = work.strings.get(readObjPropNameId(work, work.at(prop, HK_OBJ_PROP)));
      propNames.push(name);
      // a function export has no global slot: it is a zero-capture closure (BUGS4-3); a value export is a global read
      assert.equal(work.kindOf(readObjPropValue(work, work.at(prop, HK_OBJ_PROP))), name === "ping" ? HK_CLOSURE : HK_GLOBAL_GET);
    }
    assert.deepEqual(propNames, ["ping", "version"], "keys in ES order");

    finalizeMockT6AndVerifyHir(work, tt);
  });
});

describe("fe/passes/t5-bind — 7. TK_OBJ_METHOD + TK_OBJ_SPREAD", () => {
  it("lowers TK_OBJ_METHOD to HK_OBJ_PROP(TK_FN_EXPR) and TK_OBJ_SPREAD of open types to @lang copyDataProperties", () => {
    const { work, tt, ed, tb } = makeSimpleModule("app", "obj_spread.ts");
    const numTy = tt.internNumber();
    const strTy = tt.internString();
    const fnTy = tt.internFunc([{ params: [], returnType: numTy }]);

    const srcShapeTy = tt.internObject({
      members: [
        { name: "x", type: numTy },
        { name: "opt", type: strTy, flags: MEM_OPTIONAL },
        { name: "[Symbol.iterator]", type: fnTy, flags: MEM_METHOD, sym: 1 },
      ],
    });
    const dictTy = tt.internObject({ members: [], stringIndex: { valueType: numTy, readonly: false } });
    const outShapeTy = tt.internObject({
      members: [{ name: "x", type: numTy }, { name: "opt", type: strTy, flags: MEM_OPTIONAL }, { name: "z", type: numTy }],
    });

    const srcBind = work.addBind("src", srcShapeTy, BIND_PARAM);
    const dictSrcBind = work.addBind("dictSrc", dictTy, BIND_PARAM);

    // 1. object with a method shorthand { greet() { return 1; } } -> HK_OBJ_PROP("greet", TK_FN_EXPR)
    const methodFnDecl = tb.funcDecl(asDefRef(0), ed.block([ed.returnStmt(ed.litNum(numTy, 1))]), []);
    work.setType(methodFnDecl, fnTy);
    const objWithMethod = ed.objectLit(
      tt.internObject({ members: [{ name: "greet", type: fnTy }] }),
      [tb.objMethod(work.internStr("greet"), methodFnDecl, fnTy)],
    );

    // 2. shape spread + overriding property { ...src, z: 9 }
    const objWithShapeSpread = ed.objectLit(outShapeTy, [
      tb.objSpread(tb.ident(srcShapeTy, srcBind), outShapeTy),
      ed.objProp(work.internStr("z"), ed.litNum(numTy, 9), numTy),
    ]);

    // 3. dictionary source spread { ...dictSrc }
    const objWithDictSpread = ed.objectLit(dictTy, [
      tb.objSpread(tb.ident(dictTy, dictSrcBind), dictTy),
    ]);

    work.setRoots([
      ed.exprStmt(objWithMethod),
      ed.exprStmt(objWithShapeSpread),
      ed.exprStmt(objWithDictSpread),
    ]);
    work.setTypeWords(tt.toWords(work.strings));
    const program = assembleProgramIndex([work]);

    runT5Bind(work, tt, program);

    // TK_OBJ_METHOD became HK_OBJ_PROP with a TK_FN_EXPR value
    const mLit = asExprId(work.slotA(work.rootAt(0)));
    assert.equal(work.kindOf(mLit), HK_OBJECT_LIT);
    const mProp = readSliceAt(work, mLit, 0);
    assert.equal(work.kindOf(mProp), HK_OBJ_PROP);
    assert.equal(work.kindOf(readObjPropValue(work, work.at(mProp, HK_OBJ_PROP))), TK_FN_EXPR);

    // { ...src, z: 9 } became HK_BLOCK_EXPR: src's type has optional members (not a closed object type), so its own keys are copied at run time through std's
    // @lang copyDataProperties, then the explicit property z is written
    const spreadBlock = asExprId(work.slotA(work.rootAt(1)));
    assert.equal(work.kindOf(spreadBlock), HK_BLOCK_EXPR);
    const propSets = collectReachableNodesByKind(work, HK_PROP_SET).map((n) =>
      work.strings.get(readPropSetNameId(work, work.at(n, HK_PROP_SET))),
    );
    assert.deepEqual(propSets, ["z"]);

    // dictionary spread also goes through @lang copyDataProperties (the target is an ordinary new literal)
    assert.equal(langCalls(work, "copyDataProperties").length, 2);

    finalizeMockT6AndVerifyHir(work, tt);
  });

  it("uses @lang copyDataProperties for closed-type spreads/Object.assign and never pre-places spread or trailing keys", () => {
    const stdLibMod = makeModuleKey("std", "lib/lib.es5.d.ts");
    const { work, tt, ed, tb } = makeSimpleModule("app", "closed_spread_order.ts");
    const numTy = tt.internNumber();
    const unkTy = tt.internUnknown();
    const closedSrcTy = tt.internObject({
      members: [{ name: "a", type: numTy }, { name: "b", type: numTy }],
    });
    const outTy = tt.internObject({
      members: [{ name: "a", type: numTy }, { name: "b", type: numTy }, { name: "c", type: numTy }],
    });
    const objCtorTy = tt.internIface(makeDefKey(stdLibMod, "ObjectConstructor"), []);
    const objCtorImp = work.addImport(stdLibMod, "Object", 1, objCtorTy);
    const objBind = work.addBind("Object", objCtorTy, BIND_IMPORT, objCtorImp);
    const srcBind = work.addBind("base", closedSrcTy, BIND_PARAM);
    const targetBind = work.addBind("target", outTy, BIND_PARAM);

    // 1. { c: 3, ...base }: leading key "c" may be placed, spread keys ("a", "b") must not
    const leadingSpread = ed.objectLit(outTy, [
      ed.objProp(work.internStr("c"), ed.litNum(numTy, 3), numTy),
      tb.objSpread(tb.ident(closedSrcTy, srcBind), outTy),
    ]);
    // 2. { ...base, c: 3 }: empty initial literal (neither "a"/"b" nor trailing "c" pre-placed)
    const trailingSpread = ed.objectLit(outTy, [
      tb.objSpread(tb.ident(closedSrcTy, srcBind), outTy),
      ed.objProp(work.internStr("c"), ed.litNum(numTy, 3), numTy),
    ]);
    // 3. Object.assign(target, base) on a non-class target uses @lang copyDataProperties
    const assignCall = tb.call(
      outTy,
      ed.prop(unkTy, tb.ident(objCtorTy, objBind), work.internStr("assign")),
      [tb.ident(outTy, targetBind), tb.ident(closedSrcTy, srcBind)],
    );

    work.setRoots([
      ed.exprStmt(leadingSpread),
      ed.exprStmt(trailingSpread),
      ed.exprStmt(assignCall),
    ]);
    work.setTypeWords(tt.toWords(work.strings));
    const program = assembleProgramIndex([work]);

    runT5Bind(work, tt, program);
    assert.equal(langCalls(work, "copyDataProperties").length, 3);

    const initKeysOf = (rootIdx) => {
      const blk = asExprId(work.slotA(work.rootAt(rootIdx)));
      assert.equal(work.kindOf(blk), HK_BLOCK_EXPR);
      const letStmt = readHeadSliceAt(work, blk, 0);
      const initLit = readLetInit(work, letStmt);
      assert.equal(work.kindOf(initLit), HK_OBJECT_LIT);
      const keys = [];
      for (let i = 0; i < readSliceLen(work, initLit); i++) {
        keys.push(work.strings.get(asStrId(work.slotB(readSliceAt(work, initLit, i)))));
      }
      return keys;
    };
    assert.deepEqual(initKeysOf(0), ["c"]);
    assert.deepEqual(initKeysOf(1), []);

    // Only the two explicit "c" writes emit HK_PROP_SET; none of the closed source's static members do
    const propSets = collectReachableNodesByKind(work, HK_PROP_SET).map((n) =>
      work.strings.get(readPropSetNameId(work, work.at(n, HK_PROP_SET))),
    );
    assert.deepEqual(propSets, ["c", "c"]);

    finalizeMockT6AndVerifyHir(work, tt);
  });
});

describe("fe/passes/t5-bind — 9. TK_SPREAD (array/tuple/iterable) + HK_TUPLE_LIT promotion + spreadArgsPlan", () => {
  it("promotes static TY_TUPLE HK_ARRAY_LIT to HK_TUPLE_LIT, unrolls fixed tuples, and lowers dynamic spreads", () => {
    const { work, tt, ed, tb } = makeSimpleModule("app", "array_spread.ts");
    const numTy = tt.internNumber();
    const strTy = tt.internString();
    const pairTupleTy = tt.internTuple([
      { kind: TUP_REQ, type: numTy },
      { kind: TUP_REQ, type: strTy },
    ]);
    const tripleTupleTy = tt.internTuple([
      { kind: TUP_REQ, type: numTy },
      { kind: TUP_REQ, type: strTy },
      { kind: TUP_REQ, type: numTy },
    ]);
    const numArrTy = tt.internArray(numTy, false);
    const iterSetTy = tt.internClass(makeDefKey(makeModuleKey("std", "lib/lib.es2015.collection.d.ts"), "Set"), [numTy]);

    const pairBind = work.addBind("pair", pairTupleTy, BIND_PARAM);
    const arrBind = work.addBind("arr", numArrTy, BIND_PARAM);
    const setBind = work.addBind("set", iterSetTy, BIND_PARAM);

    // 1. static tuple without spread [1, "hi"] -> HK_TUPLE_LIT
    const plainTupleLit = ed.arrayLit(pairTupleTy, [ed.litNum(numTy, 1), ed.litStr(strTy, "hi")]);
    // 2. with an array literal spread in place [...[1, "hi"], 99] (static type tripleTupleTy) -> laid out by constant indexes and upgraded to HK_TUPLE_LIT
    const unrolledTupleLit = ed.arrayLit(tripleTupleTy, [
      tb.spread(pairTupleTy, ed.arrayLit(pairTupleTy, [ed.litNum(numTy, 1), ed.litStr(strTy, "hi")])),
      ed.litNum(numTy, 99),
    ]);
    // 2b. a tuple variable [...pair, 99]: its length at run time may differ from its type (push, pop) -> arrayConcat
    const tupleVarLit = ed.arrayLit(tripleTupleTy, [
      tb.spread(pairTupleTy, tb.ident(pairTupleTy, pairBind)),
      ed.litNum(numTy, 99),
    ]);
    // 3. mixed dynamic array + iterable spread [0, ...arr, ...set] -> arrayConcat([0], [arr, iterToArray(set)]) (remaining arguments are packed by the frontend)
    const dynSpreadArr = ed.arrayLit(numArrTy, [
      ed.litNum(numTy, 0),
      tb.spread(numArrTy, tb.ident(numArrTy, arrBind)),
      tb.spread(numArrTy, tb.ident(iterSetTy, setBind)),
    ]);

    work.setRoots([
      ed.exprStmt(plainTupleLit),
      ed.exprStmt(unrolledTupleLit),
      ed.exprStmt(dynSpreadArr),
      ed.exprStmt(tupleVarLit),
    ]);
    work.setTypeWords(tt.toWords(work.strings));
    const program = assembleProgramIndex([work]);

    runT5Bind(work, tt, program);

    assert.equal(work.kindOf(asExprId(work.slotA(work.rootAt(0)))), HK_TUPLE_LIT);
    const tupBlock = asExprId(work.slotA(work.rootAt(1)));
    assert.equal(work.kindOf(tupBlock), HK_BLOCK_EXPR);
    assert.equal(work.kindOf(readBlockExprValue(work, work.at(tupBlock, HK_BLOCK_EXPR))), HK_TUPLE_LIT);

    const concatExpr = asExprId(work.slotA(work.rootAt(2)));
    assert.equal(work.kindOf(concatExpr), HK_CALL_DIRECT);
    assert.equal(langOf(work, concatExpr), "arrayConcat");
    assert.equal(readCallArgCount(work, concatExpr), 2, "arrayConcat(a, ...items): the items are packed into one array");
    assert.equal(work.kindOf(readCallArgAt(work, concatExpr, 1)), HK_ARRAY_LIT);
    assert.equal(langCalls(work, "iterToArray").length, 1);
    assert.equal(langCalls(work, "arrayConcat").length, 2, "the tuple variable is concatenated by its length, too");

    finalizeMockT6AndVerifyHir(work, tt);
  });

  it("lowers call TK_SPREAD via spreadArgsPlan (HK_LET tmpArr + fixed HK_CONVERT(HK_ELEM) + rest @lang arraySlice)", () => {
    const { work, tt, ed, tb } = makeSimpleModule("app", "call_spread.ts");
    const numTy = tt.internNumber();
    const strTy = tt.internString();
    const unkTy = tt.internUnknown();
    const boolTy = tt.internBoolean();
    const boolArrTy = tt.internArray(boolTy, false);
    const anyArrTy = tt.internArray(unkTy, false);
    const pairTy = tt.internTuple([
      { kind: TUP_REQ, type: numTy },
      { kind: TUP_REQ, type: strTy },
    ]);

    // target(a: number, b: unknown, ...rest: boolean[]): number
    const targetSig = tt.internFunc([{
      params: [
        { name: "a", type: numTy, optional: false, rest: false },
        { name: "b", type: unkTy, optional: false, rest: false },
        { name: "rest", type: boolArrTy, optional: false, rest: true },
      ],
      returnType: numTy,
    }]);
    const fixedPairSig = tt.internFunc([{
      params: [
        { name: "a", type: numTy, optional: false, rest: false },
        { name: "b", type: strTy, optional: false, rest: false },
      ],
      returnType: numTy,
    }]);

    const targetRef = work.addDecl("target", "target", DECL_FUNC, targetSig, 0, ed.block([ed.returnStmt(ed.litNum(numTy, 0))]));
    const fixedPairRef = work.addDecl("fixedPair", "fixedPair", DECL_FUNC, fixedPairSig, 0, ed.block([ed.returnStmt(ed.litNum(numTy, 0))]));
    const targetBind = work.addBind("target", targetSig, BIND_FUNC, targetRef);
    const fixedPairBind = work.addBind("fixedPair", fixedPairSig, BIND_FUNC, fixedPairRef);
    const dynArgsBind = work.addBind("dynArgs", anyArrTy, BIND_PARAM);
    const pairBind = work.addBind("pair", pairTy, BIND_PARAM);

    // 1. fixedPair(...pair) -> a fixed-length tuple expands by position, no slice needed
    const tupleCall = tb.call(numTy, tb.ident(fixedPairSig, fixedPairBind), [
      tb.spread(pairTy, tb.ident(pairTy, pairBind)),
    ]);
    // 2. target(...dynArgs) -> HK_BLOCK_EXPR { const tmpArr = dynArgs; target(CONV_CHECK(tmpArr[0]), CONV_WIDEN(tmpArr[1]), arraySlice(tmpArr, 2)) }
    const dynCall = tb.call(numTy, tb.ident(targetSig, targetBind), [
      tb.spread(anyArrTy, tb.ident(anyArrTy, dynArgsBind)),
    ]);

    work.setRoots([ed.exprStmt(tupleCall), ed.exprStmt(dynCall)]);
    work.setTypeWords(tt.toWords(work.strings));
    const program = assembleProgramIndex([work]);

    runT5Bind(work, tt, program);

    // the spreadArgsPlan structure of target(...dynArgs)
    const blockNode = asExprId(work.slotA(work.rootAt(1)));
    assert.equal(work.kindOf(blockNode), HK_BLOCK_EXPR);
    const bv = work.at(blockNode, HK_BLOCK_EXPR);
    assert.equal(readBlockExprStmtsLen(work, bv), 1);
    const letTmpStmt = readBlockExprStmtsAt(work, bv, 0);
    assert.equal(work.kindOf(letTmpStmt), HK_LET);
    const tmpArrBind = readLetBinding(work, work.at(letTmpStmt, HK_LET));

    const callVal = readBlockExprValue(work, bv);
    assert.equal(work.kindOf(callVal), HK_CALL_DIRECT);
    assert.equal(readCallArgCount(work, callVal), 3);

    // fixed slot 0 (number): HK_CONVERT(CONV_CHECK, HK_ELEM(tmpArr, 0))
    const arg0 = readCallArgAt(work, callVal, 0);
    assert.equal(work.kindOf(arg0), HK_CONVERT);
    assert.equal(readConvertKind(work, work.at(arg0, HK_CONVERT)), CONV_CHECK);
    const elem0 = readConvertExpr(work, work.at(arg0, HK_CONVERT));
    assert.equal(work.kindOf(elem0), HK_ELEM);
    assert.equal(work.slotA(readElemObject(work, work.at(elem0, HK_ELEM))), tmpArrBind);
    assert.equal(readLitNum(work, work.at(readElemIndex(work, work.at(elem0, HK_ELEM)), HK_LIT_NUM)), 0);

    // fixed slot 1 (unknown): unknown | undefined <: unknown -> CONV_WIDEN
    const arg1 = readCallArgAt(work, callVal, 1);
    assert.equal(work.kindOf(arg1), HK_CONVERT);
    assert.equal(readConvertKind(work, work.at(arg1, HK_CONVERT)), CONV_WIDEN);

    // rest slot 2: arraySlice(tmpArr, 2)
    const arg2 = readCallArgAt(work, callVal, 2);
    assert.equal(work.kindOf(arg2), HK_CALL_DIRECT);
    assert.equal(langOf(work, arg2), "arraySlice");
    assert.equal(work.flagsOf(arg2), 0);
    assert.equal(work.slotA(readCallArgAt(work, arg2, 0)), tmpArrBind);
    assert.equal(readLitNum(work, work.at(readCallArgAt(work, arg2, 1), HK_LIT_NUM)), 2);

    finalizeMockT6AndVerifyHir(work, tt);
  });
});

describe("fe/passes/t5-bind — 10. TK_CALL 5-way finalization + Object.assign + Enum/Dict & 11. TK_NEW -> HK_NEW_DIRECT", () => {
  it("finalizes TK_CALL into DIRECT / METHOD / INTRINSIC / CLOSURE, expands Object.assign, keeps enum-typed property reads of objects as reads (A06), and lowers static TK_NEW to HK_NEW_DIRECT while preserving dynamic TK_NEW", () => {
    // remote module app:remote.ts: exports the function remoteFn and the class RemoteWidget
    const remMod = makeModuleKey("app", "remote.ts");
    const { work: remSeg, tt: remTt, num: remNumTy } = tirFixture(remMod);
    const remFnTy = remTt.internFunc([{ params: [{ name: "x", type: remNumTy, optional: false, rest: false }], returnType: remNumTy }]);
    const remClsDef = makeDefKey(remMod, "RemoteWidget");
    const remClsTy = remTt.internClass(remClsDef, []);
    const remCtorTy = remTt.internFunc([{ params: [{ name: "v", type: remNumTy, optional: false, rest: false }], returnType: remClsTy }]);
    const remEd = createHirEditor(remSeg);
    const remFnRef = remSeg.addDecl("remoteFn", "remoteFn", DECL_FUNC, remFnTy, 0, remEd.block([remEd.returnStmt(remEd.litNum(remNumTy, 1))]));
    const remClsRef = remSeg.addDecl("RemoteWidget", "RemoteWidget", DECL_CLASS, remClsTy, 0, NO_NODE);
    remSeg.addDecl("RemoteWidget.constructor", "constructor", DECL_CTOR, remCtorTy, 0, remEd.block([]), ownerOf(remSeg, "RemoteWidget"));
    remSeg.addExport("remoteFn", remFnRef);
    remSeg.addExport("RemoteWidget", remClsRef);
    remSeg.setTypeWords(remTt.toWords(remSeg.strings));

    // main module app:calls.ts
    // canonical declaration keys of the real checker: Math is in lib/lib.es2015.core.d.ts, the Array / Object constructors in lib/lib.es5.d.ts
    const stdCoreMod = makeModuleKey("std", "lib/lib.es2015.core.d.ts");
    const stdLibMod = makeModuleKey("std", "lib/lib.es5.d.ts");
    const { modKey, work, tt, ed, tb } = makeSimpleModule("app", "calls.ts");
    const numTy = tt.internNumber();
    const strTy = tt.internString();
    const boolTy = tt.internBoolean();
    const unkTy = tt.internUnknown();

    // import stdlib Math / Array / Object, the remote namespace ns and the class RemoteWidget
    const mathTy = tt.internIface(makeDefKey(stdCoreMod, "Math"), []);
    const arrCtorTy = tt.internIface(makeDefKey(stdLibMod, "ArrayConstructor"), []);
    const objCtorTy = tt.internIface(makeDefKey(stdLibMod, "ObjectConstructor"), []);
    const mathImp = work.addImport(stdCoreMod, "Math", 1, mathTy);
    const arrCtorImp = work.addImport(stdLibMod, "Array", 1, arrCtorTy);
    const objCtorImp = work.addImport(stdLibMod, "Object", 1, objCtorTy);
    const nsImp = work.addImport(remMod, "*", IMP_NAMESPACE, unkTy);
    const remWidgetImp = work.addImport(remMod, "RemoteWidget", IMP_CLASS, tt.internClass(remClsDef, []));

    const mathBind = work.addBind("Math", mathTy, BIND_IMPORT, mathImp);
    const arrCtorBind = work.addBind("Array", arrCtorTy, BIND_IMPORT, arrCtorImp);
    const objCtorBind = work.addBind("Object", objCtorTy, BIND_IMPORT, objCtorImp);
    const nsBind = work.addBind("ns", unkTy, BIND_IMPORT, nsImp);
    const remWidgetBind = work.addBind("RemoteWidget", tt.internClass(remClsDef, []), BIND_IMPORT, remWidgetImp);

    // local class Point (with static method origin and instance method norm)
    const pointDef = makeDefKey(modKey, "Point");
    const pointTy = tt.internClass(pointDef, []);
    const pointCtorSig = tt.internFunc([{ params: [{ name: "x", type: numTy, optional: false, rest: false }, { name: "y", type: numTy, optional: false, rest: false }], returnType: pointTy }]);
    const originSig = tt.internFunc([{ params: [], returnType: pointTy }]);
    const normSig = tt.internFunc([{ params: [], returnType: numTy }]);
    const pointClsRef = work.addDecl("Point", "Point", DECL_CLASS, pointTy, 0, NO_NODE);
    work.addDecl("Point.constructor", "constructor", DECL_CTOR, pointCtorSig, 0, ed.block([]), ownerOf(work, "Point"));
    const originMethodRef = work.addDecl("Point.origin", "origin", DECL_METHOD, originSig, DECL_FLAG_STATIC, ed.block([ed.returnStmt(ed.litNull(tt.internNull()))]), ownerOf(work, "Point"));
    work.addDecl("Point.norm", "norm", DECL_METHOD, normSig, 0, ed.block([ed.returnStmt(ed.litNum(numTy, 0))]), ownerOf(work, "Point"));
    const pointBind = work.addBind("Point", pointTy, BIND_CLASS, pointClsRef);

    // closure parameter, dynamic constructor parameter, array parameter, enum object and Object.assign sources
    const cbSig = tt.internFunc([{ params: [{ name: "n", type: numTy, optional: false, rest: false }], returnType: numTy }]);
    const dynCtorSig = tt.internFunc([{ params: [{ name: "n", type: numTy, optional: false, rest: false }], returnType: pointTy }]);
    const cbBind = work.addBind("cb", cbSig, BIND_PARAM);
    const dynCtorBind = work.addBind("DynCtor", dynCtorSig, BIND_PARAM);
    const ptBind = work.addBind("pt", pointTy, BIND_PARAM);
    const numsBind = work.addBind("nums", tt.internArray(numTy, false), BIND_PARAM);

    const shapeATy = tt.internObject({ members: [{ name: "a", type: numTy }] });
    const dictTy = tt.internObject({ members: [], stringIndex: { valueType: numTy, readonly: false } });
    const shapeABind = work.addBind("shapeA", shapeATy, BIND_PARAM);
    const dictBind = work.addBind("dict", dictTy, BIND_PARAM);

    const enumTy = tt.internEnum(makeDefKey(modKey, "Mode"), [
      { name: "Fast", kind: LIT_NUMBER, numValue: 7 },
      { name: "Label", kind: LIT_STRING, strValue: "turbo" },
    ]);
    // An ordinary object whose property names match the members of the enum its values are typed with
    const enumBoxTy = tt.internObject({ members: [{ name: "Fast", type: enumTy }, { name: "Label", type: enumTy }] });
    const enumBoxBind = work.addBind("box", enumBoxTy, BIND_PARAM);

    // build the call and construction nodes:
    // (a) static method call Point.origin() -> HK_CALL_DIRECT(originMethodRef)
    const callStaticMethod = tb.call(pointTy, ed.prop(originSig, tb.ident(pointTy, pointBind), work.internStr("origin")), []);
    // (b) cross-module namespace function call ns.remoteFn(5) -> HK_CALL_DIRECT
    const callNsFn = tb.call(numTy, ed.prop(cbSig, tb.ident(unkTy, nsBind), work.internStr("remoteFn")), [ed.litNum(numTy, 5)]);
    // (c) instance method call pt.norm() -> HK_CALL_METHOD
    const callInstMethod = tb.call(numTy, ed.prop(normSig, tb.ident(pointTy, ptBind), work.internStr("norm")), []);
    // (d) standard library primitive calls: Math.imul(2, 3), Math.min(9, 4, 7), Array.isArray(pt), nums.slice(1), Object.assign({ a: 0 }, shapeA, dict)
    const callImul = tb.call(numTy, ed.prop(unkTy, tb.ident(mathTy, mathBind), work.internStr("imul")), [ed.litNum(numTy, 2), ed.litNum(numTy, 3)]);
    const callMin3 = tb.call(numTy, ed.prop(unkTy, tb.ident(mathTy, mathBind), work.internStr("min")), [ed.litNum(numTy, 9), ed.litNum(numTy, 4), ed.litNum(numTy, 7)]);
    const callIsArr = tb.call(boolTy, ed.prop(unkTy, tb.ident(arrCtorTy, arrCtorBind), work.internStr("isArray")), [tb.ident(pointTy, ptBind)]);
    const callArrSlice = tb.call(
      tt.internArray(numTy, false),
      ed.prop(unkTy, tb.ident(tt.internArray(numTy, false), numsBind), work.internStr("slice")),
      [ed.litNum(numTy, 1)],
    );
    const callObjAssign = tb.call(
      shapeATy,
      ed.prop(unkTy, tb.ident(objCtorTy, objCtorBind), work.internStr("assign")),
      [
        ed.objectLit(shapeATy, [ed.objProp(work.internStr("a"), ed.litNum(numTy, 0), numTy)]),
        tb.ident(shapeATy, shapeABind),
        tb.ident(dictTy, dictBind),
      ],
    );
    // (e) closure call of a local cb(11) -> HK_CALL_CLOSURE
    const callClosure = tb.call(numTy, tb.ident(cbSig, cbBind), [ed.litNum(numTy, 11)]);
    // (f) static TK_NEW: new Point(1, 2), new RemoteWidget(3), new ns.RemoteWidget(4) -> all become HK_NEW_DIRECT
    const newLocalCls = tb.newExpr(pointTy, tb.ident(pointTy, pointBind), [ed.litNum(numTy, 1), ed.litNum(numTy, 2)]);
    const newImportedCls = tb.newExpr(tt.internClass(remClsDef, []), tb.ident(tt.internClass(remClsDef, []), remWidgetBind), [ed.litNum(numTy, 3)]);
    const newNsCls = tb.newExpr(
      tt.internClass(remClsDef, []),
      ed.prop(unkTy, tb.ident(unkTy, nsBind), work.internStr("RemoteWidget")),
      [ed.litNum(numTy, 4)],
    );
    // (g) dynamic constructor value new DynCtor(...nums) -> TK_NEW is kept for t6, but the inner TK_SPREAD has been expanded away by the constructor signature
    const newDynamicCls = tb.newExpr(pointTy, tb.ident(dynCtorSig, dynCtorBind), [
      tb.spread(tt.internArray(numTy, false), tb.ident(tt.internArray(numTy, false), numsBind)),
    ]);
    // (h) box.Fast / box.Label (box: { Fast: Mode; Label: Mode }) read the value stored in box and are not folded to the same-named Mode member by the value type
    // (`Mode.Fast` itself is written as a constant at the read by the checker); dictionary reads and writes dict.k / dict.k = 1 / "k" in dict
    const enumNumRead = ed.prop(enumTy, tb.ident(enumBoxTy, enumBoxBind), work.internStr("Fast"));
    const enumStrRead = ed.prop(enumTy, tb.ident(enumBoxTy, enumBoxBind), work.internStr("Label"));
    const dictRead = ed.prop(numTy, tb.ident(dictTy, dictBind), work.internStr("k"));
    const dictWrite = tb.assign(numTy, AOP_ASSIGN, ed.prop(numTy, tb.ident(dictTy, dictBind), work.internStr("k")), ed.litNum(numTy, 1));
    const dictIn = ed.binary(boolTy, BOP_IN, ed.litStr(strTy, "k"), tb.ident(dictTy, dictBind));

    work.setRoots([
      ed.exprStmt(callStaticMethod),
      ed.exprStmt(callNsFn),
      ed.exprStmt(callInstMethod),
      ed.exprStmt(callImul),
      ed.exprStmt(callMin3),
      ed.exprStmt(callIsArr),
      ed.exprStmt(callArrSlice),
      ed.exprStmt(callObjAssign),
      ed.exprStmt(callClosure),
      ed.exprStmt(newLocalCls),
      ed.exprStmt(newImportedCls),
      ed.exprStmt(newNsCls),
      ed.exprStmt(newDynamicCls),
      ed.exprStmt(enumNumRead),
      ed.exprStmt(enumStrRead),
      ed.exprStmt(dictRead),
      ed.exprStmt(dictWrite),
      ed.exprStmt(dictIn),
    ]);
    work.setTypeWords(tt.toWords(work.strings));

    const program = assembleProgramIndex([remSeg, work]);
    runT5Bind(work, tt, program);


    // static method call -> HK_CALL_DIRECT(originMethodRef)
    const c0 = asExprId(work.slotA(work.rootAt(0)));
    assert.equal(work.kindOf(c0), HK_CALL_DIRECT);
    assert.equal(readCallDirectDef(work, work.at(c0, HK_CALL_DIRECT)), originMethodRef);

    // instance method call -> HK_CALL_METHOD
    const c2 = asExprId(work.slotA(work.rootAt(2)));
    assert.equal(work.kindOf(c2), HK_CALL_METHOD);
    assert.equal(work.strings.get(asStrId(readCallRecvMember(work, work.at(c2, HK_CALL_METHOD)))), "norm");

    // Without std bindings these structural receivers may contain getters: snapshot the member
    // before arguments and preserve this on the closure call.
    for (const [index, name] of [[3, "imul"], [4, "min"], [5, "isArray"]]) {
      const block = asExprId(work.slotA(work.rootAt(index)));
      assert.equal(work.kindOf(block), HK_BLOCK_EXPR);
      assert.equal(readHeadSliceLen(work, block), 2);
      const fn = readLetInit(work, readHeadSliceAt(work, block, 1));
      assert.equal(work.kindOf(fn), HK_PROP);
      assert.equal(work.strings.get(readPropNameId(work, work.at(fn, HK_PROP))), name);
      assert.equal(work.typeOf(fn), unkTy); // No callable check before argument evaluation.
      const call = asExprId(work.slotA(block));
      assert.equal(work.kindOf(call), HK_CALL_CLOSURE);
      assert.equal(work.flagsOf(call) & FLAG_CALL_THIS, FLAG_CALL_THIS);
    }
    assert.equal(work.kindOf(asExprId(work.slotA(work.rootAt(6)))), HK_CALL_METHOD);

    // closure call cb(11) -> HK_CALL_CLOSURE
    const c8 = asExprId(work.slotA(work.rootAt(8)));
    assert.equal(work.kindOf(c8), HK_CALL_CLOSURE);
    assert.equal(work.slotA(readCallClosureCallee(work, work.at(c8, HK_CALL_CLOSURE))), cbBind);

    // the 3 kinds of static TK_NEW -> HK_NEW_DIRECT, and the dynamic TK_NEW is left for t6 (its spread already resolved to HK_BLOCK_EXPR)
    const n9 = asExprId(work.slotA(work.rootAt(9)));
    assert.equal(work.kindOf(n9), HK_NEW_DIRECT);
    assert.equal(readNewDirectClassDef(work, work.at(n9, HK_NEW_DIRECT)), pointClsRef);
    assert.equal(work.kindOf(asExprId(work.slotA(work.rootAt(10)))), HK_NEW_DIRECT);
    assert.equal(work.kindOf(asExprId(work.slotA(work.rootAt(11)))), HK_NEW_DIRECT);

    // new of a dynamic class value: flat arguments; a dynamic spread becomes the whole last argument flagged FLAG_CALL_SPREAD and is packed by the closure entry of the `@new` factory
    const dynNewInner = asExprId(work.slotA(work.rootAt(12)));
    assert.equal(work.kindOf(dynNewInner), TK_NEW, "Dynamic class constructor expression must stay TK_NEW for t6-classes");
    assert.equal(readCallArgCount(work, dynNewInner), 1, "the spread array is the one flat argument");
    assert.equal(work.flagsOf(dynNewInner) & FLAG_CALL_SPREAD, FLAG_CALL_SPREAD);

    // reading an object property named like an enum member is still a property read; constant-name reads, writes and `in` on a dictionary are ordinary property access (keys outside the static slots are
    // in the object's ext table, looked up by the backend's by-name table)
    assert.equal(work.kindOf(asExprId(work.slotA(work.rootAt(13)))), HK_PROP);
    assert.equal(work.kindOf(asExprId(work.slotA(work.rootAt(14)))), HK_PROP);
    // R1′: a dictionary read returns std's unknown, narrowed with a check (HK_CONVERT CONV_CHECK around the lang call)
    const checkedDictRead = asExprId(work.slotA(work.rootAt(15)));
    assert.equal(work.kindOf(checkedDictRead), HK_CONVERT);
    assert.equal(readConvertKind(work, work.at(checkedDictRead, HK_CONVERT)), CONV_CHECK);
    const dictionaryRead = asExprId(work.slotA(checkedDictRead));
    assert.equal(work.kindOf(dictionaryRead), HK_CALL_DIRECT);
    assert.equal(langOf(work, dictionaryRead), "getProperty");
    assert.notEqual(work.kindOf(asExprId(work.slotA(work.rootAt(16)))), HK_CALL_DIRECT); // a plain property write, not a lang call
    assert.equal(work.kindOf(asExprId(work.slotA(work.rootAt(17)))), HK_BINARY);

    // the 11 target node kinds are all gone and the compacted STAGE_HIR passes verifyHirSeg
    finalizeMockT6AndVerifyHir(work, tt);
    assert.equal(HK_LOCAL_GET > 0 && NO_EXPANSION === 0 && HK_EXPR_STMT > 0 && readLetInit !== undefined && readPropObject !== undefined && readPropSetObject !== undefined && readPropSetValue !== undefined && readBinaryLeft !== undefined, true);
  });

  it("handles class-instance spread (public fields only), generic spreadArgsPlan over the resolved signature, dict/private closure calls, new RegExp, TypedArray write, and super(...spread)", () => {
    const stdMod = makeModuleKey("std", "lib/lib.es5.d.ts");
    const { modKey, work, tt, ed, tb } = makeSimpleModule("app", "edges.ts");
    const numTy = tt.internNumber();
    const strTy = tt.internString();
    const unkTy = tt.internUnknown();
    const anyArrTy = tt.internArray(unkTy, false);

    // 1. class instance spread { ...box }: copies only the public field pubA, skipping #privB and the prototype method helper()
    const baseDef = makeDefKey(modKey, "BaseBox");
    const boxDef = makeDefKey(modKey, "Box");
    const baseTy = tt.internClass(baseDef, []);
    const boxTy = tt.internClass(boxDef, []);
    const baseCtorSig = tt.internFunc([{ params: [{ name: "seed", type: numTy, optional: false, rest: false }], returnType: baseTy }]);
    const cbSig = tt.internFunc([{ params: [{ name: "x", type: numTy, optional: false, rest: false }], returnType: numTy }]);

    const baseClsRef = work.addDecl("BaseBox", "BaseBox", DECL_CLASS, baseTy, 0, NO_NODE);
    work.addDecl("BaseBox.constructor", "constructor", DECL_CTOR, baseCtorSig, 0, ed.block([]), ownerOf(work, "BaseBox"));
    work.addDecl("Box", "Box", DECL_CLASS, boxTy, 0, NO_NODE);
    work.addDecl("Box.pubA", "pubA", DECL_FIELD, numTy, 0, NO_NODE, ownerOf(work, "Box"));
    work.addDecl("Box.#privB", "#privB", DECL_FIELD, numTy, DECL_FLAG_HASH_PRIVATE, NO_NODE, ownerOf(work, "Box"));
    work.addDecl("Box.#cb", "#cb", DECL_FIELD, cbSig, DECL_FLAG_HASH_PRIVATE, NO_NODE, ownerOf(work, "Box"));
    work.addDecl("Box.helper", "helper", DECL_METHOD, cbSig, 0, ed.block([ed.returnStmt(ed.litNum(numTy, 0))]), ownerOf(work, "Box"));

    // inside Box.constructor: super(...dynArgs) and the private closure field call this.#cb(7)
    const dynArgsBind = work.addBind("dynArgs", anyArrTy, BIND_PARAM);
    const superSpreadCall = ed.superCtor(tt.internVoid(), ed.thisExpr(boxTy), baseClsRef, [
      tb.spread(anyArrTy, tb.ident(anyArrTy, dynArgsBind)),
    ]);
    const privClosureFieldCall = tb.call(
      numTy,
      tb.privateName(cbSig, ed.thisExpr(boxTy), work.internStr("#cb")),
      [ed.litNum(numTy, 7)],
    );
    const boxCtorRef = work.addDecl("Box.constructor", "constructor", DECL_CTOR, baseCtorSig, 0, ed.block([ed.exprStmt(superSpreadCall), ed.exprStmt(privClosureFieldCall)]), ownerOf(work, "Box"));

    // 2. argument spread into the generic function genFn<T>(first: T, ...rest: T[]): T: genFn<string>(...dynArgs)
    const genDef = makeDefKey(modKey, "genFn");
    const tParam = tt.internTParam(genDef, 0, "T");
    const genSig = tt.internFunc([{
      typeParams: [{ name: "T", paramId: tParam }],
      params: [
        { name: "first", type: tParam, optional: false, rest: false },
        { name: "rest", type: tt.internArray(tParam, false), optional: false, rest: true },
      ],
      returnType: tParam,
    }]);
    const genRef = work.addDecl("genFn", "genFn", DECL_FUNC, genSig, 0, ed.block([ed.returnStmt(ed.litStr(strTy, ""))]));
    const genBind = work.addBind("genFn", genSig, BIND_FUNC, genRef);
    // at the call the checker writes the resolved (instantiated) signature on the callee: (first: string, ...rest: string[]) => string for genFn<string>
    const genSigStr = tt.internFunc([{
      params: [
        { name: "first", type: strTy, optional: false, rest: false },
        { name: "rest", type: tt.internArray(strTy, false), optional: false, rest: true },
      ],
      returnType: strTy,
    }]);

    // 3. new RegExp("a+", "g"), TypedArray write u8[0] = 255, dictionary closure call dictFnMap.run(...dynArgs), for (existingKey in dict)
    const rxCtorTy = tt.internIface(makeDefKey(stdMod, "RegExpConstructor"), []);
    const rxTy = tt.internClass(makeDefKey(stdMod, "RegExp"), []);
    const u8Ty = tt.internClass(makeDefKey(makeModuleKey("std", "src/binary/buffer.ts"), "Uint8Array"), []);
    const rxImp = work.addImport(stdMod, "RegExp", IMP_CLASS, rxCtorTy);
    const rxBind = work.addBind("RegExp", rxCtorTy, BIND_IMPORT, rxImp);
    const u8Bind = work.addBind("u8", u8Ty, BIND_PARAM);
    const boxBind = work.addBind("box", boxTy, BIND_PARAM);
    const dictFnMapTy = tt.internObject({ members: [], stringIndex: { valueType: cbSig, readonly: false } });
    const dictFnMapBind = work.addBind("dictFnMap", dictFnMapTy, BIND_PARAM);

    const spreadClsObj = ed.objectLit(
      tt.internObject({ members: [{ name: "pubA", type: numTy }] }),
      [tb.objSpread(tb.ident(boxTy, boxBind))],
    );
    const genericSpreadCall = tb.call(
      strTy,
      tb.ident(genSigStr, genBind),
      [tb.spread(anyArrTy, tb.ident(anyArrTy, dynArgsBind))],
      [strTy],
    );
    const newRegExpExpr = tb.newExpr(rxTy, tb.ident(rxCtorTy, rxBind), [ed.litStr(strTy, "a+"), ed.litStr(strTy, "g")]);
    const u8Write = tb.assign(numTy, AOP_ASSIGN, ed.elem(numTy, tb.ident(u8Ty, u8Bind), ed.litNum(numTy, 0)), ed.litNum(numTy, 255));
    const dictClosureCall = tb.call(
      numTy,
      ed.prop(cbSig, tb.ident(dictFnMapTy, dictFnMapBind), work.internStr("run")),
      [tb.spread(anyArrTy, tb.ident(anyArrTy, dynArgsBind))],
    );

    work.setRoots([
      ed.exprStmt(spreadClsObj),
      ed.exprStmt(genericSpreadCall),
      ed.exprStmt(newRegExpExpr),
      ed.exprStmt(u8Write),
      ed.exprStmt(dictClosureCall),
    ]);
    work.setTypeWords(tt.toWords(work.strings));

    work.addDecl("Box.@super", "", DECL_SUPER, baseTy, 0, NO_NODE, ownerOf(work, "Box"));
    const program = assembleProgramIndex([work]);
    runT5Bind(work, tt, program);

    assert.equal(collectReachableNodesByKind(work, HK_CALL_CLOSURE).length, 2); // this.#cb(7) + dictFnMap.run(...dynArgs)

    // class spread (a class is not a closed object type: a subclass instance may have more fields) copies own keys at run time through std's @lang copyDataProperties,
    // without writing static members one by one (#privB / #cb / helper are not own enumerable keys anyway)
    const clsSpreadPropSets = collectReachableNodesByKind(work, HK_PROP_SET).map((n) =>
      work.strings.get(readPropSetNameId(work, work.at(n, HK_PROP_SET))),
    );
    assert.deepEqual(clsSpreadPropSets, []);
    assert.equal(langCalls(work, "copyDataProperties").length, 1);

    // generic spread genFn<string>(...dynArgs): slot 0 has target type strTy, the slot 1 slice returns string[]
    const genBlock = asExprId(work.slotA(work.rootAt(1)));
    const genCall = readBlockExprValue(work, genBlock);
    assert.equal(work.kindOf(genCall), HK_CALL_DIRECT);
    assert.equal(work.typeOf(readCallArgAt(work, genCall, 0)), strTy);
    assert.equal(work.typeOf(readCallArgAt(work, genCall, 1)), tt.internArray(strTy, false));

    // new RegExp -> @lang regexFromPattern, u8[0] = 255 -> @lang typedArraySet
    assert.equal(langOf(work, asExprId(work.slotA(work.rootAt(2)))), "regexFromPattern");
    assert.equal(langOf(work, asExprId(work.slotA(work.rootAt(3)))), "taSetU8");

    // super(...dynArgs) in Box.constructor expanded into a 1-argument HK_SUPER_CTOR wrapped in HK_BLOCK_EXPR
    const ctorBody = work.getDecl(defRefIndex(boxCtorRef)).bodyNode;
    const superStmtExpr = asExprId(work.slotA(readSliceAt(work, ctorBody, 0)));
    assert.equal(work.kindOf(superStmtExpr), HK_BLOCK_EXPR);
    const loweredSuperCtor = readBlockExprValue(work, superStmtExpr);
    assert.equal(work.kindOf(loweredSuperCtor), HK_SUPER_CTOR);
    assert.equal(readCallArgCount(work, loweredSuperCtor), 1);

    finalizeMockT6AndVerifyHir(work, tt);
    assert.equal(baseClsRef > 0 && HK_BLOCK > 0 && HK_IF > 0 && HK_LIT_NULL > 0 && HK_LIT_UNDEF > 0 && VAR_LET > 0, true);
  });
});

describe("fe/passes/t5-bind: .call / .apply / .bind / Reflect.apply and compound component lowering", () => {
  it("desugars Scenario A (this-free fn.call/apply/bind & Reflect.apply with undefined/null/void 0) and Scenario B (same-origin x.m / this.m) with explicit receiver snapshots", () => {
    const stdMod = makeModuleKey("std", "lib/lib.es2015.reflect.d.ts");
    const stdSeg = WorkSeg.createEmpty(stdMod);
    const stdTt = new TypeTable();
    const stdReflectTy = stdTt.internIface(makeDefKey(stdMod, "Reflect"), []);
    const stdReflectRef = stdSeg.addDecl("Reflect", "Reflect", DECL_GLOBAL, stdReflectTy, 0, NO_NODE);
    stdSeg.addExport("Reflect", stdReflectRef);
    stdSeg.setTypeWords(stdTt.toWords(stdSeg.strings));

    const { modKey, work, tt, ed, tb } = makeSimpleModule("app", "d31_calls.ts");
    const numTy = tt.internNumber();
    const strTy = tt.internString();
    const unkTy = tt.internUnknown();
    const undefTy = tt.internUndefined();
    const nullTy = tt.internNull();
    const anyArrTy = tt.internArray(unkTy, false);

    // binary signature (a: number, b: number) => number, and the unary signature (b: number) => number after binding the first argument
    const add2Sig = tt.internFunc([{
      params: [
        { name: "a", type: numTy, optional: false, rest: false },
        { name: "b", type: numTy, optional: false, rest: false },
      ],
      returnType: numTy,
    }]);
    const unarySig = tt.internFunc([{
      params: [{ name: "b", type: numTy, optional: false, rest: false }],
      returnType: numTy,
    }]);

    // static function staticAdd(a, b)
    const staticAddRef = work.addDecl("staticAdd", "staticAdd", DECL_FUNC, add2Sig, 0, ed.block([ed.returnStmt(ed.litNum(numTy, 0))]));
    const staticAddBind = work.addBind("staticAdd", add2Sig, BIND_FUNC, staticAddRef);

    // closure parameter fn(a, b) and the dynamic argument array dynArgs
    const fnBind = work.addBind("fn", add2Sig, BIND_PARAM);
    const dynArgsBind = work.addBind("dynArgs", anyArrTy, BIND_PARAM);

    // import Reflect
    const reflectTy = tt.internIface(makeDefKey(stdMod, "Reflect"), []);
    const reflectImp = work.addImport(stdMod, "Reflect", 1, reflectTy);
    const reflectBind = work.addBind("Reflect", reflectTy, BIND_IMPORT, reflectImp);

    // class Accum { add(a, b): number; makeBound(): (b: number) => number { return this.add.bind(this, 7); } }
    const accumDef = makeDefKey(modKey, "Accum");
    const accumTy = tt.internClass(accumDef, []);
    work.addDecl("Accum", "Accum", DECL_CLASS, accumTy, 0, NO_NODE);
    work.addDecl("Accum.add", "add", DECL_METHOD, add2Sig, 0, ed.block([ed.returnStmt(ed.litNum(numTy, 0))]), ownerOf(work, "Accum"));
    const makeBoundSig = tt.internFunc([{ params: [], returnType: unarySig }]);
    const thisBindCall = tb.call(
      unarySig,
      ed.prop(unkTy, ed.prop(add2Sig, ed.thisExpr(accumTy), work.internStr("add")), work.internStr("bind")),
      [ed.thisExpr(accumTy), ed.litNum(numTy, 7)],
    );
    const makeBoundRef = work.addDecl("Accum.makeBound", "makeBound", DECL_METHOD, makeBoundSig, 0, ed.block([ed.returnStmt(thisBindCall)]), ownerOf(work, "Accum"));

    // ordinary non-function class Socket { bind(addr: string | null): number }: socket.bind(null) must never be taken for Function.prototype.bind
    const sockDef = makeDefKey(modKey, "Socket");
    const sockTy = tt.internClass(sockDef, []);
    const sockBindSig = tt.internFunc([{ params: [{ name: "addr", type: tt.internUnion([strTy, nullTy]), optional: false, rest: false }], returnType: numTy }]);
    work.addDecl("Socket", "Socket", DECL_CLASS, sockTy, 0, NO_NODE);
    work.addDecl("Socket.bind", "bind", DECL_METHOD, sockBindSig, 0, ed.block([ed.returnStmt(ed.litNum(numTy, 0))]), ownerOf(work, "Socket"));

    const accBind = work.addBind("acc", accumTy, BIND_LET);
    const sockBind = work.addBind("socket", sockTy, BIND_PARAM);

    // ---- scenario A ----
    // A1: staticAdd.call(undefined, 1, 2) -> HK_CALL_DIRECT(staticAddRef, [1, 2])
    const sA1 = tb.call(
      numTy,
      ed.prop(unkTy, tb.ident(add2Sig, staticAddBind), work.internStr("call")),
      [ed.litUndef(undefTy), ed.litNum(numTy, 1), ed.litNum(numTy, 2)],
    );
    // A2: fn.call(void 0, 3, 4) -> HK_CALL_CLOSURE(fn, [3, 4])
    const sA2 = tb.call(
      numTy,
      ed.prop(unkTy, tb.ident(add2Sig, fnBind), work.internStr("call")),
      [ed.unary(undefTy, UOP_VOID, ed.litNum(numTy, 0)), ed.litNum(numTy, 3), ed.litNum(numTy, 4)],
    );
    // A3: fn.apply(null, dynArgs) -> spreadArgsPlan + HK_CALL_CLOSURE
    const sA3 = tb.call(
      numTy,
      ed.prop(unkTy, tb.ident(add2Sig, fnBind), work.internStr("apply")),
      [ed.litNull(nullTy), tb.ident(anyArrTy, dynArgsBind)],
    );
    // A4: Reflect.apply(staticAdd, undefined, dynArgs) -> spreadArgsPlan + HK_CALL_DIRECT(staticAddRef)
    const sA4 = tb.call(
      numTy,
      ed.prop(unkTy, tb.ident(reflectTy, reflectBind), work.internStr("apply")),
      [tb.ident(add2Sig, staticAddBind), ed.litUndef(undefTy), tb.ident(anyArrTy, dynArgsBind)],
    );
    // A5: fn.bind(undefined, 10) -> snapshot HK_BLOCK_EXPR { const $fn = fn; const $a0 = 10; ($bp0) => $fn($a0, $bp0) }
    const sA5 = tb.call(
      unarySig,
      ed.prop(unkTy, tb.ident(add2Sig, fnBind), work.internStr("bind")),
      [ed.litUndef(undefTy), ed.litNum(numTy, 10)],
    );

    // ---- scenario B ----
    // Acc.add.call(acc, 5, 6)
    const sB1 = tb.call(
      numTy,
      ed.prop(unkTy, ed.prop(add2Sig, tb.ident(accumTy, accBind), work.internStr("add")), work.internStr("call")),
      [tb.ident(accumTy, accBind), ed.litNum(numTy, 5), ed.litNum(numTy, 6)],
    );
    // Acc.add.apply(acc, dynArgs)
    const sB2 = tb.call(
      numTy,
      ed.prop(unkTy, ed.prop(add2Sig, tb.ident(accumTy, accBind), work.internStr("add")), work.internStr("apply")),
      [tb.ident(accumTy, accBind), tb.ident(anyArrTy, dynArgsBind)],
    );
    // Acc.add.bind(acc, 99) -> read-only snapshot HK_BLOCK_EXPR { const $fn = acc.add; const $self = acc; const $a0 = 99; ($bp0) => $fn.call($self, $a0, $bp0) } (no box even if acc is reassigned later)
    const sB3 = tb.call(
      unarySig,
      ed.prop(unkTy, ed.prop(add2Sig, tb.ident(accumTy, accBind), work.internStr("add")), work.internStr("bind")),
      [tb.ident(accumTy, accBind), ed.litNum(numTy, 99)],
    );
    // N1: socket.bind(null) -> ordinary instance method call HK_CALL_METHOD(socket, "bind", [null])
    const sNeg = tb.call(
      numTy,
      ed.prop(sockBindSig, tb.ident(sockTy, sockBind), work.internStr("bind")),
      [ed.litNull(nullTy)],
    );

    // wrapped in an outer function, also testing that rewriting let acc after .bind still allocates no box for the snapshot
    const hostFnSig = tt.internFunc([{
      params: [
        { name: "fn", type: add2Sig, optional: false, rest: false },
        { name: "dynArgs", type: anyArrTy, optional: false, rest: false },
        { name: "socket", type: sockTy, optional: false, rest: false },
        { name: "initAcc", type: accumTy, optional: false, rest: false },
        { name: "otherAcc", type: accumTy, optional: false, rest: false },
      ],
      returnType: numTy,
    }]);
    const initAccBind = work.addBind("initAcc", accumTy, BIND_PARAM);
    const otherAccBind = work.addBind("otherAcc", accumTy, BIND_PARAM);
    const boundVarBind = work.addBind("boundFn", unarySig, BIND_CONST);

    const hostBody = ed.block([
      ed.letStmt(accBind, tb.ident(accumTy, initAccBind), VAR_LET),
      ed.exprStmt(sA1),
      ed.exprStmt(sA2),
      ed.exprStmt(sA3),
      ed.exprStmt(sA4),
      ed.exprStmt(sA5),
      ed.exprStmt(sB1),
      ed.exprStmt(sB2),
      ed.letStmt(boundVarBind, sB3, VAR_CONST),
      // rewrite the mutable let acc = otherAcc after .bind
      ed.exprStmt(tb.assign(accumTy, AOP_ASSIGN, tb.ident(accumTy, accBind), tb.ident(accumTy, otherAccBind))),
      ed.exprStmt(sNeg),
      ed.returnStmt(tb.call(numTy, tb.ident(unarySig, boundVarBind), [ed.litNum(numTy, 1)])),
    ]);
    const hostRef = work.addDecl("testHost", "testHost", DECL_FUNC, hostFnSig, 0, hostBody);
    for (const pb of [fnBind, dynArgsBind, sockBind, initAccBind, otherAccBind]) {
      // the parameters belong to testHost
      assert.ok(pb > 0);
    }
    work.setTypeWords(tt.toWords(work.strings));

    const program = assembleProgramIndex([stdSeg, work]);
    runT5Bind(work, tt, program);
    assertT5Eliminated(work);
    assert.equal(collectReachableNodesByKind(work, HK_CALL_CLOSURE).length, 8); // A2, A3, A5, B1–3, this.add.bind, boundFn

    const afterHostBody = work.getDecl(defRefIndex(hostRef)).bodyNode;
    // A1 -> HK_CALL_DIRECT(staticAddRef, [1, 2])
    const eA1 = asExprId(work.slotA(readSliceAt(work, afterHostBody, 1)));
    assert.equal(work.kindOf(eA1), HK_CALL_DIRECT);
    assert.equal(readCallDirectDef(work, eA1), staticAddRef);
    assert.equal(readCallArgCount(work, eA1), 2);

    // A2 -> HK_CALL_CLOSURE(fn, [3, 4])
    const eA2 = asExprId(work.slotA(readSliceAt(work, afterHostBody, 2)));
    assert.equal(work.kindOf(eA2), HK_CALL_CLOSURE);
    assert.equal(readCallArgCount(work, eA2), 2);

    // A3 & A4 -> spreadArgsPlan HK_BLOCK_EXPR
    const eA3 = asExprId(work.slotA(readSliceAt(work, afterHostBody, 3)));
    const eA4 = asExprId(work.slotA(readSliceAt(work, afterHostBody, 4)));
    // spread into an indirect call no longer splits by static signature: the whole spread is the last argument, FLAG_CALL_SPREAD
    const callA3 = work.kindOf(eA3) === HK_BLOCK_EXPR ? readBlockExprValue(work, eA3) : eA3;
    assert.equal(work.kindOf(callA3), HK_CALL_CLOSURE);
    assert.equal(work.flagsOf(callA3) & FLAG_CALL_SPREAD, FLAG_CALL_SPREAD);
    assert.equal(work.kindOf(eA4), HK_BLOCK_EXPR);
    assert.equal(work.kindOf(readBlockExprValue(work, eA4)), HK_CALL_DIRECT);

    // A5 -> HK_BLOCK_EXPR { const $fn = fn; const $barg = 10; @lang boundFunction(TK_ARROW_FN, $fn, 1) }: the bound function's own length
    // is set per instance from the target (std __rt_boundFunction)
    const eA5 = asExprId(work.slotA(readSliceAt(work, afterHostBody, 5)));
    assert.equal(work.kindOf(eA5), HK_BLOCK_EXPR);
    assert.equal(readBlockExprStmtsLen(work, eA5), 2);
    const boundCall = readBlockExprValue(work, eA5);
    assert.equal(work.kindOf(boundCall), HK_CALL_DIRECT);
    assert.equal(langOf(work, boundCall), "boundFunction");
    assert.equal(readCallArgCount(work, boundCall), 3);
    assert.equal(work.kindOf(readCallArgAt(work, boundCall, 0)), TK_ARROW_FN);
    assert.equal(readLitNum(work, work.at(readCallArgAt(work, boundCall, 2), HK_LIT_NUM)), 1);

    // The property read precedes the receiver snapshot. Both call and apply use those exact values.
    for (const [index, spread] of [[6, false], [7, true]]) {
      const block = asExprId(work.slotA(readSliceAt(work, afterHostBody, index)));
      assert.equal(work.kindOf(block), HK_BLOCK_EXPR);
      const fn = readBlockExprStmtsAt(work, block, 0);
      const recv = readBlockExprStmtsAt(work, block, 1);
      const prop = readLetInit(work, fn);
      assert.equal(work.kindOf(prop), HK_PROP);
      assert.equal(work.strings.get(readPropNameId(work, prop)), "add");
      assert.equal(work.slotA(readPropObject(work, prop)), accBind);
      assert.equal(work.slotA(readLetInit(work, recv)), accBind);
      const call = readBlockExprValue(work, block);
      assert.equal(work.kindOf(call), HK_CALL_CLOSURE);
      assert.equal(work.slotA(readCallClosureCallee(work, call)), readLetBinding(work, fn));
      assert.equal(work.flagsOf(call) & FLAG_CALL_THIS, FLAG_CALL_THIS);
      assert.equal(work.slotA(readCallArgAt(work, call, 0)), readLetBinding(work, recv));
      assert.equal(readCallArgCount(work, call), spread ? 2 : 3);
      assert.equal(work.flagsOf(call) & FLAG_CALL_SPREAD, spread ? FLAG_CALL_SPREAD : 0);
    }
    const explicit = collectReachableNodesByKind(work, HK_CALL_CLOSURE)
      .filter(call => (work.flagsOf(call) & FLAG_CALL_THIS) !== 0);
    assert.equal(explicit.length, 4); // this.add.bind + B1 + B2 + B3

    // N1: socket.bind(null) stays HK_CALL_METHOD(socket, "bind", [null])
    const eNeg = asExprId(work.slotA(readSliceAt(work, afterHostBody, 10)));
    assert.equal(work.kindOf(eNeg), HK_CALL_METHOD);
    assert.equal(work.strings.get(asStrId(readCallRecvMember(work, eNeg))), "bind");
    assert.equal(readCallArgCount(work, eNeg), 1);

    // let the real downstream runT6Closures lower the synthesized TK_ARROW_FN into HK_CLOSURE, and check zero HK_BOX_NEW + verifyHirSeg passes
    runT6Closures(work, { types: tt, program });
    const hirSeg = compactWorkSeg(work, "hir");
    const ver = verifyHirSeg(hirSeg);
    assert.equal(ver.ok, true, JSON.stringify(ver.diagnostics));

    const closures = collectReachableNodesByKind(work, HK_CLOSURE);
    assert.equal(closures.length, 3); // A5 + B3 + Accum.makeBound(this.add.bind(this, 7))
    const captureGets = collectReachableNodesByKind(work, HK_CAPTURE_GET);
    assert.equal(captureGets.length >= 6, true);
    const boxes = collectReachableNodesByKind(work, HK_BOX_NEW);
    assert.equal(boxes.length, 0, "Snapshot HK_LET(VAR_CONST) in .bind must never allocate heap boxes even when let acc is mutated later");
    assert.equal(makeBoundRef > 0, true);
  });

  it("supports compound component callable TY_OBJECT: Button(props) -> HK_CALL_CLOSURE, Button.Group -> HK_PROP, and Button.Group(gProps) -> HK_CALL_CLOSURE", () => {
    const { work, tt, ed, tb } = makeSimpleModule("app", "compound_button.ts");
    const strTy = tt.internString();
    const numTy = tt.internNumber();
    const propsTy = tt.internObject({ members: [{ name: "label", type: strTy }] });
    const gPropsTy = tt.internObject({ members: [{ name: "cols", type: numTy }] });
    const vnodeTy = tt.internObject({ members: [{ name: "html", type: strTy }] });
    const groupFnTy = tt.internFunc([{ params: [{ name: "gp", type: gPropsTy, optional: false, rest: false }], returnType: vnodeTy }]);
    const buttonCompTy = tt.internObject({
      members: [{ name: "Group", type: groupFnTy }],
      callSignatures: [{ params: [{ name: "p", type: propsTy, optional: false, rest: false }], returnType: vnodeTy }],
    });

    const btnBind = work.addBind("Button", buttonCompTy, BIND_CONST);
    const pBind = work.addBind("p", propsTy, BIND_PARAM);
    const gpBind = work.addBind("gp", gPropsTy, BIND_PARAM);

    // 1. Button(p) -> HK_CALL_CLOSURE
    const callButton = tb.call(vnodeTy, tb.ident(buttonCompTy, btnBind), [tb.ident(propsTy, pBind)]);
    // 2. const g = Button.Group -> HK_PROP(Button, "Group")
    const readGroup = ed.prop(groupFnTy, tb.ident(buttonCompTy, btnBind), work.internStr("Group"));
    // 3. Button.Group(gp) -> HK_CALL_CLOSURE(HK_PROP(Button, "Group"), [gp]) (never a HK_CALL_METHOD with this)
    const callButtonGroup = tb.call(
      vnodeTy,
      ed.prop(groupFnTy, tb.ident(buttonCompTy, btnBind), work.internStr("Group")),
      [tb.ident(gPropsTy, gpBind)],
    );

    work.setRoots([
      ed.exprStmt(callButton),
      ed.exprStmt(readGroup),
      ed.exprStmt(callButtonGroup),
    ]);
    work.setTypeWords(tt.toWords(work.strings));

    const program = assembleProgramIndex([work]);
    runT5Bind(work, tt, program);

    const r0 = asExprId(work.slotA(work.rootAt(0)));
    assert.equal(work.kindOf(r0), HK_CALL_CLOSURE);

    const r1 = asExprId(work.slotA(work.rootAt(1)));
    assert.equal(work.kindOf(r1), HK_PROP);
    assert.equal(work.strings.get(readPropNameId(work, r1)), "Group");

    const r2 = asExprId(work.slotA(work.rootAt(2)));
    assert.equal(work.kindOf(r2), HK_CALL_CLOSURE);
    const r2Callee = readCallClosureCallee(work, r2);
    assert.equal(work.kindOf(r2Callee), HK_PROP);
    assert.equal(work.strings.get(readPropNameId(work, r2Callee)), "Group");

    finalizeMockT6AndVerifyHir(work, tt);
  });
});

 it("typed-array binding preserves all nine kinds and dispatches mixed unions", () => {
  const tt = new TypeTable();
  const program = assembleProgramIndex([]);
  const types = [];
  for (const [key, spec] of STDLIB_INTRINSIC_TABLE) {
    if (spec.action !== "typed-array-class") continue;
    const type = tt.internClass(key, []);
    types.push(type);
    assert.equal(typedArrayAccessLang(tt, program, undefined, type, false), `taGet${spec.elemKind.toUpperCase()}`);
    assert.equal(typedArrayAccessLang(tt, program, undefined, type, true), `taSet${spec.elemKind.toUpperCase()}`);
  }
  assert.equal(types.length, 9);
  assert.equal(typedArrayAccessLang(tt, program, undefined, tt.internUnion(types), false), "typedArrayGet");
  assert.equal(typedArrayAccessLang(tt, program, undefined, tt.internUnion(types), true), "typedArraySet");
});

it("declaration type lookup scans imports once per T5 pass", async () => {
  const { T5Base } = await import("../src/fe/passes/t5/t5-base.ts");
  class Probe extends T5Base { lookup(decl) { return this.ensureLocalTypeForDecl(decl); } }
  const foreign = WorkSeg.createEmpty(makeModuleKey("app", "foreign.ts"), "tir");
  const num = foreign.types.internNumber();
  foreign.addDecl("n", "n", DECL_GLOBAL, num);
  const work = WorkSeg.createEmpty(makeModuleKey("app", "local.ts"), "tir");
  const localNum = work.types.internNumber();
  work.addImport(foreign.moduleKey, "n", IMP_VALUE, localNum);
  const program = assembleProgramIndex(new Map([[foreign.moduleKey, compactWorkSeg(foreign, "tir")], [work.moduleKey, compactWorkSeg(work, "tir")]]));
  const probe = new Probe(work, work.types, program);
  const decl = program.decls.resolveAndGet(makeDefKey(foreign.moduleKey, "n"));
  let reads = 0;
  const getImport = work.getImport.bind(work);
  work.getImport = (i) => { reads++; return getImport(i); };
  for (let i = 0; i < 50; i++) assert.equal(probe.lookup(decl), localNum);
  assert.equal(reads, 1);
});


it("checks named dictionary reads through the same language item as bracket reads", () => {
  const { work, tt, ed, tb } = makeSimpleModule("app", "dict-read.ts");
  const number = tt.internNumber();
  const unknown = tt.internUnknown();
  const dict = tt.internObject({ members: [], stringIndex: { valueType: number, readonly: false } });
  const bind = work.addBind("dict", dict, BIND_PARAM);
  work.setRoots([ed.exprStmt(ed.prop(number, tb.ident(dict, bind), work.internStr("bad")))]);
  work.setTypeWords(tt.toWords(work.strings));
  const program = assembleProgramIndex([work]);
  const fn = tt.internFunc([{ params: [], returnType: unknown }]);
  runT5Bind(work, tt, program, { langItem: (w, _t, name) => ({ ref: w.addImport(TEST_STD, name, IMP_FUNC, fn), type: fn }) });
  assert.equal(langCalls(work, "getProperty").length, 1);
  const checks = collectReachableNodesByKind(work, HK_CONVERT);
  assert.equal(checks.length, 1);
  assert.equal(readConvertKind(work, work.at(checks[0], HK_CONVERT)), CONV_CHECK);
});

it("makeLangCall: a lang item without a single-signature function type is an ICE, never an unchecked call", () => {
  const { work, tt } = tirFixture(makeModuleKey("app", "lang-ice.ts"));
  const ed = createHirEditor(work);
  const untyped = makeLangCall(work, tt, ed, (w, _t, name) => ({ ref: w.addImport(TEST_STD, name, IMP_FUNC, NO_TYPE), type: NO_TYPE }));
  assert.throws(() => untyped("getProperty", tt.internNumber(), []), /\[ICE\].*@lang getProperty/);
  const typed = makeLangCall(work, tt, ed, testLangItem);
  const call = typed("getProperty", tt.internNumber(), []);
  assert.equal(work.kindOf(call), HK_CONVERT);
  assert.equal(readConvertKind(work, work.at(call, HK_CONVERT)), CONV_CHECK);
});

describe("discarded thisArg", () => {
  for (const kind of [BIND_CONST, BIND_IMPORT, BIND_CLASS, BIND_FUNC, BIND_LET, BIND_PARAM]) {
    it("retains void binding reads before TDZ analysis, kind=" + kind, () => {
      const { work, tt, tb, ed } = makeSimpleModule();
      const num = tt.internNumber();
      const read = tb.ident(num, work.addBind("x", num, kind));
      const effect = value => extractVoidSideEffectExprInSeg(work, ed.unary(tt.internUndefined(), UOP_VOID, value));
      assert.equal(effect(read), read);
      assert.equal(effect(ed.litNum(num, 0)), undefined);
      const checked = ed.convert(num, CONV_CHECK, ed.litUndef(tt.internUndefined()));
      assert.equal(effect(checked), checked);
    });
  }
  it("only widening may expose a literal nullish receiver", () => {
    const { work, tt, ed } = makeSimpleModule();
    for (const conv of [CONV_CHECK, CONV_COERCE, CONV_WIDEN]) {
      const arg = ed.convert(tt.internUnknown(), conv, ed.litNull(tt.internNull()));
      assert.equal(isStaticNullOrUndefInSeg(work, arg), conv === CONV_WIDEN);
    }
  });
});
