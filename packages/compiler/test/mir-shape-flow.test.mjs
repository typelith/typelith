import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { extractSummary, FLOW_NONE } from "../src/mir/facts/m2-extract-summary.ts";
import { FLOW_SET_CAP, solveTfa } from "../src/mir/facts/m2-solve-tfa.ts";
import { instantiateDefault } from "../src/mir/optimization/m3-instantiate.ts";
import { specializeAccess } from "../src/mir/optimization/m3-specialize-access.ts";
import { lowerOpenPoly } from "../src/mir/legalization/m4-lower-open-poly.ts";
import { OP_CALL } from "../src/mir/ir/ops.ts";
import { printFunc } from "../src/mir/ir/print.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { runReleasePasses } from "../src/mir/pipeline/release-pipeline.ts";
import { compileSource } from "./support/front-end.mjs";

async function program(src) {
  const fe = await compileSource(src, { stdClosure: true });
  const view = programViewOf(fe.program, fe.std.index.lang, fe.hirModules, fe.std.index.lib);
  const mod = lowerModuleMir1(fe.hirModules.get("demo:main.ts"), view);
  const plan = solveTfa(view, [extractSummary(mod)]);
  function instance(name) {
    return instantiateDefault(view, mod, mod.funcs.find(f => mod.def(f.defIdx) === mod.moduleKey + "#" + name));
  }
  function specialized(name) {
    const inst = instance(name);
    const calls = [];
    specializeAccess(view, plan, inst, undefined, calls);
    for (const i of calls) assert.equal(inst.func.body.op(i), OP_CALL);
    return { text: printFunc(mod, inst.func), calls };
  }
  return { view, mod, plan, instance, specialized };
}

test("interface parameter receives a fixed shape or a captured literal class", async () => {
  const src = readFileSync(new URL("../../../tests/trace/own/shape-flow/closed.ts", import.meta.url), "utf8");
  const { specialized, view, mod } = await program(src);
  const plain = specialized("read");
  assert.match(plain.text, /field.get v0, _, "n"/);
  const computed = specialized("computed");
  assert.equal(computed.calls.length, 1);
  assert.match(computed.text, /convert.check v0/);
  assert.match(computed.text, /call @".*get\$n"/);
  for (const { text } of [plain, computed]) {
    assert.match(text, /field.get .*"a"/);
    assert.match(text, /const.bool true/);
    assert.match(text, /const.undef/);
    assert.match(text, /const.bool false/);
    assert.doesNotMatch(text, /prop\.(get|has)/);
  }
  const release = runReleasePasses(view, [mod]);
  const fn = release.modules[0].instances.find(i => i.defKey.endsWith("#computed")).func;
  assert.doesNotMatch(printFunc(mod, fn), /call @".*get\$n"/);
});

test("unique inherited method and field devirtualize across a class union", async () => {
  const { specialized } = await program(`
    interface Pair { x: number; plus(y: number): number }
    class Base { x = 1; plus(y: number) { return this.x + y; } }
    class A extends Base {}
    class B extends Base {}
    function use(p: Pair) { return p.x + p.plus(3); }
    console.log(use(new A()), use(new B()));
  `);
  const { calls, text } = specialized("use");
  assert.equal(calls.length, 1);
  assert.match(text, /field.get .*#Base", "x"/);
  assert.match(text, /call @".*#Base.plus"/);
  assert.match(text, /convert.check v0/);
});

test("extension paths, mixed inputs and unknown origins preserve dynamic key tests", async () => {
  const { specialized } = await program(`
    interface P { n: number; a?: number }
    function write(p: P) { p.a = 1; }
    function shared(p: P) { return "a" in p ? p.a : p.n; }
    function spread(p: P) { return "a" in p ? p.a : p.n; }
    function assigned(p: P) { return "a" in p ? p.a : p.n; }
    function indexed(p: P) { return "a" in p ? p.a : p.n; }
    function changed(p: P) { return "a" in p ? p.a : p.n; }
    export function external(p: P) { return "a" in p ? p.a : p.n; }
    function go(p: P, key: "n" | "a", flag: boolean) {
      const a: P = {n: 1}, b: P = {n: 2}, c: P = {n: 3};
      write(a);
      b[key] = 2;
      Object.assign(c, p);
      console.log(changed(a), shared(flag ? a : {n: 1}), indexed(b), assigned(c), spread({...p}), external(a));
    }
    go({n: 4}, "a", true);
  `);
  for (const fn of ["shared", "spread", "assigned", "indexed", "changed", "external"]) {
    const { text } = specialized(fn);
    assert.match(text, /prop.has .*"a"/, text);
    assert.match(text, /prop.get .*"a"/, text);
  }
});

test("local dev reads use the slot before stack planning and preserve prototype names and mutations", async () => {
  const { view, mod, instance } = await program(`
    interface P { n: number; a?: number | undefined; missing?: number }
    function local(n: number) {
      const p: P = {n, a: undefined};
      console.log(p.n, p.missing, "missing" in p, "a" in p,
        "toString" in p, "constructor" in p, "hasOwnProperty" in p);
      const q: P = {n};
      q.a = 2;
      console.log(q.a, "a" in q);
    }
    local(1);
  `);
  const inst = instance("local");
  lowerOpenPoly(view, inst);
  const text = printFunc(mod, inst.func);
  assert.match(text, /field.get .*_, "n"/);
  assert.doesNotMatch(text, /table .*"missing"/);
  assert.match(text, /const.bool false/);
  assert.match(text, /const.bool true/);
  for (const name of ["toString", "constructor", "hasOwnProperty", "a"])
    assert.ok(text.split("\n").some(line => line.includes("has.table") && line.includes('"' + name + '"')), text);
  assert.match(text, /get.table .*"a"/);
});

test("class and ordered shape identities share the same bound, nullish is not bottom", () => {
  const plan = solveTfa({ allClasses: () => [], langDefs: () => new Set(), langItem: () => undefined, canonical: x => x, classInfo: () => undefined });
  const allocations = Array.from({length: FLOW_SET_CAP - 1}, (_, i) => ({object: [String(i)], uses: []}));
  allocations.push({object: "C", uses: []});
  const flow = () => plan.flowClasses("f", { ...FLOW_NONE, allocations, nullish: true });
  assert.equal(flow().nullish, true);
  assert.equal(flow().objects.length, 16);
  allocations.push({object: ["0"], uses: []});
  assert.equal(flow().objects.length, 16);
  allocations.push({object: ["new"], uses: []});
  assert.equal(flow(), undefined);
});

test("a shape read remaps across modules and remains a certified stack use", async () => {
  const fe = await compileSource(`
    import { read } from "./other.js";
    export function run(n: number) { return read({ spare: 0, n }); }
  `, { stdClosure: true }, { "other.ts": `
    interface Options { n: number; spare: number }
    export function read(p: Options) { return p.n; }
  ` });
  const view = programViewOf(fe.program, fe.std?.index.lang, fe.hirModules, fe.std?.index.lib);
  const mods = [...fe.hirModules.values()].map(seg => lowerModuleMir1(seg, view));
  const optimized = runReleasePasses(view, mods).modules.find(m => m.mir1.moduleKey === "demo:main.ts");
  const promoted = printFunc(optimized.mir1, optimized.instances.find(i => i.defKey.endsWith("#run")).func);
  assert.doesNotMatch(promoted, /alloc.stack|obj.new|field.get|get.table|call @/);
  const r = runReleasePasses(view, mods, { disabled: new Set(["m3-sroa-object"]) });
  const main = r.modules.find(m => m.mir1.moduleKey === "demo:main.ts");
  const run = main.instances.find(i => i.defKey.endsWith("#run"));
  const text = printFunc(main.mir1, run.func);
  assert.match(text, /alloc.stack/);
  assert.match(text, /field.get .*_, "n"/);
  assert.doesNotMatch(text, /get.table|call @/);
});

test("all shapes must agree, including aliases returned from visible calls", async () => {
  const { specialized } = await program(`
    interface P { n: number; a?: number }
    function make() : P { return { n: 1 }; }
    function read(p: P) { return "a" in p; }
    function either(p: P) { return "a" in p; }
    function absent(p: P) { return "a" in p; }
    function run(flag: boolean) {
      const p = make();
      p.a = 2;
      console.log(read(make()), read(p), either(flag ? { n: 2, a: 0 } : { n: 2 }),
        absent(flag ? { n: 3 } : { get n() { return 4; } }));
    }
    run(false);
  `);
  assert.match(specialized("read").text, /prop.has/);
  assert.match(specialized("either").text, /prop.has/);
  assert.match(specialized("absent").text, /const.bool false/);
});
