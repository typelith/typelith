// (t6-classes and m1-lower-hir): a super(...) in a derived constructor that another one can come before or after carries a "this already bound" guard.
// When already bound the base constructor runs completely (ECMA-262 SuperCall Constructs first) and then ReferenceError is thrown; the derived class's this and
// fields are untouched (HK_SUPER_CTOR with FLAG_SUPER_FRESH). Each of these calls makes its own object. Constructors in which only one can run keep their shape.
// End to end behavior is in tests/trace/own/class-super-twice.ts and class-super-again.ts.
// Runs the real checker.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { asNodeId } from "../src/hir/ids.ts";
import { forEachChild } from "../src/hir/tree/ops.ts";
import { FLAG_SUPER_FRESH, HK_SUPER_CTOR, NK_NONE } from "../src/hir/schema.ts";
import { DECL_CTOR } from "../src/hir/tree/segment.ts";
import { lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { INTR_SAME_CLASS } from "../src/fe/passes/t5/t5-libbind.ts";
import { OP_CALL, OP_CLASS_NEW, OP_INTRINSIC } from "../src/mir/ir/ops.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { compileSource } from "./support/front-end.mjs";

const SOURCE = `
class Base { tag = ""; constructor(n: number) { this.tag = "b" + n; } }
export class Twice extends Base { f = 1; constructor() { super(1); super(2); } }
export class Once extends Base { f = 1; constructor() { super(1); } }
export class Branchy extends Base { constructor(c: boolean) { if (c) super(1); else super(2); } }
export class Looped extends Base { constructor() { for (let i = 0; i < 2; i++) super(i); } }
export class Nested extends Base { g: Base; constructor() { const s = (super(1), 0); this.g = new Base(s); } }
console.log(new Once().f, new Twice().f, new Branchy(true).tag, new Looped().tag, new Nested().g.tag);
`;

/** class name → [number of plain super(...), number with FLAG_SUPER_FRESH] in the constructor body (TS forbids super(...) in arrow functions, TS2337) */
function superCallsByClass(seg) {
  const out = new Map();
  for (let i = 0; i < seg.declCount; i++) {
    const d = seg.getDecl(i);
    if (d.kind !== DECL_CTOR) continue;
    const row = [0, 0];
    const walk = (id) => {
      if (id === 0 || seg.kindOf(id) === NK_NONE) return;
      if (seg.kindOf(id) === HK_SUPER_CTOR) row[(seg.flagsOf(id) & FLAG_SUPER_FRESH) !== 0 ? 1 : 0]++;
      forEachChild(seg, id, walk);
    };
    walk(d.bodyNode);
    out.set(d.declPath.replace(/\.constructor$/, ""), row);
  }
  // and every HK_SUPER_CTOR of the segment: no copy is left outside a constructor
  let all = 0;
  let fresh = 0;
  for (let i = 1; i < seg.nodeCount; i++) {
    if (seg.kindOf(asNodeId(i)) !== HK_SUPER_CTOR) continue;
    all++;
    if ((seg.flagsOf(asNodeId(i)) & FLAG_SUPER_FRESH) !== 0) fresh++;
  }
  return { byClass: out, all, fresh };
}

describe("t6 repeated super(...) guard", () => {
  it("guards constructors whose super(...) may run twice, leaves single calls alone, and m1 builds the fresh receiver", async () => {
    const fe = await compileSource(SOURCE, { stdClosure: true });
    const seg = fe.hirModules.get("demo:main.ts");
    const { byClass, all, fresh } = superCallsByClass(seg);
    assert.deepEqual(byClass.get("Once"), [1, 0], "one top-level super(...): no guard");
    assert.deepEqual(byClass.get("Twice"), [2, 2], "two sites: each has the guarded fresh call");
    assert.deepEqual(byClass.get("Branchy"), [2, 0], "two sites of which only one runs: no guard");
    assert.deepEqual(byClass.get("Looped"), [1, 1], "a site in a loop");
    assert.deepEqual(byClass.get("Nested"), [1, 0], "a nested single site: no guard");
    assert.equal(all, 1 + 4 + 2 + 2 + 1, "every HK_SUPER_CTOR of the module: Once, Twice, Branchy, Looped, Nested");
    assert.equal(fresh, 2 + 1, "fresh calls: Twice 2, Looped 1");

    // m1: each call has an object of its own, of the class of the one that `new` made
    const view = programViewOf(fe.program, fe.std.index.lang, fe.hirModules);
    const mod = lowerModuleMir1(seg, view);
    const twice = mod.funcs.find((f) => mod.def(f.defIdx).endsWith("Twice.constructor"));
    assert.ok(twice, "Twice.constructor in MIR");
    const body = twice.body;
    const made = new Set(), calls = [];
    for (const b of body.blockOrder()) {
      for (const i of body.instsOf(b)) {
        assert.notEqual(body.op(i), OP_CLASS_NEW, "the class is not that of the constructor");
        if (body.op(i) === OP_INTRINSIC && body.a(i) === INTR_SAME_CLASS) made.add(body.result(i));
        if (body.op(i) === OP_CALL && mod.def(body.a(i)).endsWith("Base.constructor")) calls.push(body.listOperands(i)[0]);
      }
    }
    assert.equal(calls.length, 4, "at each site the parent constructor runs once for `this` and once when it is bound already");
    assert.deepEqual(new Set(calls), made, "each call on an object of its own");
    assert.equal(made.size, 4);
  });
});
