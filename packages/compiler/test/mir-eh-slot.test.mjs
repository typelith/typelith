// Handler-shared local slots (try / finally / catch locals) that receive a Value (an element read that may be
// `undefined`) are widened to Value slots in m4-legalize-rep step 1b; there is no M1 side ledger.
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { instantiateDefault } from "../src/mir/optimization/m3-instantiate.ts";
import { lowerOpenPoly } from "../src/mir/legalization/m4-lower-open-poly.ts";
import { legalizeRep } from "../src/mir/legalization/m4-legalize-rep.ts";
import { printFunc } from "../src/mir/ir/print.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { compileSource } from "./support/front-end.mjs";


async function legalized(src, name) {
  const out = await compileSource(src, { stdClosure: true });
  const view = programViewOf(out.program, out.std.index.lang, out.hirModules);
  const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
  const insts = mod.funcs.map((fn) => instantiateDefault(view, mod, fn));
  for (const inst of insts) { lowerOpenPoly(view, inst); legalizeRep(view, inst); }
  const inst = insts.find((i) => i.defKey.includes(name));
  assert.ok(inst, name);
  return printFunc(mod, inst.func);
}

describe("m4-legalize-rep step 1b: local slots shared by handler blocks", () => {
  it("a number slot written by an index read becomes a Value slot, reads keep the declared type with a checked unbox", async () => {
    const text = await legalized("function f(a: [number, ...number[]]): number { let x = 5; try { if (a.length > 3) x = a[0]; } finally {} return x; }\nconsole.log(f([1]));\n", "f");
    assert.match(text, /slots \[unknown\]/);
    assert.match(text, /rep\.unbox v\d+, _ !checked/);
  });
  it("a structural type slot with several writes: reads follow the declared type (not the element class's field read)", async () => {
    const text = await legalized("class Sub { x = 42; }\nfunction g(s: [Sub, ...Sub[]], k: boolean): number { let o: { x: number } = { x: 7 }; try { if (k) o = s[0]; } finally {} return o.x; }\nconsole.log(g([new Sub()], false));\n", "g");
    assert.match(text, /slots \[unknown\]/);
    assert.match(text, /get\.table v\d+, "x"/);
    assert.doesNotMatch(text, /field\.get Sub/);
  });
  it("an index read annotated `Row | undefined`", async () => {
    const text = await legalized("interface Row { id: number; name: string }\nfunction h(a: Row[]): number { let n = 0; for (const m of [1, 2]) { try { const p: Row | undefined = a[0]; if (p === undefined) n += m; } catch (e) { throw e; } } return n; }\nconsole.log(h([]));\n", "h");
    assert.doesNotMatch(text, /convert\.check/);
    // `n`'s slot has the number type the function returns (type ids depend on interning order)
    assert.match(text, /-> (t\d+) slots \[\1, t\d+\]/);
  });
});
