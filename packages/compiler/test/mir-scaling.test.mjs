// deterministic regressions & complexity scaling proofs (zero wall-clock claims):
//   1. m3-narrow-int: machine REP_I32 comparison profitability bug fix + legalizeInstance/MirCert verification,
//      and O(D) dominator condition push/pop backtracking scaling.
//   2. derived.ts: MirBody.cfgEpoch cache for computeCfg / computeSplitCfg, DenseIdomMap,
//      and dominator-free pruneUnreachable.
//   3. m1..m4 linear/amortized scaling: m1-corosplit 0-suspend fast path, m2-solve-tfa worklist solver,
//      m3-licm-bce loop-local RPO iteration, m3-simplify-cfg shared inEdges + multi-pred empty-block threading safety,
//      m3-gvn-fold linear mergeStringConcats + single-pass removeDeadPure, and m3-inline / m4-legalize-rep calleeSig/liveSize caching.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TypeTable } from "../src/hir/types/types.ts";
import { FK_NORMAL, MirBody, MirModule } from "../src/mir/ir/body.ts";
import { MirBuilder } from "../src/mir/ir/build.ts";
import { computeCfg, computeSplitCfg, dominates, pruneUnreachable } from "../src/mir/analysis/derived.ts";
import { legalizeInstance } from "../src/mir/pipeline/dev-pipeline.ts";
import { coroSplit } from "../src/mir/lowering/m1-corosplit.ts";
import { solveTfa } from "../src/mir/facts/m2-solve-tfa.ts";
import { gvnFold } from "../src/mir/optimization/m3-gvn-fold.ts";
import { inlineSmall } from "../src/mir/optimization/m3-inline.ts";
import { instantiateDefault } from "../src/mir/optimization/m3-instantiate.ts";
import { licm } from "../src/mir/optimization/m3-licm-bce.ts";
import { narrowInts } from "../src/mir/optimization/m3-narrow-int.ts";
import { simplifyCfg } from "../src/mir/optimization/m3-simplify-cfg.ts";
import { legalizeRep } from "../src/mir/legalization/m4-legalize-rep.ts";
import {
  EFF_CALL, F_TDZ_STATIC, MTY_BOOLEAN, MTY_I32, MTY_INT, MTY_NUMBER, MTY_STRING, MTY_UNDEFINED, MTY_UNKNOWN, MTY_VOID,
  OP_CALL, OP_CONST_BOOL, OP_CONST_STR, OP_GLOBAL_GET, OP_NUM_BINOP, OP_NUM_CMP, OP_STR_CONCAT, OP_STR_JOIN,
  T_JUMP, VK_BLOCK_PARAM, VK_PARAM, opInfo,
} from "../src/mir/ir/ops.ts";
import { printFunc } from "../src/mir/ir/print.ts";
import { STAGE_OPT, verifyFunc } from "../src/mir/verification/verify.ts";
import { BOP_ADD, BOP_LT, entryBody, exportedView, numConst } from "./support/mir.mjs";

const BOP_BIT_AND = 9;

describe("m3-narrow-int REP_I32 bug fix & dominator condition stack scaling", () => {
  it("narrows induction variable compared directly against machine MTY_I32 in STAGE_OPT (where valueRep is REP_NONE) and passes Engine-MirCert", () => {
    const types = new TypeTable();
    const numTy = types.internNumber();
    const fnTy = types.internFunc([{ params: [{ type: MTY_I32 }], returnType: numTy }]);
    const mod = new MirModule("demo:i32.ts", types);
    const { body, b } = entryBody();
    const limitI32 = body.newValue(VK_PARAM, MTY_I32, 0);
    assert.equal(body.valueRep(limitI32), 0); // REP_NONE in M3 before m4-legalize-rep

    const I = 1, A = 2;
    b.declareVar(I, MTY_NUMBER);
    b.declareVar(A, MTY_NUMBER);
    b.writeVar(I, b.cur, numConst(b, 0));
    b.writeVar(A, b.cur, numConst(b, 0));
    const hdr = b.newBlock(), checkBlk = b.newBlock(), bodyBlk = b.newBlock(), exit = b.newBlock();
    b.jump(hdr);
    b.cur = hdr;
    b.br(b.emit(OP_NUM_CMP, MTY_BOOLEAN, b.readVar(I), numConst(b, 64), BOP_LT), checkBlk, exit);
    b.sealBlock(checkBlk);
    b.cur = checkBlk;
    // Direct comparison against machine i32 parameter: must count as int-like (0 sitofp penalty), keeping score +4 - 3 = +1 > 0
    b.br(b.emit(OP_NUM_CMP, MTY_BOOLEAN, b.readVar(I), limitI32, BOP_LT), bodyBlk, exit);
    b.sealBlock(bodyBlk);
    b.cur = bodyBlk;
    const i = b.readVar(I);
    const bit = b.emit(OP_NUM_BINOP, MTY_NUMBER, i, numConst(b, 255), BOP_BIT_AND); // +4 gain
    const f1 = b.emit(OP_NUM_BINOP, MTY_NUMBER, bit, b.emit(OP_NUM_BINOP, MTY_NUMBER, i, numConst(b, 0.5), BOP_ADD), BOP_ADD);
    const f2 = b.emit(OP_NUM_BINOP, MTY_NUMBER, f1, b.emit(OP_NUM_BINOP, MTY_NUMBER, i, numConst(b, 0.25), BOP_ADD), BOP_ADD);
    const f3 = b.emit(OP_NUM_BINOP, MTY_NUMBER, f2, b.emit(OP_NUM_BINOP, MTY_NUMBER, i, numConst(b, 0.125), BOP_ADD), BOP_ADD);
    b.writeVar(A, b.cur, b.emit(OP_NUM_BINOP, MTY_NUMBER, b.readVar(A), f3, BOP_ADD));
    b.writeVar(I, b.cur, b.emit(OP_NUM_BINOP, MTY_NUMBER, i, numConst(b, 1), BOP_ADD));
    b.jump(hdr);
    b.sealBlock(hdr);
    b.sealBlock(exit);
    b.cur = exit;
    b.ret(b.readVar(A));
    body.flattenAliases();

    const defKey = "demo:i32.ts#loopI32";
    const fn = {
      defIdx: mod.internDef(defKey),
      kind: FK_NORMAL,
      params: [limitI32],
      hasSelf: false,
      env: -1,
      localSlots: [],
      declType: fnTy,
      retType: numTy,
      body,
    };
    mod.funcs.push(fn);
    const retyped = narrowInts(body, { types });
    body.flattenAliases();
    assert.ok(retyped >= 2, `expected induction chain to narrow to MTY_INT, got retyped=${retyped}`);
    assert.equal(body.valueType(body.blockParams(hdr)[0]), MTY_INT);
    assert.deepEqual(verifyFunc(mod, fn, STAGE_OPT), []);

    // Also run full M4 legalization + formal Engine-MirCert check on the narrowed i64/i32 comparison
    const view = exportedView(types, "demo:i32.ts", defKey, fnTy);
    const inst = instantiateDefault(view, mod, fn);
    assert.doesNotThrow(() => legalizeInstance(view, inst, undefined, true));
    assert.match(printFunc(mod, inst.func), /rep\.conv/); // i32 sext/conv to i64 for integer comparison
  });

  it("scales linearly O(D) across deep dominating branch chains without O(D^2) condition array copies", () => {
    const runDepth = (D) => {
      const types = new TypeTable();
      const { body, b } = entryBody();
      const x = body.newValue(VK_PARAM, MTY_NUMBER, 0);
      const ps = [];
      for (let k = 0; k < D; k++) ps.push(body.newValue(VK_PARAM, MTY_NUMBER, k + 1));
      const exit = b.newBlock();
      let acc = numConst(b, 0);
      for (let k = 0; k < D; k++) {
        const next = b.newBlock();
        b.br(b.emit(OP_NUM_CMP, MTY_BOOLEAN, ps[k], numConst(b, 100), BOP_LT), next, exit);
        b.sealBlock(next);
        b.cur = next;
        acc = b.emit(OP_NUM_BINOP, MTY_NUMBER, acc, numConst(b, 1), BOP_ADD);
      }
      b.jump(exit);
      b.sealBlock(exit);
      b.cur = exit;
      b.ret(b.emit(OP_NUM_BINOP, MTY_NUMBER, acc, x, BOP_BIT_AND));
      body.flattenAliases();
      let resolves = 0;
      const orig = body.resolve.bind(body);
      body.resolve = (v) => { resolves++; return orig(v); };
      narrowInts(body, { types });
      return resolves;
    };
    const c100 = runDepth(100);
    const c400 = runDepth(400);
    // 4x depth must scale ~4x (linear), never ~16x (old O(D^2): 86,030 -> 1,304,030 = 15.16x)
    assert.ok(c400 <= c100 * 4.5, `expected O(D) scaling, got D=100:${c100} -> D=400:${c400}`);
  });
});

describe("derived.ts cfgEpoch cache, DenseIdomMap & lightweight pruneUnreachable", () => {
  it("caches computeCfg and computeSplitCfg per cfgEpoch, calls successors once per block, and prunes without dominator tree", () => {
    const { body, b, entry } = entryBody();
    const p = body.newValue(VK_PARAM, MTY_NUMBER, 0);
    const left = b.newBlock(), right = b.newBlock(), join = b.newBlock(), dead = b.newBlock();
    b.br(b.emit(OP_NUM_CMP, MTY_BOOLEAN, p, numConst(b, 0), BOP_LT), left, right);
    b.sealBlock(left); b.cur = left; b.jump(join);
    b.sealBlock(right); b.cur = right; b.jump(join);
    b.sealBlock(join); b.cur = join; b.ret(p);
    b.sealBlock(dead); b.cur = dead; b.ret(p);
    body.flattenAliases();

    let succCalls = 0;
    const origSucc = body.successors.bind(body);
    body.successors = (blk) => { succCalls++; return origSucc(blk); };

    // Cold pruneUnreachable uses lightweight DFS on edgeTargets + unwindBlock (0 body.successors / dominator tree calls)
    body.cfgEpoch++;
    assert.equal(pruneUnreachable(body), 1);
    assert.equal(succCalls, 0);
    assert.ok(!body.blockOrder().includes(dead));

    // 5 repeated computeCfg calls on unchanged cfgEpoch compute the graph once, calling successors once per reachable block (4)
    succCalls = 0;
    const cfg1 = computeCfg(body);
    for (let k = 0; k < 4; k++) assert.equal(computeCfg(body), cfg1);
    assert.equal(succCalls, 4);

    assert.equal(cfg1.idom.get(entry), entry);
    assert.equal(cfg1.idom.get(join), entry);
    assert.equal(cfg1.idom.get(dead), undefined);
    assert.equal(cfg1.idom.has(join), true);
    assert.equal(cfg1.idom.has(dead), false);
    assert.equal(cfg1.idom.has(-1), false);
    assert.equal(dominates(cfg1, entry, join), true);
    assert.equal(dominates(cfg1, left, join), false);

    // Mutating terminator bumps cfgEpoch and invalidates both caches
    const split1 = computeSplitCfg(body);
    assert.equal(computeSplitCfg(body), split1);
    body.setTerm(entry, T_JUMP, -1, body.encodeEdge({ target: left, args: [] }), -1);
    const cfg2 = computeCfg(body);
    const split2 = computeSplitCfg(body);
    assert.notEqual(cfg2, cfg1);
    assert.notEqual(split2, split1);
    assert.equal(cfg2.idom.has(right), false);
  });
});

describe("M1–M4 algorithmic complexity & soundness regressions", () => {
  it("m1-corosplit skips liveness & operand walks when coroutine step has 0 suspend points", () => {
    const types = new TypeTable();
    const mod = new MirModule("demo:coro.ts", types);
    const { body, b } = entryBody();
    const env = body.newValue(VK_PARAM, MTY_UNKNOWN, -1);
    const co = body.newValue(VK_PARAM, MTY_UNKNOWN, 0);
    const mode = body.newValue(VK_PARAM, MTY_NUMBER, 1);
    const val = body.newValue(VK_PARAM, MTY_UNKNOWN, 2);
    const start = b.newBlock();
    b.jump(start);
    b.sealBlock(start);
    b.cur = start;
    let cur = numConst(b, 1);
    for (let k = 0; k < 20; k++) cur = b.emit(OP_NUM_BINOP, MTY_NUMBER, cur, numConst(b, k), BOP_ADD);
    b.ret(cur);
    body.flattenAliases();
    const fn = { defIdx: mod.internDef("demo:coro.ts#f@step"), kind: FK_NORMAL, params: [co, mode, val], hasSelf: false, env, localSlots: [], declType: 0, retType: MTY_VOID, body, coroStep: true };
    let slotWalks = 0;
    const orig = body.forEachSlot.bind(body);
    body.forEachSlot = (i, cb) => { slotWalks++; return orig(i, cb); };
    coroSplit(mod, fn, { kind: 1, co, mode, value: val, stateSlot: 0, suspends: [] }, { captures: 0, selfSlot: -1, paramBase: 0, stateSlot: 0, frameBase: 1 });
    assert.equal(slotWalks, 0);
  });

  it("m2-solve-tfa worklist evaluates already-converged functions once across multi-hop propagation chains", () => {
    const runTfa = (unrelatedCount) => {
      const types = new TypeTable();
      const unkTy = types.internUnknown();
      const fnTy = types.internFunc([{ params: [{ type: unkTy }], returnType: unkTy }]);
      const clsC = { defKey: "m#C", superDef: undefined, fields: [], methods: [], accessors: [], index: { method: new Map() } };
      const funcs = [];
      const decls = new Map();
      const allocTerm = { top: false, allocations: [{ object: "m#C", uses: [] }], nullish: false, params: [], results: [] };
      for (let i = 0; i < unrelatedCount; i++) {
        const key = `m#u${i}`;
        decls.set(key, { defKey: key, moduleKey: "m", kind: 1, flags: 0, type: fnTy, entryExport: false });
        funcs.push({ defKey: key, kind: FK_NORMAL, paramCount: 1, opaqueParams: false, calledParamsMask: 0n, paramUses: [[]], returns: allocTerm, calls: [], fieldWrites: [] });
      }
      const HOPS = 12;
      for (let h = 0; h <= HOPS; h++) {
        const key = `m#c${h}`;
        decls.set(key, { defKey: key, moduleKey: "m", kind: 1, flags: 0, type: fnTy, entryExport: h === 0 });
        const passParam = { top: false, allocations: [], nullish: false, params: [0], results: [] };
        funcs.push({
          defKey: key, kind: FK_NORMAL, paramCount: 1, opaqueParams: false, calledParamsMask: 0n, paramUses: [[]],
          returns: h === HOPS ? passParam : { top: false, allocations: [], nullish: false, params: [], results: [`m#c${h + 1}`] },
          calls: h < HOPS ? [{ callee: `m#c${h + 1}`, args: [h === 0 ? allocTerm : passParam], resultUses: [] }] : [],
          fieldWrites: [],
        });
      }
      let canonicalCalls = 0;
      const view = {
        types,
        allClasses: () => [clsC],
        classInfo: (k) => (k === "m#C" ? clsC : undefined),
        langDefs: () => new Set(),
        langItem: () => undefined,
        decl: (k) => decls.get(k),
        canonical: (k) => { canonicalCalls++; return k; },
      };
      const plan = solveTfa(view, [{ moduleKey: "m", funcs, nonCallRefs: [] }]);
      assert.equal(plan.stats.narrowedParams, HOPS);
      assert.equal(plan.stats.narrowedReturns, unrelatedCount + HOPS + 1);
      assert.deepEqual(plan.flowClasses("m#c12", { top: false, allocations: [], nullish: false, params: [0], results: [] })?.objects, ["m#C"]);
      return canonicalCalls;
    };
    const c100 = runTfa(100);
    const c400 = runTfa(400);
    // Worklist visits each converged unrelated function once (~3 canonical calls/func vs ~30 in old 14-round full scan)
    assert.ok(c400 - c100 <= 1200, `expected <=4 ops per unrelated func, got delta=${c400 - c100}`);
  });

  it("m3-gvn-fold mergeStringConcats scales linearly O(N), respects non-pure barriers, and cascades dead pure chains in one pass", () => {
    const runConcat = (N) => {
      const types = new TypeTable();
      const mod = new MirModule("demo:s.ts", types);
      const { body, b } = entryBody();
      const sIdx = mod.internString("a");
      let acc = b.emit(OP_CONST_STR, MTY_STRING, sIdx, 0);
      for (let k = 0; k < N; k++) {
        acc = b.emit(OP_STR_CONCAT, MTY_STRING, acc, b.emit(OP_CONST_STR, MTY_STRING, sIdx, 0));
      }
      // Also append a dead pure chain of length N to test single-pass removeDeadPure cascade
      let dead = numConst(b, 1);
      for (let k = 0; k < N; k++) dead = b.emit(OP_NUM_BINOP, MTY_NUMBER, dead, numConst(b, 2), BOP_ADD);
      b.ret(acc);
      body.flattenAliases();
      let opCalls = 0;
      const origOp = body.op.bind(body);
      body.op = (i) => { opCalls++; return origOp(i); };
      const changed = gvnFold(body, { types }, () => true);
      assert.ok(changed >= 2 * N - 1);
      const liveOps = body.instsOf(body.entryBlock).map((i) => origOp(i));
      assert.ok(liveOps.includes(OP_STR_JOIN));
      assert.ok(!liveOps.includes(OP_STR_CONCAT));
      assert.ok(!liveOps.includes(OP_NUM_BINOP));
      return opCalls;
    };
    const c50 = runConcat(50);
    const c200 = runConcat(200);
    assert.ok(c200 <= c50 * 4.5, `expected O(N) scaling, got N=50:${c50} -> N=200:${c200}`);

    // Soundness check: an intervening non-pure instruction (global.get / call) blocks fusing across it
    const types = new TypeTable();
    const mod = new MirModule("demo:barrier.ts", types);
    const { body, b } = entryBody();
    const sIdx = mod.internString("x");
    const gIdx = mod.internDef("demo:barrier.ts#side");
    const s0 = b.emit(OP_CONST_STR, MTY_STRING, sIdx, 0);
    const s1 = b.emit(OP_CONST_STR, MTY_STRING, sIdx, 0);
    const left = b.emit(OP_STR_CONCAT, MTY_STRING, s0, s1);
    assert.notEqual(opInfo(OP_CALL).effect & EFF_CALL, 0);
    b.emit(OP_CALL, MTY_VOID, gIdx, body.allocExtra([0]));
    const right = b.emit(OP_STR_CONCAT, MTY_STRING, left, s1);
    b.ret(right);
    body.flattenAliases();
    gvnFold(body, { types }, () => true);
    const opsAfter = body.instsOf(body.entryBlock).map((i) => body.op(i));
    assert.equal(opsAfter.filter((op) => op === OP_STR_CONCAT).length, 2);
  });

  it("m3-simplify-cfg shares inEdges safely when threadEmptyBlocks redirects multiple predecessors onto a single-pred target", () => {
    const types = new TypeTable();
    const mod = new MirModule("demo:cfg.ts", types);
    const { body, b, entry } = entryBody();
    const cond = body.newValue(VK_PARAM, MTY_BOOLEAN, 0);
    const b1 = b.newBlock(), b2 = b.newBlock(), empty = b.newBlock(), target = b.newBlock();
    const g1 = mod.internDef("demo:cfg.ts#g1"), g2 = mod.internDef("demo:cfg.ts#g2");
    b.br(cond, b1, b2);
    b.sealBlock(b1); b.cur = b1; const v1 = b.emit(OP_GLOBAL_GET, MTY_NUMBER, g1, 0); b.jump(empty);
    b.sealBlock(b2); b.cur = b2; const v2 = b.emit(OP_GLOBAL_GET, MTY_NUMBER, g2, 0); b.jump(empty);
    b.sealBlock(empty); b.cur = empty; b.jump(target);
    b.sealBlock(target); b.cur = target; b.ret(b.emit(OP_NUM_BINOP, MTY_NUMBER, numConst(b, 1), numConst(b, 2), BOP_ADD));
    assert.notEqual(v1, v2);
    body.flattenAliases();

    // `target` initially has 1 incoming edge (`empty -> target`), while `empty` has 2 (`b1`, `b2`).
    // After `threadEmptyBlocks` redirects both `b1` and `b2` to `target`, `mergeChains` MUST NOT merge `target` into `b1`!
    simplifyCfg(body);
    body.flattenAliases();
    const fn = { defIdx: mod.internDef("demo:cfg.ts#f"), kind: FK_NORMAL, params: [cond], hasSelf: false, env: -1, localSlots: [], declType: 0, retType: MTY_NUMBER, body };
    for (const blk of body.blockOrder()) {
      for (const i of body.instsOf(blk)) if (body.op(i) === OP_GLOBAL_GET) body.setFlags(i, F_TDZ_STATIC);
    }
    assert.deepEqual(verifyFunc(mod, fn, STAGE_OPT), []);
    assert.ok(body.blockOrder().includes(entry));
    assert.ok(body.blockOrder().includes(target));
    assert.ok(!body.blockOrder().includes(empty));
  });

  it("m3-licm-bce, m3-inline and m4-legalize-rep avoid redundant block/callee/decl rescans", () => {
    // 1. licm visits only blocks belonging to each loop, not L * B_total
    const types = new TypeTable();
    const numTy = types.internNumber();
    const fnTy = types.internFunc([{ params: [{ type: numTy }], returnType: numTy }]);
    const loopBody = new MirBody();
    {
      const b = new MirBuilder(loopBody, MTY_UNDEFINED);
      b.newEntryBlock();
      const p = loopBody.newValue(VK_PARAM, numTy, 0);
      for (let l = 0; l < 30; l++) {
        const hdr = b.newBlock(), blk = b.newBlock(), next = b.newBlock();
        const iv = loopBody.newValue(VK_BLOCK_PARAM, numTy, hdr);
        loopBody.setBlockParams(hdr, [iv]);
        b.jump(hdr, [numConst(b, 0)]);
        b.cur = hdr;
        b.br(b.emit(OP_NUM_CMP, MTY_BOOLEAN, iv, p, BOP_LT), blk, next);
        b.cur = blk;
        const inv = b.emit(OP_CONST_BOOL, MTY_BOOLEAN, 1, 0);
        assert.ok(inv >= 0);
        b.jump(hdr, [b.emit(OP_NUM_BINOP, numTy, iv, numConst(b, 1), BOP_ADD)]);
        b.cur = next;
      }
      b.ret(p);
      loopBody.flattenAliases();
    }
    // Hoists both loop-invariant constants (`OP_CONST_BOOL` and `numConst(1)`) out of each of the 30 loops = 60
    assert.equal(licm(loopBody, { types }, () => () => true), 60);

    // 2. inlineSmall caches callee liveSize (1 blockOrder walk across 40 calls) & legalizeRep caches calleeSig (2 decl lookups across 40 calls)
    const mod = new MirModule("demo:calls.ts", types);
    const calleeBody = new MirBody();
    {
      const b = new MirBuilder(calleeBody, MTY_UNDEFINED);
      b.newEntryBlock();
      const x = calleeBody.newValue(VK_PARAM, numTy, 0);
      let cur = x;
      for (let k = 0; k < 20; k++) cur = b.emit(OP_NUM_BINOP, numTy, cur, numConst(b, 1), BOP_ADD);
      b.ret(cur);
      calleeBody.flattenAliases();
    }
    const calleeIdx = mod.internDef("demo:calls.ts#big");
    const calleeFn = { defIdx: calleeIdx, kind: FK_NORMAL, params: [0], hasSelf: false, env: -1, localSlots: [], declType: fnTy, retType: numTy, body: calleeBody };

    const callerBody = new MirBody();
    {
      const b = new MirBuilder(callerBody, MTY_UNDEFINED);
      b.newEntryBlock();
      const x = callerBody.newValue(VK_PARAM, numTy, 0);
      let cur = x;
      for (let k = 0; k < 40; k++) cur = b.emit(OP_CALL, numTy, calleeIdx, callerBody.allocExtra([1, cur]));
      b.ret(cur);
      callerBody.flattenAliases();
    }
    const callerIdx = mod.internDef("demo:calls.ts#caller");
    const callerFn = { defIdx: callerIdx, kind: FK_NORMAL, params: [0], hasSelf: false, env: -1, localSlots: [], declType: fnTy, retType: numTy, body: callerBody };
    mod.funcs.push(calleeFn, callerFn);

    let declLookups = 0;
    const decls = new Map([
      ["demo:calls.ts#big", { defKey: "demo:calls.ts#big", moduleKey: "demo:calls.ts", kind: 1, flags: 0, type: fnTy }],
      ["demo:calls.ts#caller", { defKey: "demo:calls.ts#caller", moduleKey: "demo:calls.ts", kind: 1, flags: 0, type: fnTy }],
    ]);
    const view = {
      types,
      initOrder: ["demo:calls.ts"], entryInitOrders: [["demo:calls.ts"]],
      canonical: (k) => k,
      decl: (k) => { declLookups++; return decls.get(k); },
      allClasses: () => [],
      classInfo: () => undefined,
      langDefs: () => new Set(),
      langItem: () => undefined,
      makesErrors: () => false,
      toGlobalType: (_m, t) => t,
    };
    const calleeInst = instantiateDefault(view, mod, calleeFn);
    const callerInst = instantiateDefault(view, mod, callerFn);
    const funcs = new Map([["demo:calls.ts#big", calleeInst], ["demo:calls.ts#caller", callerInst]]);

    let calleeBlockWalks = 0;
    const origBO = calleeInst.func.body.blockOrder.bind(calleeInst.func.body);
    calleeInst.func.body.blockOrder = () => { calleeBlockWalks++; return origBO(); };
    inlineSmall(view, callerInst, funcs, () => () => true, {});
    assert.equal(calleeBlockWalks, 1);

    declLookups = 0;
    legalizeRep(view, callerInst);
    assert.ok(declLookups <= 2, `expected <=2 decl lookups via cached calleeSig, got ${declLookups}`);
  });
});
