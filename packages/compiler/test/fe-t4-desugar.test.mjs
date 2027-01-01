import { tirFixture } from "./fixtures/hir.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  NO_BIND,
  NO_NODE,
  NO_TYPE,
  asNodeId,
  makeDefKey,
  makeModuleKey,
} from "../src/hir/ids.ts";
import {
  AOP_ADD,
  AOP_ASSIGN,
  FLAG_PROP_SET_PRIVATE,
  FLAG_PROP_SET_SUPER,
  AOP_MUL,
  BOP_EQ,
  BOP_LT,
  FLAG_LOOP_DO_WHILE,
  FLAG_LOOP_FOR,
  FLAG_LOOP_WHILE,
  HK_BLOCK_EXPR,
  HK_COND,
  HK_CONTINUE,
  HK_EXPR_STMT,
  HK_LET,
  HK_LOOP,
  HK_PROP_SET,
  HK_TRY,
  NK_NONE,
  TK_ASSIGN,
  TK_IDENT,
  UPD_INC,
  VAR_CONST,
  VAR_LET,
  schemaOf,
  TK_ASSIGN_LOGICAL,
  TK_DO_WHILE,
  TK_FOR,
  TK_FOR_IN,
  TK_FOR_OF,
  TK_OPT_CALL,
  TK_OPT_CHAIN,
  TK_OPT_ELEM,
  TK_OPT_PROP,
  TK_PAT_ARRAY,
  TK_PAT_ASSIGN,
  TK_PAT_ELEM,
  TK_PAT_OBJECT,
  TK_PAT_PROP,
  TK_TAGGED_TEMPLATE,
  TK_UPDATE,
  TK_VAR_STMT,
  TK_WHILE,
} from "../src/hir/schema.ts";
import {
  BIND_FLAG_PARAM_PATTERN,
  BIND_FLAG_PER_ITER,
  BIND_LET,
  BIND_PARAM,
  IMP_FUNC,
} from "../src/hir/tree/segment.ts";
import {
  createHirEditor,
  createTirBuilder,
  readAssignOp,
  readHeadSliceAt,
  readLetBinding,
  readLetInit,
  readLoopCond,
  readLoopUpdate,
  readSetTargetType,
} from "../src/hir/tree/ops.ts";
import { dumpTreeSeg } from "../src/hir/tree/dump.ts";
import { TUP_REQ, TypeTable } from "../src/hir/types/types.ts";
import { runT4Desugar } from "../src/fe/passes/t4/t4-loops.ts";
import { pinsIterator } from "../src/fe/passes/t4/t4-iter-protocol.ts";

it("class iterables use iterator records, retaining next lookup and close semantics", () => {
  const tt = new TypeTable();
  const cls = tt.internClass(makeDefKey(makeModuleKey("test", "iterator.ts"), "Source"));
  assert.equal(pinsIterator(tt, cls), false);
  assert.equal(pinsIterator(tt, tt.internString()), true);
});

// t4's std language item lookup (in production given by worker-entry from StdIndex): points at the fake module "test:rt"; only the tree shape is checked, nothing runs
const TEST_RT = "test:rt";
const T4_TEST_HELPERS = {
  langItem: (work, tt, name) => ({ ref: work.addImport(TEST_RT, name, IMP_FUNC, NO_TYPE) }),
  emitSuppressedError: (ctx, disposeErr, primaryErr) =>
    ctx.ed.callDirect(NO_TYPE, ctx.work.addImport(TEST_RT, "SuppressedError", IMP_FUNC, NO_TYPE), [disposeErr, primaryErr]),
};

// ---- tree shape assertions after desugaring; run-time behavior (evaluation order, exception merging, loop control flow) is compared with Node by the corpus programs of tests/trace/own ----

function assertT4Eliminated(seg) {
  const eliminatedSet = new Set([
    TK_TAGGED_TEMPLATE, TK_UPDATE, TK_ASSIGN_LOGICAL, TK_OPT_CHAIN, TK_OPT_PROP, TK_OPT_ELEM, TK_OPT_CALL,
    TK_PAT_OBJECT, TK_PAT_ARRAY, TK_PAT_PROP, TK_PAT_ELEM, TK_PAT_ASSIGN, TK_VAR_STMT,
    TK_WHILE, TK_DO_WHILE, TK_FOR, TK_FOR_OF, TK_FOR_IN,
  ]);

  for (let i = 1; i < seg.nodeCount; i++) {
    const id = asNodeId(i);
    const k = seg.kindOf(id);
    if (k === NK_NONE) continue;
    assert.equal(
      eliminatedSet.has(k),
      false,
      `Expected t4 target kind ${schemaOf(k).name} at node #${i} to be 100% eliminated`,
    );
    if (k === TK_ASSIGN) {
      assert.equal(seg.kindOf(asNodeId(seg.slotA(id))), TK_IDENT, "only binding writes remain after t4");
      assert.equal(
        readAssignOp(seg, seg.at(id, TK_ASSIGN)),
        AOP_ASSIGN,
        `Expected compound TK_ASSIGN at node #${i} to be eliminated`,
      );
    }
  }
}

function countKindInSeg(seg, targetKind) {
  let count = 0;
  for (let i = 1; i < seg.nodeCount; i++) {
    if (seg.kindOf(asNodeId(i)) === targetKind) count++;
  }
  return count;
}

describe("t4-desugar", () => {
  it("lowers an optional chain into a block expression that keeps the chain's source position", () => {
    const { work, tt, num: numTy, undef: undefTy, tb } = tirFixture(makeModuleKey("app", "src/opt-chain.ts"));
    const resTy = tt.internUnion([numTy, undefTy]);
    const getA = work.addBind("getA", NO_TYPE, BIND_LET);
    const out = work.addBind("out", resTy, BIND_LET);
    // const out = getA()?.m()
    const chain = work.withPosOrigin(42, asNodeId(1), () => tb.optChain(resTy,
      tb.call(numTy, tb.optProp(NO_TYPE, tb.call(NO_TYPE, tb.ident(NO_TYPE, getA), []), work.internStr("m")), [])));
    work.addRoot(tb.varStmt(VAR_LET, tb.ident(resTy, out), chain));

    runT4Desugar(work, tt, T4_TEST_HELPERS);
    assertT4Eliminated(work);

    let positioned = false;
    for (let i = 1; i < work.nodeCount; i++) {
      const id = asNodeId(i);
      if (work.kindOf(id) === HK_BLOCK_EXPR && work.posOf(id) === 42) positioned = true;
    }
    assert.equal(positioned, true);
  });

  // the type checker rejects every catch parameter destructuring (the catch variable is unknown and any is banned), so it cannot be a corpus program; only the tree is checked
  it("moves a destructuring catch parameter into the handler and keeps its default", () => {
    const { work, tt, tb, num, str } = tirFixture(makeModuleKey("app", "src/catch.ts"));
    const code = work.addBind("code", num, BIND_LET);
    const msg = work.addBind("msg", str, BIND_LET);
    const pattern = tb.patObject([
      tb.patProp(work.internStr("code"), tb.ident(num, code)),
      tb.patProp(work.internStr("msg"), tb.ident(str, msg), tb.litStr(str, "not_found")),
    ]);
    const clause = tb.catchClause(NO_BIND, pattern, tb.block([]));
    work.addRoot(tb.tryStmt(tb.block([]), clause));

    runT4Desugar(work, tt, T4_TEST_HELPERS);
    assertT4Eliminated(work);

    assert.equal(work.extraAt(work.slotB(clause)), NO_NODE, "the pattern slot is cleared");
    assert.notEqual(work.slotA(clause), NO_BIND);
    const dump = dumpTreeSeg(work);
    assert.equal(countKindInSeg(work, HK_COND), 1);
    assert.equal(dump.includes("not_found"), true);
    const bound = [];
    for (let i = 1; i < work.nodeCount; i++) {
      const id = asNodeId(i);
      if (work.kindOf(id) === HK_LET) bound.push(readLetBinding(work, id));
    }
    assert.equal(bound.includes(code) && bound.includes(msg), true);
  });

  it("moves only producer-marked parameter destructuring into the invocation prologue", () => {
    for (const marker of [0, BIND_FLAG_PARAM_PATTERN]) {
      const { work, tt, tb, num } = tirFixture(makeModuleKey("app", "src/param-pattern.ts"));
      const array = tt.internArray(num);
      const param = work.addBind("input", array, BIND_PARAM | marker);
      const local = work.addBind("value", num, BIND_LET);
      const pattern = tb.patArray([tb.patElem(tb.ident(num, local))], array);
      const binding = tb.varStmt(VAR_LET, pattern, tb.ident(array, param));
      const body = createHirEditor(work).block([binding]);
      const fn = tb.arrowFn(NO_TYPE, 0, body, [tb.ident(array, param)]);
      work.addRoot(tb.varStmt(VAR_CONST, tb.ident(NO_TYPE, work.addBind("fn", NO_TYPE, BIND_LET)), fn));

      runT4Desugar(work, tt, T4_TEST_HELPERS);

      const ref = work.slotA(fn);
      assert.equal(ref !== 0, marker !== 0);
      if (ref !== 0) assert.notEqual(work.getDecl((ref >> 1) - 1).parameterInit, NO_NODE);
      assert.equal(work.getBind(param).kindAndFlags, BIND_PARAM);
    }
  });

  it("uses the zero-iterator index HK_LOOP for static arrays and tuples, and guards a general iterable with HK_TRY", () => {
    const mod = makeModuleKey("app", "src/for-of.ts");
    const { work: workFast, tt: ttFast, num: numTy } = tirFixture(mod);
    const arrTy = ttFast.internArray(numTy);
    const tupTy = ttFast.internTuple([
      { kind: TUP_REQ, type: numTy },
      { kind: TUP_REQ, type: numTy },
    ]);
    const tbF = createTirBuilder(workFast);

    // --- fast path part: iterating a static TY_ARRAY (continue still increments index i) and a static TY_TUPLE ---
    const xsBind = workFast.addBind("xs", arrTy, BIND_LET);
    const tupBind = workFast.addBind("pair", tupTy, BIND_LET);
    const sumBind = workFast.addBind("sum", numTy, BIND_LET);
    const xBind = workFast.addBind("x", numTy, BIND_LET);
    const tBind = workFast.addBind("t", numTy, BIND_LET);

    workFast.addRoot(tbF.varStmt(VAR_LET, tbF.ident(numTy, sumBind), tbF.litNum(numTy, 0)));
    // for (const x of xs) { if (x === 20) continue; sum += x; }
    workFast.addRoot(
      tbF.forOfStmt(
        tbF.varStmt(VAR_CONST, tbF.ident(numTy, xBind)),
        tbF.ident(arrTy, xsBind),
        tbF.block([
          tbF.ifStmt(
            tbF.binary(ttFast.internBoolean(), BOP_EQ, tbF.ident(numTy, xBind), tbF.litNum(numTy, 20)),
            tbF.continueStmt(),
          ),
          tbF.exprStmt(tbF.assign(numTy, AOP_ADD, tbF.ident(numTy, sumBind), tbF.ident(numTy, xBind))),
        ]),
      ),
    );
    // for (const t of pair) { sum += t; }
    workFast.addRoot(
      tbF.forOfStmt(
        tbF.varStmt(VAR_CONST, tbF.ident(numTy, tBind)),
        tbF.ident(tupTy, tupBind),
        tbF.block([
          tbF.exprStmt(tbF.assign(numTy, AOP_ADD, tbF.ident(numTy, sumBind), tbF.ident(numTy, tBind))),
        ]),
      ),
    );

    runT4Desugar(workFast, ttFast, T4_TEST_HELPERS);
    assertT4Eliminated(workFast);
    assert.equal(countKindInSeg(workFast, HK_TRY), 0, "static Array/Tuple fast path must NOT emit iterator HK_TRY");
    assert.equal(countKindInSeg(workFast, HK_LOOP), 2, "both Array and Tuple for-of must lower to HK_LOOP");
    assert.equal(dumpTreeSeg(workFast).includes("iterator"), false, "static Array/Tuple fast path must not touch iterator protocol");

    const { work: workSlow, tt: ttSlow, num: sNumTy, tb: tbS } = tirFixture(mod);
    const iterIfaceTy = ttSlow.internIface(makeDefKey(makeModuleKey("std", "iter.ts"), "Iterable"), [sNumTy]);
    const genBind = workSlow.addBind("gen", iterIfaceTy, BIND_LET);
    const vBind = workSlow.addBind("v", sNumTy, BIND_LET);
    workSlow.addRoot(tbS.forOfStmt(
      tbS.varStmt(VAR_CONST, tbS.ident(sNumTy, vBind)),
      tbS.ident(iterIfaceTy, genBind),
      tbS.block([tbS.breakStmt()]),
    ));
    runT4Desugar(workSlow, ttSlow, T4_TEST_HELPERS);
    assertT4Eliminated(workSlow);
    assert.equal(countKindInSeg(workSlow, HK_TRY), 1, "general iterable for-of must wrap loop in HK_TRY cleanup");
  });

  it("lowers while / do-while / classic for into HK_LOOP with native continue edges and a per-iteration header let", () => {
    const mod = makeModuleKey("app", "src/loops.ts");
    const { work, tt, num: numTy, bool: boolTy, tb } = tirFixture(mod);

    // 1) while (w < 3) { w += 1; }
    const wBind = work.addBind("w", numTy, BIND_LET);
    work.addRoot(tb.varStmt(VAR_LET, tb.ident(numTy, wBind), tb.litNum(numTy, 0)));
    work.addRoot(
      tb.whileStmt(
        tb.binary(boolTy, BOP_LT, tb.ident(numTy, wBind), tb.litNum(numTy, 3)),
        tb.block([tb.exprStmt(tb.assign(numTy, AOP_ADD, tb.ident(numTy, wBind), tb.litNum(numTy, 1)))]),
      ),
    );

    // 2) do { dRuns += 1; if (dRuns === 1) continue; dAfterCont += 1; } while (dRuns < 1);
    //    key check: after continue in round 1 control still reaches the trailing `dRuns < 1` test (false, exits at once, dRuns === 1, no infinite loop)
    const dRunsBind = work.addBind("dRuns", numTy, BIND_LET);
    const dAfterContBind = work.addBind("dAfterCont", numTy, BIND_LET);
    work.addRoot(tb.varStmt(VAR_LET, tb.ident(numTy, dRunsBind), tb.litNum(numTy, 0)));
    work.addRoot(tb.varStmt(VAR_LET, tb.ident(numTy, dAfterContBind), tb.litNum(numTy, 0)));
    work.addRoot(
      tb.doWhileStmt(
        tb.block([
          tb.exprStmt(tb.assign(numTy, AOP_ADD, tb.ident(numTy, dRunsBind), tb.litNum(numTy, 1))),
          tb.ifStmt(
            tb.binary(boolTy, BOP_EQ, tb.ident(numTy, dRunsBind), tb.litNum(numTy, 1)),
            tb.continueStmt(),
          ),
          tb.exprStmt(tb.assign(numTy, AOP_ADD, tb.ident(numTy, dAfterContBind), tb.litNum(numTy, 1))),
        ]),
        tb.binary(boolTy, BOP_LT, tb.ident(numTy, dRunsBind), tb.litNum(numTy, 1)),
      ),
    );

    // 3) for (let i = 0; i < 5; i++) { if (i === 2) continue; fSum += i; }
    //    key check: continue at i === 2 still runs i++ (final fSum = 0 + 1 + 3 + 4 = 8, and i carries per-iteration refresh metadata)
    const iBind = work.addBind("i", numTy, BIND_LET);
    const fSumBind = work.addBind("fSum", numTy, BIND_LET);
    work.addRoot(tb.varStmt(VAR_LET, tb.ident(numTy, fSumBind), tb.litNum(numTy, 0)));
    work.addRoot(
      tb.forStmt(
        tb.varStmt(VAR_LET, tb.ident(numTy, iBind), tb.litNum(numTy, 0)),
        tb.binary(boolTy, BOP_LT, tb.ident(numTy, iBind), tb.litNum(numTy, 5)),
        tb.update(numTy, UPD_INC, tb.ident(numTy, iBind), false),
        tb.block([
          tb.ifStmt(
            tb.binary(boolTy, BOP_EQ, tb.ident(numTy, iBind), tb.litNum(numTy, 2)),
            tb.continueStmt(),
          ),
          tb.exprStmt(tb.assign(numTy, AOP_ADD, tb.ident(numTy, fSumBind), tb.ident(numTy, iBind))),
        ]),
      ),
    );

    runT4Desugar(work, tt, T4_TEST_HELPERS);
    assertT4Eliminated(work);
    assert.equal(countKindInSeg(work, HK_CONTINUE), 2, "both continues must target the native loop edges");
    assert.equal(countKindInSeg(work, HK_LOOP), 3, "while, do-while, and for must all become HK_LOOP");
    assert.notEqual(work.getBind(iBind).kindAndFlags & BIND_FLAG_PER_ITER, 0);

    const loopFlagsSeen = [];
    const headerLets = [];
    for (let idx = 1; idx < work.nodeCount; idx++) {
      const nid = asNodeId(idx);
      if (work.kindOf(nid) === HK_LET && readLetBinding(work, nid) === iBind) {
        assert.notEqual(readLetInit(work, nid), NO_NODE);
        headerLets.push(iBind);
      }
      if (work.kindOf(nid) === HK_LOOP) {
        assert.notEqual(readLoopCond(work, nid), NO_NODE);
        const fl = work.flagsOf(nid);
        loopFlagsSeen.push(fl);
        if (fl === FLAG_LOOP_FOR) assert.equal(work.kindOf(readLoopUpdate(work, nid)), HK_EXPR_STMT);
      }
    }
    assert.deepEqual(loopFlagsSeen.sort((a, b) => a - b), [FLAG_LOOP_WHILE, FLAG_LOOP_DO_WHILE, FLAG_LOOP_FOR]);
    assert.deepEqual(headerLets, [iBind]);
  });

  it("evaluates receiver once for TK_PRIVATE_NAME and TK_SUPER_PROP compound assignments", () => {
    const mod = makeModuleKey("app", "src/priv-super.ts");
    const { work, tt, num: numTy, tb } = tirFixture(mod);

    const getSelf = work.addBind("getSelf", NO_TYPE, BIND_LET);
    // getSelf().#secret *= 3
    work.addRoot(
      tb.exprStmt(
        tb.assign(
          numTy,
          AOP_MUL,
          tb.privateName(numTy, tb.call(NO_TYPE, tb.ident(NO_TYPE, getSelf), []), work.internStr("#secret")),
          tb.litNum(numTy, 3),
        ),
      ),
    );
    // super.count += 2 (with explicit thisExpr receiver)
    work.addRoot(
      tb.exprStmt(
        tb.assign(
          numTy,
          AOP_ADD,
          tb.superProp(numTy, tb.thisExpr(NO_TYPE), work.internStr("count")),
          tb.litNum(numTy, 2),
        ),
      ),
    );

    runT4Desugar(work, tt, T4_TEST_HELPERS);
    assertT4Eliminated(work);
    const writes = [];
    for (let i = 1; i < work.nodeCount; i++) {
      const id = asNodeId(i);
      if (work.kindOf(id) !== HK_PROP_SET) continue;
      assert.equal(readSetTargetType(work, work.at(id, HK_PROP_SET)), numTy);
      writes.push(work.flagsOf(id));
    }
    assert.deepEqual(writes.sort(), [FLAG_PROP_SET_PRIVATE, FLAG_PROP_SET_SUPER]);
    const dumped = dumpTreeSeg(work);
    assert.equal(dumped.includes("op=*="), false);
    assert.equal(dumped.includes("op=+="), false);
    assert.equal(dumped.includes("HK_BLOCK_EXPR"), true);
  });

  it("using evaluates disposeMethod on internal temp before initializing the user binding", () => {
    const mod = makeModuleKey("app", "src/using-tdz.ts");
    const { work, tt, num: numTy, tb } = tirFixture(mod);
    const resBind = work.addBind("r", numTy, BIND_LET);
    // VAR_USING = 3
    work.addRoot(tb.varStmt(3, tb.ident(numTy, resBind), tb.litNum(numTy, 7)));
    runT4Desugar(work, tt, T4_TEST_HELPERS);
    assertT4Eliminated(work);

    const lets = [];
    for (let i = 0; i < work.rootCount(); i++) {
      const r = work.rootAt(i);
      if (work.kindOf(r) === HK_LET) lets.push({ bind: readLetBinding(work, r), init: readLetInit(work, r) });
    }
    const userIdx = lets.findIndex((l) => l.bind === resBind);
    const disposeIdx = lets.findIndex((l) => work.getBind(l.bind).name.includes("dispose"));
    assert.ok(disposeIdx >= 0 && userIdx > disposeIdx, "disposeMethod must execute before user binding initialization");
  });

  it("t4-patterns keeps parameterInit distinct from fn body without nesting [init, body] wrapper block", () => {
    const mod = makeModuleKey("app", "src/param-roots.ts");
    const { work, tt, num: numTy, tb } = tirFixture(mod);
    const xBind = work.addBind("x", numTy, BIND_PARAM);
    const retBody = tb.ident(numTy, xBind);
    const fn = tb.arrowFn(NO_TYPE, 0, retBody, [tb.patAssign(tb.ident(numTy, xBind), tb.litNum(numTy, 5), numTy)]);
    work.addRoot(tb.varStmt(VAR_CONST, tb.ident(NO_TYPE, work.addBind("f", NO_TYPE, BIND_LET)), fn));

    runT4Desugar(work, tt, T4_TEST_HELPERS);
    const ref = work.slotA(fn);
    assert.notEqual(ref, 0);
    const decl = work.getDecl((ref >> 1) - 1);
    assert.notEqual(decl.parameterInit, NO_NODE);
    const loweredBody = readHeadSliceAt(work, fn, 0);
    assert.equal(loweredBody, retBody, "arrow expression body stays unwrapped instead of block([init, body])");
  });
});
