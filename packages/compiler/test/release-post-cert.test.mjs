// A release rewrite after the M4 certificate (dropEarlyTdzChecks, dispatchInitializedCases) re-runs the
// verifier and the certificate on the final body, the one M5 emits. A body the certificate would reject must
// not reach M5 just because the switch rewrite found nothing to do.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emitDevUnits } from "../src/driver/pipeline.ts";
import { releaseLowering, finishCertifiedInstance } from "../src/mir/pipeline/release-pipeline.ts";
import { certOraclesOf } from "../src/mir/verification/verify.ts";
import { F_CHECKED, F_TDZ_EARLY, F_TDZ_STATIC, OP_GLOBAL_GET, OP_TDZ_CHECK, OP_RC_DEC, MTY_UNDEFINED, REP_VALUE, VK_PARAM } from "../src/mir/ir/ops.ts";
import { FK_NORMAL, MirBody, MirModule } from "../src/mir/ir/body.ts";
import { MirBuilder } from "../src/mir/ir/build.ts";
import { MirIce } from "../src/mir/verification/ice.ts";
import { printFunc } from "../src/mir/ir/print.ts";
import { checkoutAbi } from "./support/rt-table.mjs";
import { compileSource } from "./support/front-end.mjs";

const FAKE_LAYOUT = { layoutHash: 0x0123456789abcdefn, layoutSymbol: "lith_layout_v0123456789abcdef", abi: checkoutAbi };

describe("the release pipeline certifies the body M5 sees", () => {
  it("removing an early TDZ instruction alone exposes an orphan release to the final certificate", () => {
    const types = { getType: () => undefined };
    const mod = new MirModule("test:m.ts", types);
    const body = new MirBody();
    const b = new MirBuilder(body, MTY_UNDEFINED);
    const block = b.newEntryBlock();
    const p = body.newValue(VK_PARAM, MTY_UNDEFINED, 0);
    body.setValueRep(p, REP_VALUE);
    b.emit(OP_TDZ_CHECK, MTY_UNDEFINED, mod.internDef("test:m.ts#g"), mod.internString("g"), 0, F_TDZ_EARLY);
    b.emit(OP_RC_DEC, MTY_UNDEFINED, p, -1);
    b.ret(-1);
    const func = { defIdx: mod.internDef("test:m.ts#f"), kind: FK_NORMAL, params: [p], hasSelf: false,
      env: -1, localSlots: [], declType: 0, retType: MTY_UNDEFINED, body };
    assert.throws(() => finishCertifiedInstance({ types }, { module: mod, func }, () => true, {}),
      e => e instanceof MirIce && /MIR certificate rejected after release post-M4[\s\S]*orphan rc.dec/.test(e.message));
    assert.deepEqual(body.instsOf(block).map(i => body.op(i)), [OP_RC_DEC]);
  });

  it("a TDZ drop alone re-runs the certificate", async () => {
    const out = await compileSource(`
      let g = 1;
      function f(): number { return g + 1; }
      console.log(f());
      g = 2;
    `, { stdClosure: true });
    let view;
    let modules;
    emitDevUnits(out, FAKE_LAYOUT, (v, hir) => (view = v, modules = releaseLowering()(v, hir)));
    const inst = modules.flatMap((m) => m.instances).find((x) => x.defKey.endsWith("#f"));
    assert.ok(inst, "instance f");
    const body = inst.func.body;
    const read = body.blockOrder().flatMap((b) => body.instsOf(b))
      .find((i) => body.op(i) === OP_GLOBAL_GET && (body.flags(i) & F_TDZ_STATIC) !== 0);
    assert.ok(read !== undefined, "f reads g without a check after the release drop");
    const oracles = certOraclesOf(view);
    // Reinstate the early-entry marking (the drop has work again) and add a flag only rep.unbox may carry,
    // which the certificate rejects (producerOk, CERT_REP) and the drop does not touch.
    body.setFlags(read, (body.flags(read) & ~F_TDZ_STATIC) | F_TDZ_EARLY | F_CHECKED);
    assert.throws(() => finishCertifiedInstance(view, inst, () => true, oracles), (e) => e instanceof MirIce && /MIR certificate rejected after release post-M4/.test(e.message));
    // Unchanged bodies are left alone.
    body.setFlags(read, body.flags(read) & ~F_CHECKED);
    assert.equal(finishCertifiedInstance(view, inst, () => true, oracles), false);
  });
  it("a class check that only early entry asks for is dropped like a variable's", async () => {
    const out = await compileSource(`
      import { n } from "./dep.js";
      class C { v = n; }
      function f(): number { return new C().v; }
      console.log(f());
      class D { v = n; }
      function g(): number { return new D().v; }
      console.log(g());
    `, { stdClosure: true }, { "dep.ts": "export const n = 1;\n" });
    let modules;
    emitDevUnits(out, FAKE_LAYOUT, (v, hir) => (modules = releaseLowering()(v, hir)));
    const module = modules.find((m) => m.instances.some((x) => x.defKey === "demo:main.ts#f"));
    const text = (name) => printFunc(module.mir1, module.instances.find((x) => x.defKey === `demo:main.ts#${name}`).func);
    assert.doesNotMatch(text("f"), /tdz\.check|before initialization/);
    // `f()` ran before `D` was declared, so user code of this module can reach `D` too early: that check stays
    assert.match(text("g"), /tdz\.check/);
  });
});
