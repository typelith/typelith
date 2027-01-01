// The release allocation-fate log (src/mir/analysis/escape-report.ts) and `lith inspect facts --escape`
// (src/driver/commands/facts.ts). The real checker HIR through runReleasePasses: one test per fate and heap reason,
// negatives (recording never changes the MIR; a pass that did not run leaves `not-analyzed`, never a guess), the origin of an
// allocation inlined across modules, and an end-to-end CLI run.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { mkdtempDisposableSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import { FateLog, ESCAPE_REPORT_SCHEMA } from "../src/mir/analysis/escape-report.ts";
import { runReleasePasses } from "../src/mir/pipeline/release-pipeline.ts";
import { lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { printFunc } from "../src/mir/ir/print.ts";
import { splitModuleKey } from "../src/hir/ids.ts";
import { escapeHistogram, factsRequest, formatEscape, reasonText } from "../src/driver/commands/facts.ts";
import { compileSource } from "./support/front-end.mjs";
import { runLith } from "./support/lith.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LITH = resolve(HERE, "../../..");

/** Lower the demo package's modules, run the release passes with a fate log; `withLog: false` runs without one. */
async function release(src, options = {}, extra = {}, withLog = true) {
  const out = await compileSource(src, { stdClosure: true }, extra);
  const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std?.index.lib);
  const run = (log) => {
    const mods = view.initOrder.filter(k => splitModuleKey(k).pkg === "demo").map(k => lowerModuleMir1(out.hirModules.get(k), view));
    const r = runReleasePasses(view, mods, { ...options, ...(log ? { fates: log } : {}) });
    const text = (key) => printFunc(r.modules.find(m => m.instances.some(i => i.defKey === key)).mir1, r.modules.flatMap(m => m.instances).find(i => i.defKey === key).func);
    return { r, text };
  };
  const log = withLog ? new FateLog(view) : undefined;
  const { r, text } = run(log);
  const report = log?.report(undefined, out.sourceBytes);
  return { r, text, report, view, rerun: run };
}

const sitesIn = (report, fn) => report.sites.filter(s => s.instance === `demo:main.ts#${fn}`);
/** The allocations written in fn: its own instance's, or (capture-shape cloning drops a closure-creating function inlining left unreferenced) its inline copies'. */
const writtenIn = (report, r, fn) => r.modules.some(m => m.instances.some(i => i.defKey === `demo:main.ts#${fn}`))
  ? sitesIn(report, fn) : report.sites.filter(s => s.function === fn);
const one = (report, fn, pred = () => true) => {
  const all = sitesIn(report, fn).filter(pred);
  assert.equal(all.length, 1, `${fn}: ${JSON.stringify(sitesIn(report, fn))}`);
  return all[0];
};

const CLASSES = `class P { x: number; y: number; constructor(x: number, y: number) { this.x = x; this.y = y; } }
class L { next: L | null = null; id: number; constructor(id: number) { this.id = id; } }
`;

describe("escape report: fates and reasons (real checker)", () => {
  it("object SROA joins writes and drills repeated, visible and hidden captures in all inline copies", async () => {
    const src = readFileSync(join(LITH, "tests/trace/own/sroa-object/capture.ts"), "utf8");
    const { report, r, text } = await release(src);
    assert.match(text("demo:main.ts#acrossBlock"), /field\.get|get\.table/);
    for (const fn of ["event", "pair", "choose", "loop"]) {
      // event and pair create closures and are inlined into the module body: only that copy is emitted (capture-shape cloning
      // m3-capture-shapes drops the unreferenced function), and the literal written in them is scalar-replaced there.
      const inlined = fn === "event" || fn === "pair";
      const objects = writtenIn(report, r, fn).filter(s => s.kind !== "closure");
      assert.equal(objects.length, fn === "choose" ? 2 : 1, JSON.stringify(objects));
      for (const s of objects) assert.deepEqual([s.fate, s.pass], ["sroa", "m3-sroa-object"]);
      if (inlined) assert.ok(!r.modules.some(m => m.instances.some(i => i.defKey === `demo:main.ts#${fn}`)), fn);
      else assert.doesNotMatch(text(`demo:main.ts#${fn}`), /obj\.new|class\.new|alloc\.stack|field\.(get|set)/);
    }
    assert.match(text("demo:main.ts#choose"), /b\d+\(v\d+:/);
    const arrow = fn => text(r.modules.flatMap(m => m.instances).find(i => i.defKey.startsWith(`demo:main.ts#${fn}.$arrow`)).defKey);
    assert.match(arrow("pair"), /env\.get v0, 1/);
    assert.doesNotMatch(arrow("pair"), /field\.get|get\.table/);
    assert.doesNotMatch(arrow("event"), /\$cap\$|call @.*get\$current|get\.table .*"current"/);
    assert.match(arrow("event"), /field\.get .*"value"/);
    assert.ok(r.stats.get("m3-drill-captures").rewrites >= 2);
    const off = await release(src, { disabled: new Set(["m3-drill-captures"]) });
    // pair is inlined into the module body (and dropped): its literal stays there without drilling
    assert.match(off.text("demo:main.ts#<init>"), /obj\.new/);
  });

  it("identity, weak keys, writes, leaking constructors, exceptional joins and suspension retain objects", async () => {
    const src = readFileSync(join(LITH, "tests/trace/own/sroa-object/effects.ts"), "utf8") + `
class Point { constructor(public x: number) {} }
export function identity(n: number, q: Point): boolean { const p = new Point(n); return p === q; }
export function weak(n: number, m: WeakMap<object, number>): number | undefined { const p = { n }; return m.get(p); }
export function two(n: number) { const p = new Point(n); return [() => p.x, () => ++p.x]; }
export function mutate(n: number) { const p = new Point(n); p.x = 0; return () => p.x; }
export function leak(n: number) { const p = new Leaks(n); return () => p.x; }
export function side(n: number) { const p = { x: n, get y() { return ++this.x; } }; return () => p.y; }
`;
    const { report, text, r } = await release(src);
    for (const fn of ["identity", "weak", "two", "mutate", "leak", "mutable", "guarded", "side"]) {
      // mutable is inlined into the module body and dropped: its literal is checked in that copy
      const objects = writtenIn(report, r, fn).filter(s => s.kind === "object-literal" || (fn !== "guarded" && s.kind === "class-new"));
      assert.equal(objects.length, 1, `${fn}: ${JSON.stringify(objects)}`);
      const object = objects[0];
      assert.equal(object.fate, "heap", JSON.stringify(object));
    }
    assert.match(text("demo:main.ts#leak"), /class\.new/);
    assert.doesNotMatch(text("demo:main.ts#leak"), /call @.*Leaks\.constructor/);
    const frame = report.sites.filter(s => s.kind === "object-literal" && s.function.includes("steps"));
    assert.ok(frame.length > 0 && frame.every(s => s.fate === "heap"), JSON.stringify(frame));
  });

  it("stack, sroa and every escape route of m3-stack-reuse, with source positions", async () => {
    const src = CLASSES + `let keep: P | null = null;
export function local(n: number): number { let s = 0; for (let i = 0; i < n; i++) { const p = new P(i, 2); s += p.x * p.y; } return s; }
export function stored(n: number): number { const p = new P(n, 1); keep = p; return p.x; }
export function returned(n: number): P { return new P(n, n); }
export function captured(n: number): () => number { const p = new P(n, 1); return () => p.x; }
export function holder(): number { const h = new L(1); h.next = new L(2); return h.next.id; }
export function pick(a: number, b: number): number { return [a, b][1]!; }
export function thrown(n: number): number { if (n > 1) throw new P(n, 0); return n; }
console.log(local(3), stored(1), returned(2).y, captured(3)(), holder(), pick(1, 2), thrown(0));
`;
    const { report } = await release(src, { disabled: new Set(["m3-sroa-object", "m3-drill-captures"]) });
    assert.equal(report.schema, ESCAPE_REPORT_SCHEMA);
    const local = one(report, "local", s => s.kind === "class-new");
    assert.equal(local.fate, "stack");
    assert.equal(local.reason, null);
    assert.equal(local.line, 4, "the new P(...) of `local` is on line 4");
    assert.equal(local.module, "demo:main.ts");
    assert.equal(local.function, "local");
    const stored = one(report, "stored", s => s.kind === "class-new");
    assert.deepEqual([stored.fate, stored.reason, stored.via, stored.pass], ["heap", "escapes", "global", "m3-stack-reuse"]);
    assert.equal(one(report, "returned", s => s.kind === "class-new").via, "return");
    assert.equal(one(report, "captured", s => s.kind === "class-new").via, "capture");
    assert.equal(one(report, "thrown", s => s.kind === "class-new").via, "throw");
    // the closure of `captured` has no stack lowering; the report names its escape
    const closure = one(report, "captured", s => s.kind === "closure");
    assert.deepEqual([closure.fate, closure.reason, closure.via], ["heap", "escapes", "return"]);
    // the holder is on the stack, the object stored into its slot escapes via a field store
    const holder = sitesIn(report, "holder").filter(s => s.kind === "class-new");
    assert.deepEqual(holder.map(s => s.fate).sort(), ["heap", "stack"]);
    assert.equal(holder.find(s => s.fate === "heap").via, "field-store");
    const pick = one(report, "pick");
    assert.deepEqual([pick.kind, pick.fate, pick.pass, pick.reason], ["array-literal", "sroa", "m3-sroa-array", null]);
    for (const s of report.sites) assert.equal(s.fate === "heap", s.reason !== null, JSON.stringify(s));
    assert.match(formatEscape(report), /escapes via global/);
  });

  it("callee-param and dynamic-call (inlining off), with the MIR₁ argument use", async () => {
    const src = CLASSES + `function use(p: { x: number; y: number }): number { return p.x + p.y; }
export function direct(n: number): number { return use({ x: n, y: 1 }); }
function useX(p: { x: number }): number { return p.x; }
export function widened(n: number): number { const o = { x: n, y: 2 }; return useX(o) + o.y; }
export function dynamic(f: (o: { a: number }) => number): number { return f({ a: 1 }); }
console.log(direct(1), widened(2), dynamic(o => o.a));
`;
    const options = { disabled: new Set(["m3-inline-hof", "m3-inline-small"]) };
    const local = await release(src, options);
    const borrowed = one(local.report, "direct", s => s.kind === "object-literal");
    assert.deepEqual([borrowed.fate, borrowed.pass, borrowed.reason], ["stack", "m3-stack-reuse", null]);
    assert.deepEqual(borrowed.argument, { callee: "demo:main.ts#use", param: 0 });
    const narrow = one(local.report, "widened", s => s.kind === "object-literal");
    assert.deepEqual([narrow.fate, narrow.pass, narrow.reason], ["stack", "m3-stack-reuse", null]);
    const dynamic = one(local.report, "dynamic", s => s.kind === "object-literal");
    assert.deepEqual([dynamic.fate, dynamic.via], ["heap", "dynamic-call"]);
    assert.deepEqual(dynamic.argument, { callee: null, param: 0 });
    // Taking the same reader as a function value prevents a closed direct-call summary.
    // Keep exercising the precise heap diagnosis on exactly the same allocation.
    const { report } = await release(src + "console.log([use][0]!({ x: 2, y: 3 }), [useX][0]!({ x: 2 }));", options);
    const direct = one(report, "direct", s => s.kind === "object-literal");
    assert.deepEqual([direct.reason, direct.via, direct.callee, direct.param], ["escapes", "callee-param", "demo:main.ts#use", 0]);
    assert.deepEqual(direct.argument, { callee: "demo:main.ts#use", param: 0 });
    assert.equal(reasonText(direct), "escapes via callee-param demo:main.ts#use#0");
    // the literal reaches useX through a convert.widen to the parameter type: the label follows the conversion
    const widened = one(report, "widened", s => s.kind === "object-literal");
    assert.deepEqual([widened.via, widened.callee], ["callee-param", "demo:main.ts#useX"], JSON.stringify(widened));
    const dyn = one(report, "dynamic", s => s.kind === "object-literal");
    assert.deepEqual([dyn.fate, dyn.via], ["heap", "dynamic-call"]);
    assert.deepEqual(dyn.argument, { callee: null, param: 0 });
  });

  it("caps: STACK_OBJECTS_MAX, STACK_OBJECT_SLOTS, STACK_FRAME_WORDS", async () => {
    const many = Array.from({ length: 17 }, (_, k) => `const a${k} = new P(${k}, 1);`).join(" ");
    const sum = Array.from({ length: 17 }, (_, k) => `a${k}.x`).join(" + ");
    // object literals: their slots need no constructor to inline (a 30-field constructor is too big for m3-inline-small)
    const wide = (n, base) => `{ ${Array.from({ length: n }, (_, k) => `f${k}: ${base} + ${k}`).join(", ")} }`;
    const src = CLASSES + `export function count(): number { ${many} return ${sum}; }
export function slots(n: number): number { const w = ${wide(33, "n")}; return w.f0 + w.f32; }
export function words(n: number): number { const a = ${wide(30, "n")}, b = ${wide(30, "n")}, c = ${wide(30, "n")}, d = ${wide(30, "n")}, e = ${wide(30, "n")}; return a.f1 + b.f1 + c.f1 + d.f1 + e.f1; }
console.log(count(), slots(1), words(2));
`;
    const { report } = await release(src, { disabled: new Set(["m3-sroa-object", "m3-drill-captures"]) });
    const promoted = (await release(src)).report;
    for (const [fn, n] of [["count", 17], ["slots", 1], ["words", 5]])
      assert.equal(sitesIn(promoted, fn).filter(s => s.fate === "sroa").length, n);
    const count = sitesIn(report, "count").filter(s => s.kind === "class-new");
    assert.equal(count.filter(s => s.fate === "stack").length, 16);
    const capped = count.filter(s => s.fate === "heap");
    assert.equal(capped.length, 1);
    assert.deepEqual([capped[0].reason, capped[0].cap, capped[0].limit, capped[0].need], ["cap-exceeded", "STACK_OBJECTS_MAX", 16, 17]);
    const slots = one(report, "slots", s => s.kind === "object-literal");
    assert.deepEqual([slots.reason, slots.cap, slots.limit], ["cap-exceeded", "STACK_OBJECT_SLOTS", 32]);
    const words = sitesIn(report, "words").filter(s => s.kind === "object-literal");
    assert.equal(words.filter(s => s.fate === "stack").length, 4, "a fifth 30-slot object exceeds 128 words");
    assert.equal(words.find(s => s.fate === "heap").cap, "STACK_FRAME_WORDS");
  });

  it("module-init, materialized rest, and not-analyzed when m3-stack-reuse is disabled", async () => {
    const src = CLASSES + `const g = new P(1, 2);
export function rest(o: Record<string, number>): Record<string, number> { const { a, ...others } = o; return a !== undefined && a > 0 ? others : o; }
export function local(): number { const p = new P(3, 4); return p.x; }
console.log(g.x, rest({ a: 1, b: 2 }).b, local());
`;
    const { report } = await release(src, { disabled: new Set(["m3-sroa-object", "m3-drill-captures"]) });
    const init = report.sites.find(s => s.kind === "class-new" && s.line === 3);
    assert.deepEqual([init.fate, init.reason, init.detail], ["heap", "not-eligible", "module-init"]);
    const rest = one(report, "rest", s => s.kind === "object-rest");
    assert.deepEqual([rest.fate, rest.reason], ["heap", "materialized-rest"]);
    assert.equal(rest.line, 4);
    assert.equal(one(report, "local", s => s.kind === "class-new").fate, "stack");
    const off = await release(src, { disabled: new Set(["m3-stack-reuse", "m3-sroa-object"]) });
    const unrecorded = one(off.report, "local", s => s.kind === "class-new");
    assert.deepEqual([unrecorded.fate, unrecorded.reason], ["heap", "not-analyzed"], "no pass decided: never guessed");
  });

  it("an allocation inlined from another module keeps its origin; dead copies are `removed`", async () => {
    const lib = `export function mk(x: number): { x: number; y: number } {\n  return { x, y: x + 1 };\n}\n`;
    const src = `import { mk } from "./lib.js";
export function sum(n: number): number { const o = mk(n); return o.x + o.y; }
export function drop(n: number): number { const o = { n }; return n; }
console.log(sum(1), drop(2));
`;
    const { report } = await release(src, {}, { "lib.ts": lib });
    const copy = sitesIn(report, "sum").filter(s => s.kind === "object-literal");
    assert.equal(copy.length, 1, JSON.stringify(sitesIn(report, "sum")));
    assert.equal(copy[0].module, "demo:lib.ts", "the copy points at where the literal is written");
    assert.equal(copy[0].function, "mk");
    assert.equal(copy[0].line, 2);
    assert.equal(copy[0].instance, "demo:main.ts#sum");
    const drop = one(report, "drop", s => s.kind === "object-literal");
    assert.equal(drop.fate, "removed", JSON.stringify(drop));
    assert.ok(drop.pass !== undefined);
  });

  it("recording never changes the release MIR", async () => {
    const src = CLASSES + `let keep: L | null = null;
export function f(n: number): number { const p = new P(n, 1); const l = new L(n); keep = l; return [p.x, p.y][0]! + l.id; }
console.log(f(2));
`;
    const a = await release(src, {}, {}, false);
    const b = await release(src);
    assert.equal(b.text("demo:main.ts#f"), a.text("demo:main.ts#f"));
    assert.ok(b.report.sites.length >= 3);
  });
});

describe("inspect facts: arguments and text", () => {
  it("requires --escape and refuses options it sets itself", () => {
    assert.deepEqual(factsRequest(["--escape", "a.ts", "--lib", "x.a"]), { escape: true, build: ["a.ts", "--lib", "x.a"] });
    assert.throws(() => factsRequest(["a.ts"]), /--escape/);
    assert.throws(() => factsRequest(["--escape", "--emit", "ll"]), /--emit is not accepted/);
    assert.throws(() => factsRequest(["--escape", "--dev"]), /--dev/);
  });
  it("histogram counts emitted sites only", () => {
    const s = (o) => ({ module: "m:a.ts", function: "f", defKey: "m:a.ts#f", instance: "m:a.ts#f", line: 1, column: 1, kind: "object-literal", fate: "heap", reason: "escapes", via: "return", emitted: true, ...o });
    const h = escapeHistogram({ schema: ESCAPE_REPORT_SCHEMA, sites: [s({}), s({ emitted: false }), s({ fate: "stack", reason: null })] });
    assert.equal(h.sites, 2);
    assert.deepEqual(h.byKind["object-literal"], { heap: 1, stack: 1 });
    assert.deepEqual(h.heap, { "escapes via return": 1 });
  });
});

describe("lith inspect facts --escape end to end", () => {
  it("--json prints the v1 report in the CLI envelope; -o keeps the .ll units", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-facts-"));
    const root = tmp.path;
    writeFileSync(join(root, "main.ts"), CLASSES + `let keep: P | null = null;
class Derived extends P {}
function f(n: number): number {
  const p = new P(n, 2); keep = new P(n, 3);
  const literal = { n };
  console.log(literal.n);
  let s = p.x * p.y;
  // big enough not to be inlined into <module_init> (module-init allocations are never on the stack)
  for (let i = 0; i < n; i++) { s += i * 3; if (s > 100) s -= 7; else s += 3; s = s % 1000; if (i % 3 === 0) s += 11; }
  for (let j = 0; j < n; j++) { s += j * 5; if (s > 50) s -= 1; else s += 2; s = s % 999; if (j % 4 === 1) s -= 13; }
  for (let k = 0; k < n; k++) { s += k * 7; if (s > 70) s -= 3; else s += 5; s = s % 997; if (k % 5 === 2) s += 17; }
  return s;
}
console.log(f(2), keep !== null, new Derived(0, 1).x);
`);
    const ll = join(root, "ll");
    const json = await runLith(["inspect", "facts", "--escape", "--json", join(root, "main.ts"), "--no-cache", "--jobs", "1", "-o", ll]);
    assert.equal(json.code, 0, json.stderr);
    const env = JSON.parse(json.stdout);
    assert.equal(env.schemaVersion, 1);
    assert.equal(env.status, 0);
    assert.equal(env.result.schema, ESCAPE_REPORT_SCHEMA);
    const f = env.result.sites.filter(s => s.instance === "demo:main.ts#f" || s.defKey.endsWith("#f"));
    assert.ok(f.some(s => s.fate === "sroa" && s.pass === "m3-sroa-object"), JSON.stringify(f));
    assert.ok(f.some(s => s.fate === "stack"), JSON.stringify(f));
    assert.ok(f.some(s => s.fate === "heap" && s.via === "global"), JSON.stringify(f));
    assert.ok(readdirSync(ll).some(n => n.endsWith(".ll")));
    const text = await runLith(["inspect", "facts", "--escape", join(root, "main.ts"), "--no-cache", "--jobs", "1"]);
    assert.equal(text.code, 0, text.stderr);
    assert.match(text.stdout, /^escape report \(lith\.escape-report\.v1\)/);
    assert.match(text.stdout, /escapes via global/);
    assert.equal((await runLith(["inspect", "facts", join(root, "main.ts")])).code, 2);
  });
});

describe("the receiver of a dynamic call", () => {
  it("escapes as the receiver, not as a parameter before the first", async () => {
    const { report } = await release("export function recv(f: () => string): string { const o = { n: 1, f }; return o.f(); }\nconsole.log(recv(() => \"x\"));\n");
    const site = one(report, "recv", s => s.kind === "object-literal");
    assert.deepEqual([site.via, site.param], ["receiver", undefined], JSON.stringify(site));
  });
});
