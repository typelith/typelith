// (src/mir/optimization/m3-capture-shapes.ts): closure bodies cloned for the literal
// captures of their creation sites. The real checker HIR through runReleasePasses; the corpus fixtures own/capture-shape/* run the same
// programs end to end (dev and release, byte-equal to Node).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { splitModuleKey } from "../src/hir/ids.ts";
import { lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { FateLog } from "../src/mir/analysis/escape-report.ts";
import { CloneBudget, SHAPE_SPEC_BUDGET, SHAPE_SPEC_CAP } from "../src/mir/optimization/m3-instantiate.ts";
import { OP_CLOSURE_MAKE, OP_FIELD_GET, OP_GET_TABLE, OP_HAS_TABLE } from "../src/mir/ir/ops.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { runReleasePasses } from "../src/mir/pipeline/release-pipeline.ts";
import { compileSource } from "./support/front-end.mjs";

const fixture = name => readFileSync(new URL(`../../../tests/trace/own/capture-shape/${name}.ts`, import.meta.url), "utf8");

async function program(src, options = {}, extra = {}) {
  const fe = await compileSource(src, { stdClosure: true }, extra);
  const view = programViewOf(fe.program, fe.std.index.lang, fe.hirModules, fe.std?.index.lib);
  const lower = () => view.initOrder.filter(k => splitModuleKey(k).pkg === "demo").map(k => lowerModuleMir1(fe.hirModules.get(k), view));
  const fates = new FateLog(view);
  const result = runReleasePasses(view, lower(), { ...options, fates });
  const all = result.modules.flatMap(m => m.instances);
  const copies = base => all.filter(i => (i.captures?.base ?? i.defKey) === base);
  return { view, all, copies, result, lower, sites: fates.report(undefined, fe.sourceBytes).sites };
}

function ops(inst, code) {
  const body = inst.func.body;
  return body.blockOrder().flatMap(b => body.instsOf(b).filter(i => body.op(i) === code));
}
const dynamic = inst => ops(inst, OP_GET_TABLE).length + ops(inst, OP_HAS_TABLE).length;

test("component bodies, getter objects and nested closures specialize per capture shape", async () => {
  const { copies, all } = await program(fixture("specialize"));
  const button = copies("demo:main.ts#Button.$arrow0");
  // four sites, three shapes (two sites write { id, label }), no other site: the original is not emitted
  assert.equal(button.length, 3);
  for (const i of button) assert.match(i.defKey, /@capture:[0-9a-f]{16}$/);
  const base = copies("demo:main.ts#Base.$arrow0");
  // one per Button copy (a getter object holding that copy's props) and the direct { id, disabled } site
  assert.equal(base.length, 4);
  for (const i of base) {
    assert.ok(i.captures.slots[0], i.defKey);
    // every read of the props, through the getter object's hidden capture field, is a slot read or a folded absence
    assert.equal(dynamic(i), 0, i.defKey);
  }
  const badge = copies("demo:main.ts#Badge.$arrow0");
  assert.equal(badge.length, 2);
  for (const i of badge) assert.equal(dynamic(i), 0, i.defKey);
  // the makers were inlined into the module body: no copy of the plain component function survives
  assert.ok(!all.some(i => i.defKey === "demo:main.ts#Badge"));
});

test("a written, deleted or parsed capture keeps its dynamic reads; recursion and patched slots keep one body", async () => {
  const { copies, all } = await program(fixture("negatives"));
  const show = copies("demo:main.ts#Show.$arrow0");
  // { id } (written after creation), { id, label, n } (deleted from), the typed JSON.parse result and the Object.assign
  // target are all open: absence is never folded there, so every body (a copy, or the original for the groups a copy would
  // not pay for) keeps a dynamic read.
  assert.ok(show.length >= 1);
  for (const i of show) {
    if (i.captures) assert.equal(i.captures.slots[0].open, true, i.defKey);
    assert.ok(dynamic(i) > 0, i.defKey);
  }
  // a closure that creates itself is on a creation cycle
  const tree = all.filter(i => i.defKey.startsWith("demo:main.ts#tree.$arrow"));
  assert.ok(tree.length >= 1 && tree.every(i => !i.captures));
  // the recursive step closure patches its own slot after birth: that slot is never bound
  for (const i of all.filter(i => i.captures && i.captures.base.startsWith("demo:main.ts#countdown."))) {
    const body = i.func.body;
    const make = body.blockOrder().flatMap(b => body.instsOf(b)).find(x => body.op(x) === OP_CLOSURE_MAKE);
    assert.ok(make === undefined || i.captures.slots.every(s => s === undefined || s.objects.length === 1));
  }
});

test("a creation site that appears after the decision (a restored maker) reaches the unbound original", async () => {
  const { copies, all } = await program(fixture("restored"));
  const attach = copies("demo:main.ts#attach.$arrow0");
  // Sheet's { role, modal } site gets a copy; the restored Button closure's { role, label } site names the original, which
  // is never bound (it used to be bound in place to the one site seen, and then read `modal` from `label`'s slot)
  const bound = attach.filter(i => i.captures);
  assert.equal(bound.length, 1);
  assert.match(bound[0].defKey, /@capture:[0-9a-f]{16}$/);
  assert.equal(dynamic(bound[0]), 0);
  const original = attach.filter(i => i.defKey === "demo:main.ts#attach.$arrow0");
  assert.equal(original.length, 1);
  assert.equal(original[0].captures, undefined);
  assert.ok(dynamic(original[0]) > 0);
  // the maker that came back (a C3 shape instance here) is emitted with the unbound closure it creates
  assert.ok(all.some(i => (i.shape?.base ?? i.defKey) === "demo:main.ts#Button"));
  assert.deepEqual(copies("demo:main.ts#Button.$arrow0").map(i => [i.defKey, i.captures]), [["demo:main.ts#Button.$arrow0", undefined]]);
});

function sums(count) {
  const keys = Array.from({ length: count }, (_, k) => `k${k}?: number`).join("; ");
  const reads = Array.from({ length: count }, (_, k) => `(p.k${k} ?? 0)`).join(" + ");
  const calls = Array.from({ length: count }, (_, k) => `Sum({ k${k}: ${k} });`).join("\n");
  return `interface P { ${keys} }
    const q: (() => number)[] = [];
    function Sum(p: P): void { q.push(() => ${reads}); }
    function main(): void { ${calls} }
    main();
    for (const f of q) console.log(f());`;
}

test("more capture shapes than SHAPE_SPEC_CAP: one shared body, every captured literal records the cap", async () => {
  const neg = await program(fixture("negatives"));
  assert.deepEqual(neg.copies("demo:main.ts#Sum.$arrow0").map(i => i.defKey), ["demo:main.ts#Sum.$arrow0"]);
  const { copies, sites } = await program(sums(SHAPE_SPEC_CAP + 1));
  assert.deepEqual(copies("demo:main.ts#Sum.$arrow0").map(i => i.defKey), ["demo:main.ts#Sum.$arrow0"]);
  const capped = sites.filter(s => s.cap === "SHAPE_SPEC_CAP" && s.pass === "m3-capture-shapes");
  assert.equal(capped.length, SHAPE_SPEC_CAP + 1);
  for (const s of capped) assert.deepEqual([s.fate, s.limit, s.need, s.kind], ["heap", SHAPE_SPEC_CAP, SHAPE_SPEC_CAP + 1, "object-literal"]);
});

test("a cap-sized group count still specializes, and the copies come from the unoptimized body", async () => {
  const { copies } = await program(sums(SHAPE_SPEC_CAP));
  const sum = copies("demo:main.ts#Sum.$arrow0");
  assert.equal(sum.length, SHAPE_SPEC_CAP);
  for (const i of sum) {
    assert.equal(dynamic(i), 0, i.defKey);
    assert.ok(ops(i, OP_FIELD_GET).length <= 1);
  }
});

test("cross-module creators, the switch, and determinism", async () => {
  const lib = { "queue.ts": readFileSync(new URL("../../../tests/trace/own/capture-shape/modules/queue.ts", import.meta.url), "utf8") };
  const src = readFileSync(new URL("../../../tests/trace/own/capture-shape/modules/main.ts", import.meta.url), "utf8");
  const a = await program(src, {}, lib);
  const row = a.copies("demo:main.ts#Row.$arrow0");
  assert.equal(row.length, 3);
  for (const i of row) assert.equal(dynamic(i), 0, i.defKey);
  const b = await program(src, {}, lib);
  assert.deepEqual(b.all.map(i => i.defKey), a.all.map(i => i.defKey));
  // m3-capture-shapes rides on m3-specialize-access: disabling it keeps every closure as written
  const off = await program(src, { disabled: new Set(["m3-specialize-access"]) }, lib);
  assert.ok(off.all.every(i => !i.captures));
});

test("the clone budget is one counter for shape and capture copies", () => {
  const budget = new CloneBudget();
  assert.equal(budget.remaining, SHAPE_SPEC_BUDGET);
  assert.equal(budget.take(SHAPE_SPEC_BUDGET - 1), true);
  assert.equal(budget.take(2), false);
  assert.equal(budget.remaining, 1);
});
