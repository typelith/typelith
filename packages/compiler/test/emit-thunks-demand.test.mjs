// MIR demand places adapters beside implementations; built-ins remain in thunks.

import { checkoutAbi, checkoutRtBindings } from "./support/rt-table.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { emitDevUnits } from "../src/driver/pipeline.ts";
import { sym } from "../src/emit/ir/m5-mangle.ts";
import { emitProgRoot } from "../src/emit/runtime/m5-program-units.ts";
import { UnitBuilder } from "../src/emit/ir/m5-unit.ts";
import { ReleaseNumbering } from "../src/emit/ir/m5-numbering.ts";
import { valueCodec } from "../src/emit/ir/m5-value-codec.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { compileSource } from "./support/front-end.mjs";

const FAKE_LAYOUT = { layoutHash: 0x0123456789abcdefn, layoutSymbol: "lith_layout_v0123456789abcdef", abi: checkoutAbi };

const SRC = [
  "function helper(a: number): number { return a + 1; }",
  "function taken(a: number): number { return a * 2; }",
  "export function exported(a: number): number { return helper(a) - 1; }",
  "class K { m(): number { return 1; } n(): number { return 2; } }",
  "const f = taken;",
  "const k = new K();",
  "console.log(exported(1), f(2), k.m());",
  "",
].join("\n");

const defineCount = (units, prefix) => units.reduce((n, u) => n + (u.llText.match(new RegExp(`^define [^@]*@"?${prefix.replace(/\./g, "\\.")}`, "gm")) ?? []).length, 0);

describe("adapter entries are emitted on demand", () => {
  it("dev: a private top-level function whose closure was never taken has no cthunk; ones whose closure was taken and exported ones do", async () => {
    const fe = await compileSource(SRC, ({ stdClosure: true }));
    const view = programViewOf(fe.program, fe.std?.index.lang, fe.hirModules);
    const units = emitDevUnits(fe, FAKE_LAYOUT);
    const all = units.map((u) => u.llText).join("\n");
    const defKeys = (name) => [...fe.hirModules.keys()].map((m) => `${m}#${name}`).filter((d) => view.decl(d) !== undefined);
    const [helper] = defKeys("helper");
    const [taken] = defKeys("taken");
    const [exported] = defKeys("exported");
    assert.ok(helper && taken && exported, "found the DefKeys of the three functions");
    const defined = (symbol) => new RegExp(`^define [^\\n]*@"?${symbol.replace(/\./g, "\\.")}"?\\(`, "m").test(all);
    assert.equal(defined(sym.cthunk(view.canonical(helper), "default")), false, "helper is only called directly: no closure entry");
    assert.equal(defined(sym.cthunk(view.canonical(taken), "default")), true, "taken is taken as a closure: has a closure entry");
    assert.equal(defined(sym.cthunk(view.canonical(exported), "default")), true, "exported is exported: another module may take the closure");
  });

  it("release: a closed read does not root an unrelated same-name method through TypeInfo.members", async () => {
    const fe = await compileSource(`
      class A { probe() { return 1; } }
      class B { probe() { return 2; } }
      console.log(new A().probe(), new B().probe());
    `, { stdClosure: true });
    const view = programViewOf(fe.program, fe.std.index.lang, fe.hirModules);
    const [a, b] = ["A", "B"].map(name => view.allClasses().find(c => c.name === name));
    const rt = { ...checkoutRtBindings(), triple: "aarch64-unknown-linux-gnu" };
    const emit = open => {
      const numbering = new ReleaseNumbering(view, undefined, valueCodec(64));
      const caller = new UnitBuilder("caller", rt, { numbering });
      const get = sym.prop("get", "probe");
      const set = sym.prop("set", "probe");
      caller.useProp("get", "probe", get, { kind: "Closed", keys: [a.defKey] });
      caller.useProp("set", "probe", set);
      if (open) caller.useProp("get", "probe", get);
      const units = emitProgRoot({ ...FAKE_LAYOUT, view, rt, numbering, modules: [], units: [caller.finish("").symbols] });
      const text = units.map(u => u.llText).join("\n");
      assert.ok(text.includes(`comdat($"${get}")`));
      assert.ok(text.includes(`comdat($"${set}")`));
      return text;
    };
    const closed = emit(false), mixed = emit(true);
    const thunk = cls => sym.cthunk(view.canonical(cls.index.method.get("probe").defKey), "default");
    assert.ok(closed.includes(thunk(a)));
    assert.ok(!closed.includes(thunk(b)));
    assert.ok(mixed.includes(thunk(a)) && mixed.includes(thunk(b)));
  });

  it("release: adapters are demanded by MIR and never defined in prog_root", async () => {
    const fe = await compileSource(SRC, ({ stdClosure: true }));
    const dev = emitDevUnits(fe, FAKE_LAYOUT);
    const rel = emitDevUnits(fe, FAKE_LAYOUT, releaseLowering());
    // marks every release unit non-persistent (whole-program immediates); select program root units by name.
    const roots = rel.filter(u => u.name.startsWith('prog_'));
    assert.equal(defineCount(roots, 'lith_cthunk.') + defineCount(roots, 'lith_mthunk.'), 0);
    assert.equal(rel.at(-1).name, 'prog_root');
    const refs = new Set(rel.flatMap(u => u.symbols.referencedExternals));
    for (const u of rel) for (const s of u.symbols.definedFunctions) {
      if (s.startsWith('lith_cthunk.') || s.startsWith('lith_mthunk.')) assert.ok(refs.has(s), `${s} is referenced`);
    }
    const devCount = defineCount(dev, "lith_cthunk.") + defineCount(dev, "lith_mthunk.");
    const relCount = defineCount(rel, "lith_cthunk.") + defineCount(rel, "lith_mthunk.");
    assert.ok(relCount < devCount, `release has fewer adapter entries (${relCount}) than dev (${devCount})`);
  });
});
