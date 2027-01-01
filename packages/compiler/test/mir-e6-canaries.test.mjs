// IR canaries for the reviewed MIR rows: each asserts the shape the fix produces in the release IR.
import { checkoutAbi } from "./support/rt-table.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compileSource } from "./support/front-end.mjs";
import { emitDevUnits } from "../src/driver/pipeline.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { sym, llGlobal } from "../src/emit/ir/m5-mangle.ts";

const manifest = {
  layoutHash: 1n, layoutSymbol: "lith_layout_v1",
  abi: checkoutAbi,
};

/** Release IR of the user module and the body of one of its functions. */
async function release(source) {
  const fe = await compileSource(source, { stdClosure: true });
  const units = emitDevUnits(fe, manifest, releaseLowering());
  const user = units.find((u) => u.llText.includes('source_filename = "demo:main.ts"'));
  assert.ok(user, "user module unit");
  const body = (name) => {
    const at = user.llText.indexOf(` ${llGlobal(sym.fn(`demo:main.ts#${name}`))}(`);
    assert.ok(at >= 0, name);
    return user.llText.slice(at, user.llText.indexOf("\n}", at));
  };
  return { units, user, body };
}

test("an inlined reduce callback leaves no closure allocation behind", async () => {
  const { body } = await release(`
    export function sum(xs: number[]): number { return xs.reduce((a, b) => a + b, 0); }
    console.log(sum([1, 2, 3]));
  `);
  const sum = body("sum");
  assert.doesNotMatch(sum, /@lithrt_gc_alloc\(/, sum);
});

// program-view reads DECL_FLAG_DEFINITELY_INIT (set by t6-definite-init) and nothing else for derived
// classes. The fixture sets the bit on the SEC_DECLS rows itself, as t6 would.
async function viewWithFlags(source, flagged) {
  const { programViewOf } = await import("../src/mir/ir/program-view.ts");
  const { DECL_FLAG_DEFINITELY_INIT } = await import("../src/hir/tree/segment.ts");
  const fe = await compileSource(source);
  const decls = fe.program.decls;
  const mark = (d) => d === undefined ? d : {
    ...d,
    flags: flagged(d) ? (d.flags | DECL_FLAG_DEFINITELY_INIT) : (d.flags & ~DECL_FLAG_DEFINITELY_INIT),
  };
  const flaggedDecls = new Proxy(decls, {
    get(target, prop) {
      if (prop === "getDecl") return (id) => mark(target.getDecl(id));
      if (prop === "ownMember") return (...args) => mark(target.ownMember(...args));
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  const program = new Proxy(fe.program, {
    get(target, prop) {
      if (prop === "decls") return flaggedDecls;
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  return { view: programViewOf(program, undefined, fe.hirModules), fe };
}

test("derived number / boolean fields get raw storage exactly when t6 flagged them and every ancestor constructor", async () => {
  const { fieldStorageRep } = await import("../src/mir/ir/object-layout.ts");
  const { REP_F64, REP_BOOL, REP_VALUE } = await import("../src/mir/ir/ops.ts");
  const { DECL_CTOR, DECL_FIELD } = await import("../src/hir/tree/segment.ts");
  const src = `
    class Base { x = 0; constructor() {} }
    export class Derived extends Base { y = 0; ok = true; constructor() { super(); } }
    console.log(new Derived().y);
  `;
  const rep = (view, cls, name) => {
    const info = view.allClasses().find((c) => c.name === cls);
    return fieldStorageRep(view, info.fields.find((f) => f.name === name));
  };
  const all = await viewWithFlags(src, (d) => d.kind === DECL_FIELD || d.kind === DECL_CTOR);
  assert.equal(rep(all.view, "Derived", "y"), REP_F64);
  assert.equal(rep(all.view, "Derived", "ok"), REP_BOOL);
  assert.equal(rep(all.view, "Derived", "x"), REP_F64);
  // the base constructor's `this` escapes (its row lacks the bit): a virtual call there could read y before Derived writes it
  const dirty = await viewWithFlags(src, (d) => d.kind === DECL_FIELD || (d.kind === DECL_CTOR && !d.defKey.includes("Base")));
  assert.equal(rep(dirty.view, "Derived", "y"), REP_VALUE);
  // without the field's own bit the slot stays a Value slot
  const none = await viewWithFlags(src, (d) => d.kind === DECL_CTOR);
  assert.equal(rep(none.view, "Derived", "y"), REP_VALUE);
});

test("e2e: t6-definite-init -> program-view -> m5 emits SLOT_KIND_FLOAT64 for Derived [0,1,1] and AWFY Bounce Ball [0,1,1,1,1]", async () => {
  const { units } = await release(`
    class Rng {
      seed = 74755;
      next(): number {
        this.seed = (this.seed * 1309 + 13849) & 65535;
        return this.seed;
      }
    }
    class Base { x = 0; constructor() {} }
    class Derived extends Base { y = 0; constructor() { super(); } }
    let leaked: unknown;
    class LeakyBase { x = 0; constructor() { leaked = this; } }
    class LeakyDerived extends LeakyBase { y = 0; constructor() { super(); } }
    class Ball {
      x: number; y: number; xVel: number; yVel: number;
      constructor(r: Rng) {
        this.x = r.next() % 500;
        this.y = r.next() % 500;
        this.xVel = (r.next() % 300) - 150;
        this.yVel = (r.next() % 300) - 150;
      }
    }
    const r = new Rng();
    const d = new Derived();
    const ld = new LeakyDerived();
    const b = new Ball(r);
    console.log(d.x + d.y + ld.x + ld.y + b.x + b.y + b.xVel + b.yVel, leaked !== undefined);
  `);
  const root = units.filter((u) => u.root).map((u) => u.llText).join("\n");
  const kindsOf = (clsName) => {
    const m = root.match(new RegExp(`@class\\.name\\.(\\d+)\\s*=[^\\n]*c"${clsName}"`));
    assert.ok(m, `missing class.name for ${clsName}`);
    const k = m[1];
    const km = root.match(new RegExp(`@class\\.kinds\\.${k}\\s*=[^\\n]*\\[(\\d+) x i8\\] \\[([^\\]]+)\\]`));
    assert.ok(km, `missing class.kinds.${k} for ${clsName}`);
    return km[2].split(",").map((s) => Number(s.trim().replace(/^i8\s+/, "")));
  };
  assert.deepEqual(kindsOf("Derived"), [0, 1, 1], "Derived: [ext=VALUE, x=F64, y=F64]");
  assert.deepEqual(kindsOf("Ball"), [0, 1, 1, 1, 1], "AWFY Bounce Ball: [ext=VALUE, x/y/xVel/yVel=F64]");
  assert.deepEqual(kindsOf("LeakyDerived"), [0, 1, 0], "LeakyBase escapes this: y must stay VALUE (0)");
});

test("①: m1 dispatches arr.get / arr.set / arr.len by registry number", async () => {
  const { INTRINSICS, IN_ARR_GET, IN_ARR_SET, IN_ARR_LEN } = await import("../src/hir/intrinsics/registry-defs.ts");
  assert.equal(INTRINSICS[IN_ARR_GET].name, "arr.get");
  assert.equal(INTRINSICS[IN_ARR_SET].name, "arr.set");
  assert.equal(INTRINSICS[IN_ARR_LEN].name, "arr.len");
});

test("a known closure returning a subclass instance needs no return guard (one subtype context with inheritance)", async () => {
  const { programViewOf } = await import("../src/mir/ir/program-view.ts");
  const { lowerProgramDev } = await import("../src/mir/pipeline/dev-pipeline.ts");
  const { printFunc } = await import("../src/mir/ir/print.ts");
  const fe = await compileSource(`
    class Animal { name = "a"; }
    class Dog extends Animal { bark() { return 1; } }
    export function make(): Animal { const g: () => Animal = () => new Dog(); return g(); }
  `);
  const view = programViewOf(fe.program, undefined, fe.hirModules, fe.std?.index.lib);
  const mod = lowerProgramDev(view, fe.hirModules).find((m) => m.mir1.moduleKey === "demo:main.ts");
  const make = mod.instances.find((i) => i.defKey.endsWith("#make"));
  const text = printFunc(mod.mir1, make.func);
  assert.match(text, /call\.closure/, text);
  assert.doesNotMatch(text, /convert\.check/, text);
});

test("references come from the final body, so a call added after M4 is seen", async () => {
  const { programViewOf } = await import("../src/mir/ir/program-view.ts");
  const { lowerProgramDev } = await import("../src/mir/pipeline/dev-pipeline.ts");
  const { referencesOf } = await import("../src/mir/legalization/m4-references.ts");
  const { OP_CALL, packWord0 } = await import("../src/mir/ir/ops.ts");
  const fe = await compileSource(`
    export function helper(): void {}
    export function main(): number { return 1; }
  `);
  const view = programViewOf(fe.program, undefined, fe.hirModules, fe.std?.index.lib);
  const mod = lowerProgramDev(view, fe.hirModules).find((m) => m.mir1.moduleKey === "demo:main.ts");
  const main = mod.instances.find((i) => i.defKey.endsWith("#main"));
  const body = main.func.body;
  assert.ok(!referencesOf(view, main).defs.has("demo:main.ts#helper"));
  const first = body.instsOf(body.entryBlock)[0];
  body.insertInstAfter(first, packWord0(OP_CALL), -1, mod.mir1.internDef("demo:main.ts#helper"), body.allocExtra([0]));
  assert.ok(referencesOf(view, main).defs.has("demo:main.ts#helper"));
});

test("an allocation stored into a fresh object's slot is born unregistered via peepholeDrc (hit count > 0) and passes mir-cert", async () => {
  const { programViewOf } = await import("../src/mir/ir/program-view.ts");
  const { lowerModuleMir1 } = await import("../src/mir/pipeline/dev-pipeline.ts");
  const { instantiateDefault } = await import("../src/mir/optimization/m3-instantiate.ts");
  const { lowerOpenPoly } = await import("../src/mir/legalization/m4-lower-open-poly.ts");
  const { legalizeRep } = await import("../src/mir/legalization/m4-legalize-rep.ts");
  const { insertDrc } = await import("../src/mir/legalization/m4-insert-drc.ts");
  const { peepholeDrc } = await import("../src/mir/legalization/m4-peephole-drc.ts");
  const { assertCertified, certOraclesOf } = await import("../src/mir/verification/verify.ts");
  const { OP_OBJ_NEW, BIRTH_SKIP_ZCT } = await import("../src/mir/ir/ops.ts");
  const fe = await compileSource(`
    export function make(n: number): { inner: { x: number } } { return { inner: { x: n } }; }
  `);
  const view = programViewOf(fe.program, undefined, fe.hirModules, fe.std?.index.lib);
  const mir1 = lowerModuleMir1(fe.hirModules.get("demo:main.ts"), view);
  const fn = mir1.funcs.find((f) => mir1.def(f.defIdx).endsWith("#make"));
  const inst = instantiateDefault(view, mir1, fn);
  lowerOpenPoly(view, inst);
  legalizeRep(view, inst);
  insertDrc(view, inst);
  const hits = peepholeDrc(inst);
  assert.ok(hits > 0, `expected peepholeDrc hits > 0, got ${hits}`);
  assertCertified(mir1, [inst.func], view.types, "mir6-8-test", certOraclesOf(view), view.certScratch);
  const births = [];
  for (const b of inst.func.body.blockOrder()) for (const i of inst.func.body.instsOf(b)) if (inst.func.body.op(i) === OP_OBJ_NEW) births.push(inst.func.body.a(i));
  assert.equal(births.length, 2);
  assert.ok(births.some((x) => x === BIRTH_SKIP_ZCT), String(births));
});

test("gvnFold folds live subtype convert.check and eliminates dead widening to a union type", async () => {
  const { programViewOf } = await import("../src/mir/ir/program-view.ts");
  const { lowerModuleMir1 } = await import("../src/mir/pipeline/dev-pipeline.ts");
  const { instantiateDefault } = await import("../src/mir/optimization/m3-instantiate.ts");
  const { gvnFold } = await import("../src/mir/optimization/m3-gvn-fold.ts");
  const { provenNarrowOf } = await import("../src/mir/facts/release-facts.ts");
  const { calleeSig } = await import("../src/mir/legalization/m4-legalize-rep.ts");
  const { OP_CONVERT_CHECK, OP_CONVERT_WIDEN, OP_OBJ_NEW, packWord0 } = await import("../src/mir/ir/ops.ts");
  const fe = await compileSource(`
    class Animal { name = "a"; }
    class Dog extends Animal { bark() { return 1; } }
    export function liveCheck(d: Dog): Animal {
      const a: Animal = d;
      return a;
    }
    export function deadUnion(n: number): number {
      const box: { x: number } | null = { x: n };
      void box;
      return n + 1;
    }
  `);
  const view = programViewOf(fe.program, undefined, fe.hirModules, fe.std?.index.lib);
  const mir1 = lowerModuleMir1(fe.hirModules.get("demo:main.ts"), view);

  // 1) Live convert.check(Dog, Animal) folds directly to Dog (0 convert.check left)
  const liveInst = instantiateDefault(view, mir1, mir1.funcs.find((f) => mir1.def(f.defIdx).endsWith("#liveCheck")));
  const liveBody = liveInst.func.body;
  const animalTy = liveInst.func.retType;
  const dogParam = liveInst.func.params[0];
  const entry = liveBody.entryBlock;
  const first = liveBody.firstInst(entry);
  const chk = liveBody.newValue(1 /* VK_INST */, animalTy, -1);
  liveBody.insertInstBefore(entry, first, packWord0(OP_CONVERT_CHECK), chk, dogParam, animalTy);
  liveBody.setTermVal(entry, chk);
  const liveNarrow = provenNarrowOf(view, liveBody, liveInst.func.params, calleeSig(view, liveInst.defKey, liveInst.func).params);
  gvnFold(liveBody, view, liveNarrow);
  liveBody.flattenAliases();
  const remainingChecks = liveBody.blockOrder().flatMap((b) => liveBody.instsOf(b)).filter((i) => liveBody.op(i) === OP_CONVERT_CHECK);
  assert.equal(remainingChecks.length, 0, "live subtype convert.check must fold away");
  assert.equal(liveBody.resolve(liveBody.termVal(entry)), dogParam);

  // 2) Dead widening of a fresh allocation to a union type (`{ x: number } | null`) is eliminated along with the allocation
  const deadInst = instantiateDefault(view, mir1, mir1.funcs.find((f) => mir1.def(f.defIdx).endsWith("#deadUnion")));
  const deadBody = deadInst.func.body;
  const deadNarrow = provenNarrowOf(view, deadBody, deadInst.func.params, calleeSig(view, deadInst.defKey, deadInst.func).params);
  gvnFold(deadBody, view, deadNarrow);
  deadBody.flattenAliases();
  const deadOps = deadBody.blockOrder().flatMap((b) => deadBody.instsOf(b)).map((i) => deadBody.op(i));
  assert.ok(!deadOps.includes(OP_OBJ_NEW), "dead allocation widened to union must be removed");
  assert.ok(!deadOps.includes(OP_CONVERT_WIDEN), "dead union convert.widen must be removed");
});

test("std/src/core.ts has zero bare brand literals and core constants match m5-abi.gen.ts", async () => {
  const abi = await import("../src/emit/ir/m5-abi.gen.ts");
  const decl = readFileSync(new URL("../../std/primitives.d.ts", import.meta.url), "utf8");
  const brands = Object.entries(abi).filter(([key, value]) => key.startsWith("STD_BRAND_") && Number.isInteger(value));
  assert.ok(brands.length >= 13);
  for (const [key, value] of brands) {
    assert.ok(decl.includes("    " + key.slice(4) + " = " + value + ",\n"), key);
  }
  assert.doesNotMatch(decl, /\bconst brand\b/);
  const coreSrc = readFileSync(new URL("../../std/src/values/core.ts", import.meta.url), "utf8");
  assert.doesNotMatch(coreSrc, /meta\.stdBrand\([^)]*\)\s*[!=]==\s*\d+/);
  assert.doesNotMatch(coreSrc, /switch\s*\(\s*meta\.stdBrand\([^)]*\)\s*\)\s*\{[^}]*case\s+\d+\s*:/);
});

test("cw2-generator-prologue: release reachableModules keeps __rt_asyncAwait for async function* yield", async () => {
  const { programViewOf } = await import("../src/mir/ir/program-view.ts");
  const { lowerModuleMir1 } = await import("../src/mir/pipeline/dev-pipeline.ts");
  const { runReleasePasses } = await import("../src/mir/pipeline/release-pipeline.ts");
  const fe = await compileSource(`
    function fail(): number { throw new Error("default"); }
    export async function* ag(x: number = fail()): AsyncGenerator<number> { yield x; }
    try { ag(); } catch (e) { console.log(e instanceof Error); }
  `, { stdClosure: true });
  const view = programViewOf(fe.program, fe.std?.index.lang, fe.hirModules, fe.std?.index.lib);
  const mods = view.initOrder.map((k) => fe.hirModules.get(k)).filter(Boolean).map((s) => lowerModuleMir1(s, view));
  const res = runReleasePasses(view, mods);
  const defs = new Set(res.modules.flatMap((m) => m.instances.map((i) => view.canonical(i.defKey))));
  assert.ok(defs.has("std:src/async/promise.ts#__rt_asyncAwait"), "release pipeline must retain __rt_asyncAwait");
});
