import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  LTRE_MAGIC_U32,
  NO_TYPE,
  NO_NODE,
  asExpansionId,
  asLocalTypeId,
  asNodeId,
  makeModuleKey,
  viewDataView,
  viewUint8,
} from "../src/hir/ids.ts";
import {
  ALLOW_BOTH,
  ALL_SHAPES,
  BOP_ADD,
  BOP_MUL,
  CAT_CLAUSE,
  CAT_EXPR,
  CAT_OBJ_ENTRY,
  CAT_PAT,
  CAT_STMT,
  CONV_COERCE,
  CONV_WIDEN,
  HK_BLOCK,
  HK_LIT_NUM,
  HK_LIT_STR,
  LOP_NULLISH,
  NODE_KIND_COUNT,
  SCHEMA_LIST,
  SH_BINARY,
  SH_BITS64,
  SH_CALL,
  SH_CALL_RECV,
  SH_HEAD_SLICE,
  SH_NODE_STR,
  SH_NONE,
  SH_SCALAR1,
  SH_SLICE,
  SH_STRUCT,
  SH_UNARY,
  TK_CLASS_DECL,
  TK_CLASS_EXPR,
  UOP_NEG,
  VAR_CONST,
  VAR_LET,
  isAllowedInHir,
  isAllowedInTir,
  isHirOnlyKind,
  isSharedKind,
  isTirOnlyKind,
  schemaOf,
} from "../src/hir/schema.ts";
import {
  BIND_CONST,
  BIND_LET,
  DECL_FUNC,
  DECL_GLOBAL,
  IMP_FUNC,
  WorkSeg,
} from "../src/hir/tree/segment.ts";
import {
  atNode,
  freeSubtree,
  inferExprType,
  withNodeOrigin,
  createHirEditor,
  createTirBuilder,
  emitHeadSlice,
  forEachChild,
  isNode,
  joinF64,
  mapChildrenInPlace,
  readBinaryLeft,
  readBinaryOp,
  readBinaryRight,
  readCallArgAt,
  readCallArgCount,
  readCallRecvMember,
  readCallTypeArgAt,
  readCallTypeArgCount,
  readCondElse,
  readCondTest,
  readCondThen,
  readHeadSliceAt,
  readHeadSliceLen,
  readLitBigInt,
  readLitBool,
  readLitNum,
  readLitNumHi,
  readLitNumLo,
  readLitStr,
  readPropNameId,
  readPropObject,
  readSetTargetType,
  readSliceAt,
  readSliceLen,
  readUnaryOp,
  readUnaryOperand,
  splitF64,
} from "../src/hir/tree/ops.ts";
import {
  compactWorkSeg,
  decodeTreeSeg,
  encodeTreeSeg,
} from "../src/hir/wire/wire.ts";
import { dumpTreeSeg } from "../src/hir/tree/dump.ts";

const EXPECTED_TIR_ONLY = [
  "TK_NO_SUB_TEMPLATE", "TK_TEMPLATE", "TK_TAGGED_TEMPLATE", "TK_REGEX",
  "TK_IDENT", "TK_PRIVATE_NAME", "TK_SUPER_PROP",
  "TK_DELETE", "TK_UPDATE", "TK_ASSIGN", "TK_ASSIGN_LOGICAL", "TK_TYPE_ASSERT",
  "TK_OPT_CHAIN", "TK_OPT_PROP", "TK_OPT_ELEM", "TK_OPT_CALL",
  "TK_CALL", "TK_NEW", "TK_SPREAD", "TK_DYNAMIC_IMPORT",
  "TK_OBJ_SHORTHAND", "TK_OBJ_SPREAD", "TK_OBJ_METHOD", "TK_ARROW_FN", "TK_FN_EXPR", "TK_CLASS_EXPR",
  "TK_PAT_OBJECT", "TK_PAT_ARRAY", "TK_PAT_PROP", "TK_PAT_ELEM", "TK_PAT_ASSIGN",
  "TK_VAR_STMT", "TK_WHILE", "TK_DO_WHILE", "TK_FOR", "TK_FOR_OF",
  "TK_LABELED", "TK_FUNC_DECL", "TK_CLASS_DECL",
  "HK_OBJ_ACCESSOR", // kind 57, consumed by t6
  "TK_FOR_IN", // kind 96, numbered after the HIR kinds
  "TK_OBJ_COMPUTED", // kind 97 (FEREJECT)
  "TK_JSX_ELEM", "TK_JSX_FRAG", "TK_JSX_ATTR", "TK_JSX_SPREAD", // kinds 98..101 (consumed by t2-macro)
  "TK_DECORATOR", // kind 102 (consumed by t2-macro)
];

const EXPECTED_SHARED = [
  "HK_LIT_NUM", "HK_LIT_BIGINT", "HK_LIT_STR", "HK_LIT_BOOL", "HK_LIT_NULL", "HK_LIT_UNDEF",
  "HK_THIS", "HK_UNARY", "HK_BINARY", "HK_LOGICAL", "HK_COND", "HK_SEQ",
  "HK_PROP", "HK_ELEM", "HK_ARRAY_LIT", "HK_OBJECT_LIT", "HK_OBJ_PROP", "HK_SUPER_CTOR",
  "HK_AWAIT", "HK_YIELD",
  "HK_BLOCK", "HK_EXPR_STMT", "HK_IF", "HK_SWITCH", "HK_CASE", "HK_TRY", "HK_CATCH",
  "HK_BREAK", "HK_CONTINUE", "HK_RETURN", "HK_THROW",
];

const EXPECTED_HIR_ONLY = [
  "HK_LET", "HK_BLOCK_EXPR", "HK_LOOP",
  "HK_LOCAL_GET", "HK_LOCAL_SET", "HK_GLOBAL_GET", "HK_GLOBAL_SET", "HK_CAPTURE_GET", "HK_PROP_SET", "HK_ELEM_SET",
  "HK_TUPLE_LIT", "HK_STR_JOIN", "HK_CONVERT",
  "HK_CALL_DIRECT", "HK_CALL_METHOD", "HK_CALL_CLOSURE", "HK_CALL_SUPER", "HK_NEW_DIRECT", "HK_INTRINSIC",
  "HK_CLOSURE", "HK_BOX_NEW", "HK_BOX_GET", "HK_BOX_SET",
  "HK_INSTANCEOF",
];

it("preserves expansion and binding types when rebuilding a synthetic subtree", () => {
  const work = WorkSeg.createEmpty(makeModuleKey("app", "temp.ts"));
  const ed = createHirEditor(work);
  const ty = work.types.internNumber();
  const tmp = work.allocTemp("key", 3, ty);
  assert.equal(work.getBind(tmp.bind).name, "$key3");
  const expansion = asExpansionId(7);
  const source = work.withPosOrigin(42, NO_NODE, () =>
    work.withExpansion(expansion, () => ed.localGet(NO_TYPE, tmp.bind)));
  assert.equal(inferExprType(work, source), ty);
  const tree = withNodeOrigin(work, source, () => ed.exprStmt(source));
  assert.equal(work.posOf(tree), 42);
  assert.equal(work.originOf(tree), source);
  assert.equal(work.expansionOf(tree), expansion);
  freeSubtree(work, tree);
  assert.equal(work.kindOf(source), 0);
  assert.equal(work.kindOf(tree), 0);
});

describe("@typelith/compiler/hir SSOT Schema Verification", () => {
  it("strictly defines 102 unique node kinds (47 TIR-only + 31 Shared + 24 HIR-only, ALLOW_TIR=78, ALLOW_HIR=55)", () => {
    assert.equal(NODE_KIND_COUNT, 102);
    assert.equal(SCHEMA_LIST.length, 102);
    assert.equal(EXPECTED_TIR_ONLY.length, 47);
    assert.equal(EXPECTED_SHARED.length, 31);
    assert.equal(EXPECTED_HIR_ONLY.length, 24);

    const seenKinds = new Set();
    const seenNames = new Set();
    const shapesUsed = new Set();

    const tirOnlyNames = [];
    const sharedNames = [];
    const hirOnlyNames = [];
    let allowTirCount = 0;
    let allowHirCount = 0;

    let tirExprEntry = 0;
    let tirPat = 0;
    let tirStmt = 0;
    let sharedExprEntry = 0;
    let sharedStmtClause = 0;
    let hirStmt = 0;
    let hirExpr = 0;

    for (let i = 0; i < SCHEMA_LIST.length; i++) {
      const entry = SCHEMA_LIST[i];
      assert.equal(entry.kind, i + 1);
      assert.equal(schemaOf(entry.kind), entry);
      assert.ok(!seenKinds.has(entry.kind), `duplicate kind ${entry.kind}`);
      assert.ok(!seenNames.has(entry.name), `duplicate name ${entry.name}`);
      seenKinds.add(entry.kind);
      seenNames.add(entry.name);
      shapesUsed.add(entry.shape);

      if (isAllowedInTir(entry.kind)) allowTirCount++;
      if (isAllowedInHir(entry.kind)) allowHirCount++;

      if (isTirOnlyKind(entry.kind)) {
        assert.equal(entry.name.startsWith("TK_"), entry.name !== "HK_OBJ_ACCESSOR");
        tirOnlyNames.push(entry.name);
        if ((entry.category & (CAT_EXPR | CAT_OBJ_ENTRY)) !== 0) tirExprEntry++;
        else if (entry.category === CAT_PAT) tirPat++;
        else if (entry.category === CAT_STMT) tirStmt++;
      } else if (isSharedKind(entry.kind)) {
        assert.equal(entry.stageMask, ALLOW_BOTH);
        assert.ok(entry.name.startsWith("HK_"));
        sharedNames.push(entry.name);
        if ((entry.category & (CAT_EXPR | CAT_OBJ_ENTRY)) !== 0) sharedExprEntry++;
        else if ((entry.category & (CAT_STMT | CAT_CLAUSE)) !== 0) sharedStmtClause++;
      } else if (isHirOnlyKind(entry.kind)) {
        assert.ok(entry.name.startsWith("HK_"));
        hirOnlyNames.push(entry.name);
        if (entry.category === CAT_STMT) hirStmt++;
        else if (entry.category === CAT_EXPR) hirExpr++;
      } else {
        assert.fail(`Unexpected stageMask ${entry.stageMask} on ${entry.name}`);
      }

      if (entry.shape === SH_STRUCT) {
        assert.ok(entry.structLen >= 2 && entry.structLen <= 4, `${entry.name} structLen=${entry.structLen}`);
        assert.ok(entry.structNodeMask >= 0 && entry.structNodeMask < (1 << entry.structLen));
      } else {
        assert.equal(entry.structLen, 0);
        assert.equal(entry.structNodeMask, 0);
      }
    }

    assert.deepEqual(tirOnlyNames, EXPECTED_TIR_ONLY);
    assert.deepEqual(sharedNames, EXPECTED_SHARED);
    assert.deepEqual(hirOnlyNames, EXPECTED_HIR_ONLY);
    assert.equal(allowTirCount, 78);
    assert.equal(allowHirCount, 55);

    // count check of the fine-grained categories
    assert.equal(tirExprEntry, 32);
    assert.equal(tirPat, 5);
    assert.equal(tirStmt, 10);
    assert.equal(sharedExprEntry, 20);
    assert.equal(sharedStmtClause, 11);
    assert.equal(hirStmt, 2);
    assert.equal(hirExpr, 22);

    assert.equal(ALL_SHAPES.length, 11);
    for (const sh of ALL_SHAPES) {
      assert.ok(shapesUsed.has(sh), `Shape ${sh} should be used by at least one node`);
    }
  });

  it("enforces stage boundaries on TirNodeBuilder (forbids class creation) and HirEditor (only 55 ALLOW_HIR nodes)", () => {
    const work = WorkSeg.createEmpty(makeModuleKey("app", "src/main.ts"));
    const tirBuilder = createTirBuilder(work);
    const hirEditor = createHirEditor(work);

    assert.equal("classDecl" in tirBuilder, false);
    assert.equal("classExpr" in tirBuilder, false);
    assert.equal("letStmt" in tirBuilder, false);
    assert.equal("closure" in tirBuilder, false);

    assert.equal("objAccessor" in tirBuilder, true);
    assert.equal("objAccessor" in hirEditor, false);
    assert.equal("ident" in hirEditor, false);
    assert.equal("varStmt" in hirEditor, false);
    assert.equal("letStmt" in hirEditor, true);
    assert.equal("closure" in hirEditor, true);
  });
});

describe("All 11 Shapes, f64/BigInt Precision, forEachChild & mapChildrenInPlace", () => {
  it("preserves exact f64 bit patterns (-0, +0, NaN, custom NaN payload, subnormals) and BigInt precision", () => {
    const work = WorkSeg.createEmpty(makeModuleKey("app", "src/num.ts"), "hir");
    const ed = createHirEditor(work);
    const tNum = asLocalTypeId(1);
    const tBig = asLocalTypeId(2);

    const nNegZero = ed.litNum(tNum, -0);
    const nPosZero = ed.litNum(tNum, +0);
    const nNan = ed.litNum(tNum, Number.NaN);
    const nCustomNan = ed.litNumBits(tNum, 0x12345678, 0x7ff80042);
    const nPi = ed.litNum(tNum, Math.PI);
    const nSubnormal = ed.litNum(tNum, Number.MIN_VALUE);

    assert.ok(Object.is(readLitNum(work, nNegZero), -0));
    assert.ok(!Object.is(readLitNum(work, nNegZero), +0));
    assert.ok(Object.is(readLitNum(work, nPosZero), +0));
    assert.ok(Number.isNaN(readLitNum(work, nNan)));
    assert.equal(readLitNumLo(work, nCustomNan), 0x12345678);
    assert.equal(readLitNumHi(work, nCustomNan), 0x7ff80042);
    assert.ok(Number.isNaN(readLitNum(work, nCustomNan)));
    assert.equal(readLitNum(work, nPi), Math.PI);
    assert.equal(readLitNum(work, nSubnormal), Number.MIN_VALUE);

    const splitNeg0 = splitF64(-0);
    assert.ok(Object.is(joinF64(splitNeg0.lo, splitNeg0.hi), -0));

    // BigInt: inline 64 bits within i64, beyond i64 goes to the decimal string pool automatically
    const bSmall = ed.litBigInt(tBig, -9223372036854775808n);
    const bHuge = ed.litBigInt(tBig, 1234567890123456789012345678901234567890n);
    assert.equal(readLitBigInt(work, bSmall), -9223372036854775808n);
    assert.equal(readLitBigInt(work, bHuge), 1234567890123456789012345678901234567890n);
  });

  it("constructs, reads, traverses (forEachChild) and remaps (mapChildrenInPlace) all 11 Shapes accurately", () => {
    const work = WorkSeg.createEmpty(makeModuleKey("app", "src/shapes.ts"), "hir");
    const ed = createHirEditor(work);
    const tAny = asLocalTypeId(1);
    const tArg1 = asLocalTypeId(7);
    const tArg2 = asLocalTypeId(8);
    const fnDef = work.addDecl("helper", "helper", DECL_FUNC, tAny);
    const propStr = work.internStr("length");
    const mthStr = work.internStr("slice");

    // 1. SH_NONE
    const nNone = ed.thisExpr(tAny);
    // 2. SH_BITS64
    const nBits64 = ed.litNum(tAny, 42.5);
    // 3. SH_SCALAR1
    const nScalar1 = ed.litStr(tAny, "hello");
    const nBool = ed.litBool(tAny, true);
    // 4. SH_UNARY
    const nUnary = ed.unary(tAny, UOP_NEG, nBits64);
    // 5. SH_BINARY
    const nBinary = ed.binary(tAny, BOP_ADD, nUnary, nBits64);
    // 6. SH_NODE_STR
    const nNodeStr = ed.prop(tAny, nScalar1, propStr);
    // 7. SH_SLICE
    const nSlice = ed.arrayLit(tAny, [nNone, nBool, nNodeStr]);
    // 8a. SH_HEAD_SLICE (aIsNode = true: HK_BLOCK_EXPR)
    const s1 = ed.exprStmt(nBinary);
    const nHeadSliceNode = ed.blockExpr(tAny, [s1], nNodeStr);
    // 8b. SH_HEAD_SLICE (aIsNode = false: HK_CLOSURE)
    const nHeadSliceScalar = ed.closure(tAny, fnDef, [nBits64, nScalar1]);
    // 9. SH_CALL (aIsNode = false: HK_CALL_DIRECT, with targs that must NOT be visited as children!)
    const nCall = ed.callDirect(tAny, fnDef, [nBits64, nBool], [tArg1, tArg2]);
    // 10. SH_CALL_RECV (HK_CALL_METHOD, with receiver + member scalar + args + targs)
    const nCallRecv = ed.callMethod(tAny, nScalar1, mthStr, [nBits64], [tArg1]);
    // 11a. SH_STRUCT (aIsNode = true: HK_COND)
    const nStructNodeHead = ed.cond(tAny, nBool, nCall, nCallRecv);
    // 11b. SH_STRUCT (aIsNode = false: HK_PROP_SET)
    const nStructScalarHead = ed.propSet(tAny, nNone, propStr, nStructNodeHead, tArg1);
    const nElemWrite = ed.elemSet(tAny, nNone, nBool, nStructNodeHead, tArg2);

    assert.equal(schemaOf(work.kindOf(nNone)).shape, SH_NONE);
    assert.equal(schemaOf(work.kindOf(nBits64)).shape, SH_BITS64);
    assert.equal(schemaOf(work.kindOf(nScalar1)).shape, SH_SCALAR1);
    assert.equal(schemaOf(work.kindOf(nUnary)).shape, SH_UNARY);
    assert.equal(schemaOf(work.kindOf(nBinary)).shape, SH_BINARY);
    assert.equal(schemaOf(work.kindOf(nNodeStr)).shape, SH_NODE_STR);
    assert.equal(schemaOf(work.kindOf(nSlice)).shape, SH_SLICE);
    assert.equal(schemaOf(work.kindOf(nHeadSliceNode)).shape, SH_HEAD_SLICE);
    assert.equal(schemaOf(work.kindOf(nCall)).shape, SH_CALL);
    assert.equal(schemaOf(work.kindOf(nCallRecv)).shape, SH_CALL_RECV);
    assert.equal(schemaOf(work.kindOf(nStructNodeHead)).shape, SH_STRUCT);

    assert.equal(isNode(work, nScalar1, HK_LIT_STR), true);
    assert.equal(isNode(work, nScalar1, HK_LIT_NUM), false);
    assert.equal(atNode(work, nScalar1, HK_LIT_STR), nScalar1);
    assert.throws(() => atNode(work, nScalar1, HK_LIT_NUM), TypeError);

    assert.equal(readLitStr(work, nScalar1), "hello");
    assert.equal(readLitBool(work, nBool), true);
    assert.equal(readUnaryOp(work, nUnary), UOP_NEG);
    assert.equal(readUnaryOperand(work, nUnary), nBits64);
    assert.equal(readBinaryOp(work, nBinary), BOP_ADD);
    assert.equal(readBinaryLeft(work, nBinary), nUnary);
    assert.equal(readBinaryRight(work, nBinary), nBits64);
    assert.equal(readPropObject(work, nNodeStr), nScalar1);
    assert.equal(readPropNameId(work, nNodeStr), propStr);
    assert.equal(readSliceLen(work, nSlice), 3);
    assert.equal(readSliceAt(work, nSlice, 2), nNodeStr);
    assert.equal(readHeadSliceLen(work, nHeadSliceNode), 1);
    assert.equal(readHeadSliceAt(work, nHeadSliceNode, 0), s1);
    assert.equal(readCallArgCount(work, nCall), 2);
    assert.equal(readCallArgAt(work, nCall, 1), nBool);
    assert.equal(readCallTypeArgCount(work, nCall), 2);
    assert.equal(readCallTypeArgAt(work, nCall, 0), tArg1);
    assert.equal(readCallTypeArgAt(work, nCall, 1), tArg2);
    assert.equal(readCallRecvMember(work, nCallRecv), mthStr);
    assert.equal(readCondTest(work, nStructNodeHead), nBool);
    assert.equal(readCondThen(work, nStructNodeHead), nCall);
    assert.equal(readCondElse(work, nStructNodeHead), nCallRecv);

    Object.defineProperty(work, "extra", { get() { throw new Error("reader allocated an extra view"); } });

    const childrenOf = (id) => {
      const out = [];
      forEachChild(work, id, (c) => out.push(c));
      return out;
    };

    assert.deepEqual(childrenOf(nNone), []);
    assert.deepEqual(childrenOf(nBits64), []);
    assert.deepEqual(childrenOf(nScalar1), []);
    assert.deepEqual(childrenOf(nUnary), [nBits64]);
    assert.deepEqual(childrenOf(nBinary), [nUnary, nBits64]);
    assert.deepEqual(childrenOf(nNodeStr), [nScalar1]);
    assert.deepEqual(childrenOf(nSlice), [nNone, nBool, nNodeStr]);
    assert.deepEqual(childrenOf(nHeadSliceNode), [nNodeStr, s1]);
    assert.deepEqual(childrenOf(nHeadSliceScalar), [nBits64, nScalar1]);
    assert.deepEqual(childrenOf(nCall), [nBits64, nBool]);
    assert.deepEqual(childrenOf(nCallRecv), [nScalar1, nBits64]);
    assert.deepEqual(childrenOf(nStructNodeHead), [nBool, nCall, nCallRecv]);
    assert.deepEqual(childrenOf(nStructScalarHead), [nNone, nStructNodeHead]);
    assert.deepEqual(childrenOf(nElemWrite), [nNone, nBool, nStructNodeHead]);
    assert.equal(readSetTargetType(work, nStructScalarHead), tArg1);
    assert.equal(readSetTargetType(work, nElemWrite), tArg2);

    // mapChildrenInPlace replaces only child nodes and never touches the targs or member/prop scalars
    const replacement = ed.litNull(tAny);
    mapChildrenInPlace(work, nCallRecv, (c) => (c === nBits64 ? replacement : c));
    assert.deepEqual(childrenOf(nCallRecv), [nScalar1, replacement]);
    assert.equal(readCallRecvMember(work, nCallRecv), mthStr);
    assert.equal(readCallTypeArgAt(work, nCallRecv, 0), tArg1);
  });
});

describe("WorkSeg Nested Slices, Hole Reuse & Provenance Inheritance", () => {
  it("builds nested slices and reuses freed extra holes", () => {
    const work = WorkSeg.createEmpty(makeModuleKey("app", "src/scratch.ts"), "hir");
    const ed = createHirEditor(work);
    const tNum = asLocalTypeId(1);

    const first = ed.exprStmt(ed.litNum(tNum, 1));
    const innerArr = ed.arrayLit(tNum, [ed.litNum(tNum, 10), ed.litNum(tNum, 20)]);
    const midBlock = ed.block([ed.exprStmt(innerArr), ed.returnStmt(ed.litNum(tNum, 99))]);
    const outerStmts = [first, midBlock];
    assert.equal(outerStmts.length, 2);
    const outerBlock = ed.block(outerStmts);

    assert.equal(readSliceLen(work, outerBlock), 2);
    assert.equal(readSliceAt(work, outerBlock, 1), midBlock);
    assert.equal(readSliceLen(work, innerArr), 2);

    // replaceSliceNodes shrinks and grows in place and reuses holes
    const n1 = ed.litNum(tNum, 1);
    const n2 = ed.litNum(tNum, 2);
    const n3 = ed.litNum(tNum, 3);
    const n4 = ed.litNum(tNum, 4);
    const arr = ed.arrayLit(tNum, [n1, n2]);
    const initialOff = work.slotA(arr);

    // grow to 4 elements: the old slice of length 2 is released into the hole pool
    work.replaceSliceNodes(arr, [n1, n2, n3, n4]);
    assert.equal(readSliceLen(work, arr), 4);
    const extraLenAfterGrow = work.extra.length;

    // a new array of length 2 must reuse the 2-word hole just released; the total extra length does not grow
    const arrReused = ed.arrayLit(tNum, [n3, n4]);
    assert.equal(work.slotA(arrReused), initialOff);
    assert.equal(work.extra.length, extraLenAfterGrow);
  });

  it("propagates pos, origin (back to sealed TIR NodeId), and ExpansionId across multi-pass WorkSeg lowering", () => {
    const modKey = makeModuleKey("app", "src/origin.ts");
    const tirWork = WorkSeg.createEmpty(modKey, "tir");
    const tb = createTirBuilder(tirWork);
    const tNum = asLocalTypeId(1);
    const xBind = tirWork.addBind("x", tNum, BIND_LET);

    const lit = tirWork.withPosOrigin(120, NO_NODE, () => tb.litNum(tNum, 7));
    const idNode = tirWork.withPosOrigin(112, NO_NODE, () => tb.ident(tNum, xBind, tirWork.internStr("x")));
    const varStmt = tirWork.withPosOrigin(108, NO_NODE, () => tb.varStmt(VAR_LET, idNode, lit));
    tirWork.addRoot(varStmt);

    const sealedTir = compactWorkSeg(tirWork, "tir");
    const tirRootId = asNodeId(sealedTir.roots[0]);
    assert.equal(sealedTir.posOf(tirRootId), 108);
    assert.equal(sealedTir.originOf(tirRootId), tirRootId);

    // derive a WorkSeg from sealed TIR and simulate macro expansion and desugaring rewrites
    const work = WorkSeg.fromTir(sealedTir);
    const ed = createHirEditor(work);
    const expId = asExpansionId(3);
    work.hasMacroCalls = true;

    const loweredStmt = work.withOrigin(tirRootId, () =>
      work.withExpansion(expId, () => {
        const rhs = ed.binary(tNum, BOP_MUL, ed.litNum(tNum, 7), ed.litNum(tNum, 6));
        return ed.letStmt(xBind, rhs, VAR_LET);
      }),
    );
    work.freeNode(tirRootId);
    work.setRoots([loweredStmt]);

    const sealedHir = compactWorkSeg(work, "hir");
    const hirRootId = asNodeId(sealedHir.roots[0]);
    assert.equal(sealedHir.stage, "hir");
    assert.equal(sealedHir.hasMacroCalls, true);
    assert.equal(sealedHir.posOf(hirRootId), 108);
    assert.equal(sealedHir.originOf(hirRootId), tirRootId);
    assert.equal(sealedHir.expansionOf(hirRootId), expId);
  });
});

describe("compactWorkSeg Edit-History Independence & Stage/Cycle Guards", () => {
  it("produces 100% byte-for-byte identical LTRE output after heavy mutations/holes vs clean direct construction", () => {
    const modKey = makeModuleKey("app", "src/canonical.ts");
    const tNum = asLocalTypeId(1);
    const tStr = asLocalTypeId(2);
    const tBool = asLocalTypeId(3);

    function setupCommonTables(w) {
      w.internStr("greeting");
      w.internStr("count");
      const impLog = w.addImport(makeModuleKey("std", "console.ts"), "log", IMP_FUNC, tNum);
      const declMain = w.addDecl("run", "run", DECL_FUNC, tNum);
      w.addExport("run", declMain);
      const bCount = w.addBind("count", tNum, BIND_CONST);
      w.setTypeWords(new Int32Array([3, 101, 102, 103]));
      w.setLineStarts(new Uint32Array([0, 25, 58]));
      return { impLog, declMain, bCount };
    }

    // path A: a dirty work section after many out-of-order allocations, grow/shrink holes, in-place rewrites and subtree deletions
    const messy = WorkSeg.createEmpty(modKey, "hir");
    const messyIds = setupCommonTables(messy);
    const edM = createHirEditor(messy);

    // create dead nodes and extra fragmentation holes on purpose
    const dead1 = edM.arrayLit(tNum, [edM.litNum(tNum, 999), edM.litNum(tNum, 888), edM.litNum(tNum, 777)]);
    const dead2 = edM.strJoin(tStr, [edM.litStr(tStr, "greeting"), edM.litStr(tStr, "count")]);
    messy.replaceSliceNodes(dead1, [edM.litNum(tNum, 1)]);
    messy.freeNode(dead2);

    // build the right side first, then the left, with dead nodes in between and in-place rewrites
    const mRight = edM.litNum(tNum, 32);
    const dead3 = edM.unary(tNum, UOP_NEG, mRight);
    const mLeftPlaceholder = edM.litNum(tNum, 0);
    const mSum = edM.binary(tNum, BOP_ADD, mLeftPlaceholder, mRight);
    messy.freeNode(dead3);
    // rewrite mLeftPlaceholder in place into the real 10
    const tenBits = splitF64(10);
    messy.rewriteNode(mLeftPlaceholder, HK_LIT_NUM, 0, tNum, tenBits.lo, tenBits.hi);

    const mLet = edM.letStmt(messyIds.bCount, mSum, VAR_CONST);
    const mCall = edM.callDirect(tNum, messyIds.impLog, [edM.localGet(tNum, messyIds.bCount)], [tNum]);
    // put a wrong slice first, then shrink it into the final statement list
    const mFnBody = edM.block([edM.exprStmt(dead1), mLet, edM.exprStmt(mCall), edM.returnStmt(edM.localGet(tNum, messyIds.bCount))]);
    messy.replaceSliceNodes(mFnBody, [mLet, edM.exprStmt(mCall), edM.returnStmt(edM.localGet(tNum, messyIds.bCount))]);
    messy.freeNode(dead1);
    messy.setDeclBody(messyIds.declMain, mFnBody);

    const mTopIf = edM.ifStmt(edM.litBool(tBool, true), edM.exprStmt(edM.litStr(tStr, "greeting")));
    messy.addRoot(mTopIf);

    // path B: built directly from scratch as the final tree
    const clean = WorkSeg.createEmpty(modKey, "hir");
    const cleanIds = setupCommonTables(clean);
    const edC = createHirEditor(clean);

    const cSum = edC.binary(tNum, BOP_ADD, edC.litNum(tNum, 10), edC.litNum(tNum, 32));
    const cLet = edC.letStmt(cleanIds.bCount, cSum, VAR_CONST);
    const cCall = edC.callDirect(tNum, cleanIds.impLog, [edC.localGet(tNum, cleanIds.bCount)], [tNum]);
    const cFnBody = edC.block([cLet, edC.exprStmt(cCall), edC.returnStmt(edC.localGet(tNum, cleanIds.bCount))]);
    clean.setDeclBody(cleanIds.declMain, cFnBody);
    clean.addRoot(edC.ifStmt(edC.litBool(tBool, true), edC.exprStmt(edC.litStr(tStr, "greeting"))));

    // the text dumps of both already agree before compaction
    assert.equal(dumpTreeSeg(messy), dumpTreeSeg(clean));

    const segFromMessy = compactWorkSeg(messy, "hir");
    const segFromClean = compactWorkSeg(clean, "hir");

    const bytesMessy = viewUint8(segFromMessy.backing());
    const bytesClean = viewUint8(segFromClean.backing());

    assert.equal(segFromMessy.contentHash, segFromClean.contentHash);
    assert.equal(bytesMessy.byteLength, bytesClean.byteLength);
    assert.deepEqual(bytesMessy, bytesClean);
  });

  it("rejects leftover TIR-only nodes when compacting to stage 'hir'", () => {
    const work = WorkSeg.createEmpty(makeModuleKey("app", "src/bad-stage.ts"), "tir");
    const tb = createTirBuilder(work);
    const b = work.addBind("v", asLocalTypeId(1), BIND_LET);
    work.addRoot(tb.varStmt(VAR_LET, tb.ident(asLocalTypeId(1), b)));

    assert.throws(() => compactWorkSeg(work, "hir"), /TK_VAR_STMT/);
  });

  it("supports class TIR nodes in stage 'tir' and rejects cycles", () => {
    const work = WorkSeg.createEmpty(makeModuleKey("app", "src/cls.ts"), "tir");
    const clsDef = work.addDecl("Point", "Point", 2);
    const clsDecl = emitHeadSlice(work, TK_CLASS_DECL, asLocalTypeId(0), clsDef, [NO_NODE]);
    const clsExpr = emitHeadSlice(work, TK_CLASS_EXPR, asLocalTypeId(1), clsDef, [NO_NODE]);
    const tb = createTirBuilder(work);
    work.addRoot(clsDecl);
    work.addRoot(tb.exprStmt(clsExpr));

    const tirSeg = compactWorkSeg(work, "tir");
    assert.equal(tirSeg.roots.length, 2);

    // create a cycle by hand and check the compactor rejects it
    const cyc = WorkSeg.createEmpty(makeModuleKey("app", "src/cycle.ts"), "hir");
    const ed = createHirEditor(cyc);
    const u = ed.unary(asLocalTypeId(1), UOP_NEG, ed.litNum(asLocalTypeId(1), 1));
    cyc.setSlotA(u, u);
    cyc.addRoot(u);
    assert.throws(() => compactWorkSeg(cyc, "hir"), /cycle detected/);
  });
});

describe("LTRE Wire Format: 8-Byte Alignment, Unaligned Uint8Array & SharedArrayBuffer Zero-Copy", () => {
  it("rejects truncated, overlapping, misaligned, and unordered directory entries", () => {
    const work = WorkSeg.createEmpty(makeModuleKey("app", "sections.ts"), "hir");
    const bytes = viewUint8(compactWorkSeg(work, "hir").backing());
    for (const [offset, word, error] of [
      [24, 0xffffffff, /section directory truncated/],
      [48, 1, /section IDs not strictly increasing/],
      [40, 1, /not 8-byte aligned/],
      [40, 8, /out of bounds/],
    ]) {
      const corrupt = bytes.slice();
      new DataView(corrupt.buffer).setUint32(offset, word, true);
      assert.throws(() => decodeTreeSeg(corrupt), error);
    }
  });

  it("keeps all sections 8-byte aligned, decodes byteOffset=3 unaligned Uint8Array safely, and shares SharedArrayBuffer zero-copy", () => {
    const work = WorkSeg.createEmpty(makeModuleKey("std", "utf8.ts"), "hir");
    const ed = createHirEditor(work);
    const tStr = asLocalTypeId(1);
    const tNum = asLocalTypeId(2);

    work.setTypeWords(new Int32Array([11, 22, 33]));
    work.setLineStarts(new Uint32Array([0, 17, 42]));
    work.hasMacroCalls = true;

    const rootStmt = work.withExpansion(asExpansionId(9), () =>
      ed.returnStmt(
        ed.strJoin(tStr, [
          ed.litStr(tStr, "你好，Typelith 🚀"),
          ed.convert(tStr, CONV_COERCE, ed.litNum(tNum, -0)),
        ]),
      ),
    );
    work.addRoot(rootStmt);

    // 1) SharedArrayBuffer encoding and a true zero-copy view
    const sabSeg = compactWorkSeg(work, "hir", true);
    const sabBacking = sabSeg.backing();
    assert.ok(sabBacking.buffer instanceof SharedArrayBuffer);

    // check the wire magic and 8-byte alignment of all section offsets
    const dv = viewDataView(sabBacking);
    assert.equal(dv.getUint32(0, true), LTRE_MAGIC_U32);
    const secCount = dv.getUint32(24, true);
    assert.equal(secCount, 12); // all 10 mandatory sections + LINE_STARTS + EXPANSIONS
    for (let i = 0; i < secCount; i++) {
      const secOff = dv.getUint32(32 + i * 16 + 8, true);
      assert.equal(secOff & 7, 0, `Section #${i} offset ${secOff} must be 8-byte aligned`);
    }

    const zeroCopyDecoded = decodeTreeSeg(sabBacking);
    assert.equal(zeroCopyDecoded.backing().buffer, sabBacking.buffer);
    assert.equal(zeroCopyDecoded.nodes.buffer, sabBacking.buffer);
    assert.equal(zeroCopyDecoded.extra.buffer, sabBacking.buffer);
    assert.equal(zeroCopyDecoded.pos.buffer, sabBacking.buffer);
    assert.equal(zeroCopyDecoded.origin.buffer, sabBacking.buffer);
    assert.equal(zeroCopyDecoded.roots.buffer, sabBacking.buffer);
    assert.equal(zeroCopyDecoded.typeWords.buffer, sabBacking.buffer);
    assert.equal(zeroCopyDecoded.lineStarts?.buffer, sabBacking.buffer);
    assert.equal(zeroCopyDecoded.expansionWords.buffer, sabBacking.buffer);

    // 2) an unaligned pooled Uint8Array slice with byteOffset = 3 built on purpose: safe copy decode and idempotent re-encode
    const rawBytes = viewUint8(sabBacking);
    const unalignedPool = new ArrayBuffer(rawBytes.byteLength + 19);
    const unalignedSlice = new Uint8Array(unalignedPool, 3, rawBytes.byteLength);
    assert.equal(unalignedSlice.byteOffset, 3);
    unalignedSlice.set(rawBytes);

    const fromUnaligned = decodeTreeSeg(unalignedSlice);
    assert.notEqual(fromUnaligned.backing().buffer, unalignedPool);
    assert.equal(fromUnaligned.contentHash, sabSeg.contentHash);
    assert.equal(fromUnaligned.moduleKey, "std:utf8.ts");
    assert.deepEqual(fromUnaligned.typeWords, new Int32Array([11, 22, 33]));
    assert.deepEqual(fromUnaligned.lineStarts, new Uint32Array([0, 17, 42]));
    assert.equal(fromUnaligned.expansionOf(asNodeId(fromUnaligned.roots[0])), 9);
    assert.equal(dumpTreeSeg(fromUnaligned), dumpTreeSeg(sabSeg));

    const reEncoded = encodeTreeSeg(fromUnaligned, false);
    assert.deepEqual(viewUint8(reEncoded), rawBytes);
  });
});

describe("dumpTreeSeg Deterministic S-Expression Snapshot", () => {
  it("produces stable readable S-expression snapshots across types, flags, literals, and nested trees", () => {
    const work = WorkSeg.createEmpty(makeModuleKey("app", "src/snap.ts"), "hir");
    const ed = createHirEditor(work);
    const tBool = asLocalTypeId(1);
    const tNum = asLocalTypeId(2);
    const tStr = asLocalTypeId(3);

    const impFmt = work.addImport(makeModuleKey("std", "fmt.ts"), "format", IMP_FUNC, tStr);
    const bVal = work.addBind("val", tNum, BIND_LET);
    const fnCalc = work.addDecl("calc", "calc", DECL_FUNC, tStr);
    work.addExport("calc", fnCalc);

    const fnBody = ed.block([
      ed.letStmt(bVal, ed.litNum(tNum, -0), VAR_LET),
      ed.ifStmt(
        ed.litBool(tBool, false),
        ed.returnStmt(ed.litStr(tStr, "unreachable\nline")),
        ed.returnStmt(
          ed.callDirect(
            tStr,
            impFmt,
            [
              ed.logical(
                tNum,
                LOP_NULLISH,
                ed.localGet(tNum, bVal),
                ed.convert(tNum, CONV_WIDEN, ed.litNum(tNum, Number.NaN)),
              ),
            ],
            [tNum],
          ),
        ),
      ),
    ]);
    work.setDeclBody(fnCalc, fnBody);
    work.addRoot(ed.exprStmt(ed.litBigInt(tNum, 42n)));

    const seg = compactWorkSeg(work, "hir");
    const actual = dumpTreeSeg(seg);

    const expected = [
      '(segment "app:src/snap.ts" stage=hir',
      "  (imports",
      '    (import #0 "std:fmt.ts#format" kind=2 :t3)',
      "  )",
      "  (exports",
      '    (export "calc" target=decl#0("calc") flags=0)',
      "  )",
      "  (binds",
      '    (bind b1 "val" :t2 kf=1)',
      "  )",
      "  (decls",
      '    (decl #0 "calc" kind=1 :t3 flags=0',
      "      (HK_BLOCK",
      '        (HK_LET var=let b1("val") (HK_LIT_NUM :t2 -0))',
      '        (HK_IF (HK_LIT_BOOL :t1 false) (HK_RETURN (HK_LIT_STR :t3 "unreachable\\nline")) (HK_RETURN (HK_CALL_DIRECT :t3 targs=[t2] target=3 (HK_LOGICAL :t2 op=?? (HK_LOCAL_GET :t2 b1("val")) (HK_CONVERT :t2 conv=WIDEN (HK_LIT_NUM :t2 NaN))))))))',
      "  )",
      "  (roots",
      "    (HK_EXPR_STMT (HK_LIT_BIGINT :t2 42n))",
      "  )",
      ")",
    ].join("\n");

    assert.equal(actual, expected);
  });
});

it("keeps declaration parameter initialisation distinct through compaction and wire round-trip", () => {
  const work = WorkSeg.createEmpty("app:prologue.ts", "hir");
  const ed = createHirEditor(work);
  const ref = work.addDecl("g", "g", DECL_FUNC);
  const init = ed.block([ed.exprStmt(ed.litNum(NO_TYPE, 17))]);
  work.setDeclParameterInit(ref, init);
  work.setDeclBody(ref, ed.block([]));
  const literalRef = work.addDecl("answer", "answer", DECL_GLOBAL);
  work.setDeclLiteralInit(literalRef, ed.litNum(work.types.internNumber(), 42));
  const seg = compactWorkSeg(work, "hir");
  const decl = seg.getDecl(0);
  assert.notEqual(decl.parameterInit, NO_NODE);
  assert.notEqual(decl.parameterInit, decl.bodyNode);
  assert.equal(readSliceLen(seg, decl.parameterInit), 1);
  assert.equal(readSliceLen(seg, decl.bodyNode), 0);
  assert.equal(decl.literalInit, NO_NODE);
  assert.equal(seg.getDecl(1).parameterInit, NO_NODE);
  assert.equal(readLitNum(seg, seg.getDecl(1).literalInit), 42);
  const decoded = decodeTreeSeg(seg.backing());
  assert.equal(readLitNum(decoded, decoded.getDecl(1).literalInit), 42);
  assert.match(dumpTreeSeg(seg), /parameter-init/);
});

// Sealing/decoding must not hash until a cache key actually needs it.
it("segment content hashes are lazy, stable and wire-compatible", async () => {
  const { sha256Bytes } = await import("../src/hir/shared/hash.ts");
  const work = WorkSeg.createEmpty(makeModuleKey("app", "lazy.ts"), "hir");
  const ed = createHirEditor(work);
  work.addRoot(ed.exprStmt(ed.litNum(work.types.internNumber(), 42)));
  const seg = compactWorkSeg(work, "hir");
  assert.equal(seg.contentHashMemo, undefined);
  const expected = sha256Bytes(viewUint8(seg.backing(), 0, seg.backing().byteLength));
  assert.equal(seg.contentHash, expected);
  assert.equal(seg.contentHashMemo, expected);
  const decoded = decodeTreeSeg(seg.backing());
  assert.equal(decoded.contentHashMemo, undefined);
  assert.equal(decoded.contentHash, expected);
  const root = asNodeId(decoded.roots[0]);
  assert.deepEqual(Array.from({ length: decoded.extra.length }, (_, i) => decoded.extraAt(i)), Array.from(decoded.extra));
  Object.defineProperty(decoded, "extra", { get() { throw new Error("leaf traversal read extra"); } });
  const children = [];
  forEachChild(decoded, root, c => children.push(c));
  assert.equal(children.length, 1);
});

it("WorkSeg DefKey memo follows retargeted imports", () => {
  const work = WorkSeg.createEmpty(makeModuleKey("app", "keys.ts"), "tir");
  const a = makeModuleKey("app", "a.ts"), b = makeModuleKey("app", "b.ts");
  const ref = work.addImport(a, "old", IMP_FUNC);
  assert.equal(work.resolveDefKey(ref), `${a}#old`);
  assert.equal(work.resolveDefKey(ref), `${a}#old`);
  work.retargetImport(0, b, "next", IMP_FUNC);
  assert.equal(work.resolveDefKey(ref), `${b}#next`);
});

it("a label id that does not fit the 16-bit flags is an error, not another label", () => {
  const work = WorkSeg.createEmpty(makeModuleKey("app", "labels.ts"), "hir");
  const block = work.allocNode(HK_BLOCK, 0xffff, NO_TYPE, 0, 0);
  assert.equal(work.flagsOf(block), 0xffff);
  assert.throws(() => work.setFlags(block, 0x10001), /do not fit 16 bits/);
});
