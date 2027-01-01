import assert from "node:assert/strict";
import { test } from "node:test";
import { compileSource } from "./support/front-end.mjs";
import { lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { runReleasePasses } from "../src/mir/pipeline/release-pipeline.ts";
import { printFunc } from "../src/mir/ir/print.ts";

async function compile(source, prepare) {
  const out = await compileSource(source, ({ stdClosure: true }));
  const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
  const mods = [...out.hirModules.values()].map(seg => lowerModuleMir1(seg, view));
  prepare?.(mods.find(mod => mod.moduleKey === "demo:main.ts"));
  return (options = {}) => {
    const r = runReleasePasses(view, mods, options);
    const main = r.modules.find(m => m.mir1.moduleKey === "demo:main.ts");
    return name => printFunc(main.mir1, main.instances.find(i => i.defKey === "demo:main.ts#" + name).func);
  };
}

test("inlining and array SROA eliminate both std rest allocations", async () => {
  const build = await compile(`
    export function go(a: number[], x: number, y: number): number { return a.push(1) + Math.max(x, y); }
    export function escape(x: number): number[] { return [x]; }
  `);
  const baseline = build({ disabled: new Set(["m3-inline-small", "m3-sroa-array"]) });
  assert.equal(baseline("go").match(/arr\.new/g)?.length, 2);
  const opt = build();
  assert.doesNotMatch(opt("go"), /arr\.new|intrinsic arr\.get|call @"std:src\/(?:collections\/array.ts#Array\$push|numbers\/math.ts#Math\$max)"/);
  assert.match(opt("go"), /intrinsic arr\.push/);
  assert.match(opt("escape"), /arr\.new/);
});

test("array SROA removes the rest allocation from an inlined push in a loop", async () => {
  const build = await compile(`
    export function fill(a: boolean[], n: number, value: boolean): void {
      for (let i = 0; i < n; i++) a.push(value);
    }
  `);
  assert.match(build({ disabled: new Set(["m3-sroa-array"]) })("fill"), /arr\.new/);
  const optimized = build()("fill");
  assert.doesNotMatch(optimized, /arr\.(?:new|get)|call @"std:src\/collections\/array.ts#Array\$push"/);
  assert.match(optimized, /intrinsic arr\.push/);
});

test("a called callback parameter triggers two-stage inlining, including captures", async () => {
  const build = await compile(`
    function apply(x: number, f: (n: number) => number): number { return f(x); }
    export function closed(x: number): number { return apply(x, n => n + x); }
    export function open(x: number, f: (n: number) => number): number { return apply(x, f); }
  `);
  const generic = build({ disabled: new Set(["m3-inline-hof"]) });
  assert.match(generic("closed"), /call\.closure/);
  const opt = build();
  assert.doesNotMatch(opt("closed"), /call\.closure|call @"demo:main.ts#apply"/);
  assert.doesNotMatch(opt("closed"), /env\.get|closure\.make/);
  assert.match(opt("closed"), /num\.binop \+ v0, v0/);
  assert.match(opt("open"), /call\.closure/);
});

test("a recursive callback reads its patched self slot", async () => {
  const build = await compile(`
    function apply(x: number, f: (n: number) => number): number { return f(x); }
    export function run(x: number): number {
      function recur(n: number): number { return n <= 0 ? x : recur(n - 1); }
      return apply(x, recur);
    }
  `);
  const text = build()("run");
  assert.match(text, /env\.set/);
  assert.match(text, /env\.get/);
  assert.match(text, /call\.closure/);
});

test("specialized setters can be direct calls without a result value", async () => {
  const build = await compile(`
    class Box { value = 0; set size(n: number) { this.value = n; } }
    export function write(box: Box): number { box.size = 2; return box.value; }
  `);
  assert.match(build({ disabled: new Set(["m3-inline-small"]) })("write"), /call .*set\$size/);
  // with inlining the setter's body (it uses `this`) replaces the call
  assert.match(build()("write"), /field\.set v0, @"demo:main\.ts#Box", "value"/);
});

test("an inlined direct call keeps its call site's type and leaves the check at the use", async () => {
  let main;
  const build = await compile(`
    const log: string[] = [];
    function note<T>(v: T): T { log.push("o"); return v; }
    function claim<T>(v: unknown): T { log.push("c"); return v as T; }
    export class P {
      #v = 3; n = 1;
      static proven(p: P): number { return note(p).#v; }
      static claimed(x: unknown): number { const p = claim<P>(x); log.push("before"); return p.#v; }
      static unused(x: unknown): void { claim<P>(x); }
      static read(p: P): number { return p.#v; }
    }
    export function proven(p: P): number { return P.proven(p); }
    export function claimed(x: unknown): number { return P.claimed(x); }
    export function unused(x: unknown): void { P.unused(x); }
    export function read(p: P): number { return P.read(p); }
    class Sub extends P { extra = "r"; }
    function lower<T extends P>(v: P): T { log.push("l"); return v as T; }
    function keep<T extends P>(v: T): T { log.push("k"); return v; }
    export function lowered(p: P): string { return lower<Sub>(p).extra; }
    export function kept(p: Sub): string { return keep(p).extra; }
    function spoil<T extends unknown[]>(x: T, alias: unknown[]): T { alias[0] = "bad"; return x; }
    export function identity(t: [number]): boolean { return spoil(t, t) === t; }
    function pretend<T extends object>(x: object): T { log.push("p"); return x as T; }
    export function pretended(x: object): number { return pretend<[number]>(x).length; }
  `, m => { main = m; });
  const called = build({ disabled: new Set(["m3-inline-small"]) });
  assert.match(called("P.@static.proven"), /call @"demo:main\.ts#note"/);
  const opt = build();
  for (const name of ["proven", "claimed"]) {
    assert.doesNotMatch(opt(name), /call @"demo:main\.ts#(?:note|claim)"|get\.table/);
    assert.match(opt(name), /field\.get .*"#v"/);
  }
  // The argument is already a P: nothing to check. A claimed P is checked once, at the read, after the second push.
  const receiver = (name, field) => {
    const text = opt(name), v = text.match(new RegExp(`field\\.get (v\\d+), .*"${field}"`))?.[1];
    return v === "v0" ? v : text.split("\n").find(line => line.trimStart().startsWith(v + ":"));
  };
  assert.equal(receiver("proven", "#v"), "v0");
  assert.match(receiver("claimed", "#v"), /rep\.unbox .*!checked/);
  assert.match(opt("claimed"), /rep\.unbox .*!checked\n.*field\.get/);
  assert.doesNotMatch(opt("unused"), /#P" !checked/);
  // A returned `T extends P` is a reference, which no use unboxes: it is checked where the call returned it.
  assert.match(receiver("lowered", "extra"), /convert\.check|!checked/);
  assert.equal(receiver("kept", "extra"), "v0");
  // The argument is an array and has the same identity after the write. Nobody asserts its elements, so they are not looked at.
  assert.doesNotMatch(opt("identity"), /call @"demo:main\.ts#spoil"/);
  for (const text of [called("identity"), opt("identity")]) {
    assert.match(text, /(?:#spoil"|arr\.set)[\s\S]*strict\.eq/, text);
    assert.doesNotMatch(text, /convert\.check/, text);
  }
  // A pointer that is only said to be a tuple is asked to be an array right before its header is read: by its unboxing, or by the parameter of an inlined `length`.
  assert.doesNotMatch(opt("pretended"), /call @"demo:main\.ts#pretend"/);
  for (const text of [called("pretended"), opt("pretended")]) assert.match(text, /(v\d+): t\d+ ref = (?:rep\.unbox v\d+.*!checked|convert\.check v\d+, t\d+)\n.*(?:arr\.len|\$length",) \1\b/, text);
  // Without the inliner (and in development) the call itself hands back the reference: checked at once, for the call site's type.
  assert.match(called("lowered"), /v1: t\d+ ref = convert\.check v\d+, t\d+\n.*field\.get v1, .*"extra"/);

  // A private name whose receiver type has no such slot is an internal error, never a by-name read.
  const { MTY_UNKNOWN, OP_PROP_GET } = await import("../src/mir/ir/ops.ts");
  const read = main.funcs.find(f => main.def(f.defIdx).endsWith("static.read")).body;
  for (const b of read.blockOrder()) for (const i of read.instsOf(b))
    if (read.op(i) === OP_PROP_GET) read.setValueType(read.a(i), MTY_UNKNOWN);
  assert.throws(() => build(), /m4-lower-open-poly.*private "#v"/);
});

test("constant projections forward the original element and the literal length", async () => {
  const { MirBody } = await import("../src/mir/ir/body.ts");
  const { scalarReplaceArrays } = await import("../src/mir/optimization/m3-sroa-array.ts");
  const { MTY_NUMBER, MTY_UNKNOWN, OP_ARR_GET, OP_ARR_LEN, OP_ARR_NEW, OP_CONST_NUM, T_RETURN, VK_PARAM } =
    await import("../src/mir/ir/ops.ts");
  const { joinF64 } = await import("../src/hir/tree/ops.ts");
  const body = new MirBody();
  const block = body.newBlockIn(-1);
  const value = body.newValue(VK_PARAM, MTY_UNKNOWN, 0);
  const array = body.emitValue(block, OP_ARR_NEW, MTY_UNKNOWN, MTY_UNKNOWN, body.allocExtra([2, 1, value]));
  const zero = body.emitValue(block, OP_CONST_NUM, MTY_NUMBER, 0, 0);
  const item = body.emitValue(block, OP_ARR_GET, MTY_UNKNOWN, array, zero);
  const length = body.emitValue(block, OP_ARR_LEN, MTY_NUMBER, array, 0);
  body.setTerm(block, T_RETURN, item, -1, -1);

  const types = { getType: () => undefined };
  assert.equal(scalarReplaceArrays(body, { types }, () => () => false), 1);
  body.flattenAliases();
  assert.equal(body.termVal(block), value);
  const constant = body.valueDef(length);
  assert.equal(body.op(constant), OP_CONST_NUM);
  assert.equal(joinF64(body.a(constant), body.b(constant)), 1);
  assert.ok(body.instsOf(block).every(i => body.op(i) !== OP_ARR_NEW && body.op(i) !== OP_ARR_GET));
});

test("an array that its closures are called through goes only when none of them takes this", async () => {
  const build = await compile(`
    function self(this: unknown): number { return this === undefined ? 0 : 1; }
    export function arrows(i: number, x: number): number { const f = [() => x, () => x + 1]; return f[i & 1]!(); }
    function adder(x: number): () => number { let n = 0; return () => n += x; }
    export function made(i: number, x: number): number { const f = [adder(x), adder(1)]; return f[i & 1]!(); }
    function either(x: number): (this: unknown) => number { if (x > 1) return self; return () => x; }
    export function maybe(i: number, x: number): number { const f = [either(x), either(1)]; return f[i & 1]!(); }
    export function mixed(i: number, x: number): number { const f = [() => x, self]; return f[i & 1]!(); }
  `);
  const text = build();
  assert.doesNotMatch(text("arrows"), /arr\.new/);
  assert.doesNotMatch(text("made"), /arr\.new/);
  assert.match(text("mixed"), /arr\.new/);
  assert.match(text("maybe"), /arr\.new/);
});

test("resultless closure calls inline with their wrapper", async () => {
  const { OP_CALL_CLOSURE } = await import("../src/mir/ir/ops.ts");
  const build = await compile(`
    function visit(x: number, f: (n: number) => number): number { f(x); return x; }
    export function run(x: number): number { return visit(x, n => n + x); }
  `, mod => {
    const { body } = mod.funcs.find(fn => mod.def(fn.defIdx) === "demo:main.ts#visit");
    const calls = body.blockOrder().flatMap(b => body.instsOf(b)).filter(i => body.op(i) === OP_CALL_CLOSURE);
    assert.equal(calls.length, 1);
    body.setResult(calls[0], -1); // MIR permits a closure call whose result is discarded.
  });
  const text = build()("run");
  assert.doesNotMatch(text, /call @"demo:main.ts#visit"/);
  assert.doesNotMatch(text, /call\.closure/);
});

test("calls without a result inline, and arguments enter the callee at its parameter types", async () => {
  const build = await compile(`
    class P { x = 1; }
    class Q1 extends P { a = 0; }
    class Q2 extends P { b = 0; }
    function getX(p: P): number { return p.x; }
    function setX(p: P, v: number): void { p.x = v; }
    export function viaUnion(v: Q1 | Q2): number { setX(v, 3); return getX(v); }
  `);
  const generic = build({ disabled: new Set(["m3-inline-small"]) });
  assert.match(generic("viaUnion"), /call @"demo:main.ts#setX"/);
  const body = build()("viaUnion");
  assert.doesNotMatch(body, /call @"demo:main.ts#(?:getX|setX)"/);
  // the inlined p.x reads and writes the field of P, not a by-name property of the union
  assert.match(body, /field\.get/);
  assert.match(body, /field\.set/);
  assert.doesNotMatch(body, /prop\.(?:get|set)/);
});

test("an unknown first callback preserves the later known callback inlining", async () => {
  const build = await compile(`
    function both(x: number, first: (n: number) => number, second: (n: number) => number): number {
      return first(x) + second(x);
    }
    export function run(x: number, f: (n: number) => number): number { return both(x, f, n => n + x); }
  `);
  const text = build()("run");
  assert.doesNotMatch(text, /call @"demo:main.ts#both"/);
  assert.equal(text.match(/call\.closure/g)?.length, 1);
  assert.doesNotMatch(text, /env\.get|closure\.make/);
  assert.match(text, /num\.binop \+ v0, v0/);
});

test("accesses exposed by inlining are specialized inside m3-inline-small", async () => {
  const build = await compile(`
    class Shape { area(): number { return 1; } }
    class Sq extends Shape { override area(): number { return 4; } }
    function areaOf(s: Shape): number { return s.area(); }
    export function go(): number { return areaOf(new Sq()); }
    export function other(): number { return areaOf(new Shape()); }
  `);
  const without = build({ disabled: new Set(["m3-inline-small"]) });
  assert.match(without("go"), /call @"demo:main\.ts#areaOf"/);
  // m3-inline-small also copies the selected method in at the calls the re-specialization made
  const text = build()("go");
  assert.doesNotMatch(text, /send|call @"demo:main\.ts#Sq\.area"/);
  assert.match(text, /const\.num 4/);
});


test("known array callbacks produce thin map/filter/forEach loops", async () => {
  const build = await compile(`
    export function run(xs: number[], k: number): number[] {
      const ys = xs.map(x => x + k).filter(x => x > k);
      ys.forEach(x => { k += x; });
      return ys;
    }
  `);
  const text = build()("run");
  assert.doesNotMatch(text, /call\.closure|call @"std:src\/collections\/array.ts#Array\$(?:map|filter|forEach)"/);
});

test("captured machine scalars retain their narrow storage; references retain GC-visible Value storage", async () => {
  const { boxRep } = await import("../src/mir/legalization/m4-legalize-rep.ts");
  const { TY_BOX, TY_MACHINE, MACH_F32 } = await import("../src/hir/types/types.ts");
  const { MTY_I32, MTY_INT, MTY_STRING, REP_I32, REP_I64, REP_F32, REP_VALUE } = await import("../src/mir/ir/ops.ts");
  for (const [inner, expected] of [[MTY_I32, REP_I32], [MTY_INT, REP_I64], [2, REP_F32], [MTY_STRING, REP_VALUE]]) {
    const view = { types: { getType: t => t === 1 ? { tag: TY_BOX, inner } : { tag: TY_MACHINE, machine: MACH_F32 } } };
    assert.equal(boxRep(view, 1), expected);
  }
});

test("a check that reads a tuple's elements is dropped only while nothing can have written them", async () => {
  const build = await compile(`
    type One = readonly [number];
    export function same(x: unknown): boolean { const a = x as One; const b = x as One; return a === b; }
    export function written(x: unknown, alias: unknown[]): boolean { const a = x as One; alias[0] = "bad"; const b = x as One; return a === b; }
    export function repeated(x: unknown, alias: unknown[]): boolean {
      const a = x as One;
      alias[0] = 2;
      const b = x as One, c = x as One, d = x as One;
      return a === b && b === c && c === d;
    }
    export function plain(x: unknown, alias: unknown[]): boolean { const a = x as Date; alias[0] = "bad"; const b = x as Date; return a === b; }
  `);
  const checks = (name) => build()(name).match(/convert\.check/g)?.length ?? 0;
  assert.deepEqual([checks("same"), checks("written"), checks("plain")], [1, 2, 1]);
  assert.equal(checks("repeated"), 2);
});

test("an unused number array goes with its initialisers only when they are numbers already", async () => {
  const build = await compile(`
    export function proven(x: number): number { const unused: number[] = [x, x + 1]; return x; }
    export function read(a: [number]): number { const unused: number[] = [a[0]]; return 1; }
    export function boxed(a: [number]): number { const unused: unknown[] = [a[0]]; return 1; }
  `);
  const opt = build();
  assert.doesNotMatch(opt("proven"), /arr\.new/);
  assert.match(opt("read"), /arr\.new/);
  assert.doesNotMatch(opt("boxed"), /arr\.new/);
});
