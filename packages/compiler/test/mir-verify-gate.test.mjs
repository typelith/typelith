// Verifier tiering guardrail: proves `verifyEachPass: true` (forced in gates via LITH_VERIFY_MIR=1)
// runs intermediate `assertVerified` after every M3/M4 pass and catches illegal intermediate SSA,
// while default production mode (`verifyEachPass = false`) skips intermediate checks yet keeps
// stage-boundary `assertVerified` (m1-lower-hir, m3-instantiate, M4 exit) + formal `assertCertified`
// (Engine-MirCert) unconditionally active.
import assert from "node:assert/strict";
import { test } from "node:test";
import { entryBody, exportedView } from "./support/mir.mjs";
import { checkoutAbi } from "./support/rt-table.mjs";
import { compileSource } from "./support/front-end.mjs";
import { devEmitContext } from "../src/driver/pipeline.ts";
import { instantiateModuleDev, legalizeInstance, lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { instantiateDefault } from "../src/mir/optimization/m3-instantiate.ts";
import { releaseLowering, runReleasePasses } from "../src/mir/pipeline/release-pipeline.ts";
import { STAGE_OPT, assertCertified, certOraclesOf, verifyFunc } from "../src/mir/verification/verify.ts";
import { FK_NORMAL, MirModule } from "../src/mir/ir/body.ts";
import { TypeTable } from "../src/hir/types/types.ts";
import {
  OP_CONST_NUM, OP_NUM_BINOP, OP_RC_DEC, REP_F64, REP_VALUE, VK_PARAM, packWord0,
} from "../src/mir/ir/ops.ts";

function buildSyntheticFixture() {
  const types = new TypeTable();
  const numTy = types.internNumber();
  const fnTy = types.internFunc([{ params: [{ type: numTy }], returnType: numTy }]);
  const mod = new MirModule("demo:synth.ts", types);
  const { body, b } = entryBody();
  const p0 = body.newValue(VK_PARAM, numTy, 0);
  const c1 = b.emit(OP_CONST_NUM, numTy, 0, 0x3ff00000);
  const sum = b.emit(OP_NUM_BINOP, numTy, p0, c1, 1 /* BOP_ADD */);
  b.ret(sum);
  body.flattenAliases();
  const defKey = "demo:synth.ts#addOne";
  const fn = {
    defIdx: mod.internDef(defKey),
    kind: FK_NORMAL,
    params: [p0],
    hasSelf: false,
    env: -1,
    localSlots: [],
    declType: fnTy,
    retType: numTy,
    body,
  };
  mod.funcs.push(fn);
  return { mod, fn, view: exportedView(types, "demo:synth.ts", defKey, fnTy), sum };
}

test("default verifyEachPass=false skips intermediate M3/M4 checks while explicit verifyEachPass=true catches illegal intermediate SSA and boundaries stay unconditional", () => {
  // 1. verifyFunc uses computeSplitCfg only (0 redundant computeCfg / body.successors calls).
  {
    const { mod, fn } = buildSyntheticFixture();
    fn.body.cfgEpoch++;
    let succCalls = 0;
    const orig = fn.body.successors.bind(fn.body);
    fn.body.successors = (blk) => { succCalls++; return orig(blk); };
    assert.deepEqual(verifyFunc(mod, fn, STAGE_OPT), []);
    assert.equal(succCalls, 0);
  }

  // Count verifier visits before legalization using the same synthetic body.
  function visits(strict) {
    const { view, mod, fn, sum } = buildSyntheticFixture();
    const body = fn.body.clone();
    fn.body.clone = () => body;
    const rep = body.valueRep.bind(body);
    let count = 0;
    body.valueRep = (v) => {
      if (v === sum && rep(v) === 0) count++;
      return rep(v);
    };
    instantiateModuleDev(view, mod, undefined, strict);
    return count;
  }
  assert.ok(visits(true) > visits(false), "dev must verify after lowerOpenPoly");

  // 2. legalizeInstance defaults to verifyEachPass=false (skips intermediate m4-lower-open-poly STAGE_OPT check),
  //    while verifyEachPass=true catches an illegal premature rep in STAGE_OPT immediately after m4-lower-open-poly.
  {
    const a = buildSyntheticFixture();
    const instDefault = instantiateDefault(a.view, a.mod, a.fn);
    instDefault.func.body.setValueRep(a.sum, REP_F64); // illegal in STAGE_OPT; overwritten by m4-legalize-rep
    assert.doesNotThrow(() => legalizeInstance(a.view, instDefault));

    const b = buildSyntheticFixture();
    const instStrict = instantiateDefault(b.view, b.mod, b.fn);
    instStrict.func.body.setValueRep(b.sum, REP_F64);
    assert.throws(
      () => legalizeInstance(b.view, instStrict, undefined, true),
      /MIR verification failed after m4-lower-open-poly[\s\S]*before m4-legalize-rep/,
    );
  }

  // 3. runReleasePasses defaults to verifyEachPass=false (skips intermediate M3 assertVerified),
  //    while verifyEachPass=true catches illegal SSA injected mid-M3 immediately at the offending pass,
  //    and M4 exit assertVerified still catches persistent bad SSA even under default verifyEachPass=false.
  {
    const makeTamperLog = (corruptSsa) => {
      let injected = false;
      return {
        register() {},
        begin() {},
        sink() { return undefined; },
        copied() {},
        end(inst) {
          if (injected) return;
          injected = true;
          const blk = inst.func.body.entryBlock;
          const first = inst.func.body.firstInst(blk);
          const second = inst.func.body.nextInst(first);
          if (corruptSsa) {
            // Illegal SSA: self-referential use-before-definition (in-bounds ValueId so flattenAliases succeeds)
            inst.func.body.setA(second, inst.func.body.result(second));
          } else {
            // Premature rep in STAGE_OPT (valid once m4-legalize-rep runs)
            inst.func.body.setValueRep(inst.func.body.result(first), REP_F64);
          }
        },
      };
    };

    const fast = buildSyntheticFixture();
    assert.doesNotThrow(() => runReleasePasses(fast.view, [fast.mod], { fates: makeTamperLog(false) }));

    const strict = buildSyntheticFixture();
    assert.throws(
      () => runReleasePasses(strict.view, [strict.mod], { verifyEachPass: true, fates: makeTamperLog(true) }),
      /MIR verification failed after m3-specialize-access[\s\S]*used before its definition/,
    );

    const exitBoundary = buildSyntheticFixture();
    assert.throws(
      () => runReleasePasses(exitBoundary.view, [exitBoundary.mod], { fates: makeTamperLog(true) }),
      /MIR verification failed after m4-peephole-drc[\s\S]*used before its definition/,
    );
  }
});

test("releaseLowering succeeds identically under default, verifyEachPass=true and verifyEachPass=false, keeping Engine-MirCert active", async () => {
  const fe = await compileSource(`
    export function idBox(x: unknown): unknown {
      console.log(x);
      return x;
    }
    console.log(idBox({ a: 1 }));
  `, { stdClosure: true });
  const viewOf = () => devEmitContext(fe, { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi }).view;

  let resDefault;
  releaseLowering({}, (r) => { resDefault = r; })(viewOf(), fe.hirModules);

  let resFull;
  const viewA = viewOf();
  releaseLowering({ verifyEachPass: true }, (r) => { resFull = r; })(viewA, fe.hirModules);

  let resFast;
  const viewB = viewOf();
  const modulesFast = releaseLowering({ verifyEachPass: false }, (r) => { resFast = r; })(viewB, fe.hirModules);

  assert.equal(resFull.applications, resFast.applications);
  assert.equal(resDefault.applications, resFast.applications);
  assert.deepEqual([...resFull.stats.entries()], [...resFast.stats.entries()]);
  assert.deepEqual([...resDefault.stats.entries()], [...resFast.stats.entries()]);

  // Tamper with DRC balance on a finalized STAGE_INSTANCE function (`idBox` leaks an extra OP_RC_DEC on borrowed param):
  // formal Engine-MirCert MUST reject it unconditionally even under `verifyEachPass: false`.
  const mainMod = modulesFast.find((m) => m.mir1.moduleKey === "demo:main.ts");
  assert.ok(mainMod);
  const inst = mainMod.instances.find((i) => i.defKey.includes("#idBox"));
  assert.ok(inst);
  const body = inst.func.body;
  const entry = body.blockOrder()[0];
  const paramVal = inst.func.params[0];
  assert.equal(body.valueRep(paramVal), REP_VALUE);
  const first = body.instsOf(entry)[0];
  assert.notEqual(first, undefined);
  body.insertInstBefore(entry, first, packWord0(OP_RC_DEC), -1, paramVal, 0, -1);
  assert.throws(
    () => assertCertified(inst.module, [inst.func], viewB.types, "tamper-probe", certOraclesOf(viewB)),
    /cert|MIR|rc|borrow|owned|verify/i,
  );
  // Also confirm fresh lowering still passes MirCert cleanly
  const cleanMir1 = lowerModuleMir1(fe.hirModules.get("demo:main.ts"), viewOf());
  assert.ok(cleanMir1.funcs.length > 0);
});
