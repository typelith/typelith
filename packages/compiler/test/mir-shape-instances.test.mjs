import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { splitModuleKey } from "../src/hir/ids.ts";
import { instantiateModuleDev, lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { FateLog } from "../src/mir/analysis/escape-report.ts";
import { SHAPE_SPEC_BUDGET, SHAPE_SPEC_CAP, REPKEY_DEFAULT_OPEN } from "../src/mir/optimization/m3-instantiate.ts";
import { liveSize } from "../src/mir/optimization/m3-inline.ts";
import { OP_CONVERT_CHECK, OP_CALL, OP_GET_TABLE, OP_HAS_TABLE, OP_FIELD_GET } from "../src/mir/ir/ops.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { runReleasePasses } from "../src/mir/pipeline/release-pipeline.ts";
import { compileSource } from "./support/front-end.mjs";

const fixture = name => readFileSync(new URL(`../../../tests/trace/own/shape-flow/${name}.ts`, import.meta.url), "utf8");

async function program(src, extra = {}, options = {}) {
  const fe = await compileSource(src, { stdClosure: true, ...options }, extra);
  const view = programViewOf(fe.program, fe.std.index.lang, fe.hirModules, fe.std?.index.lib);
  const mods = view.initOrder.filter(k => splitModuleKey(k).pkg === "demo").map(k => lowerModuleMir1(fe.hirModules.get(k), view));
  const fates = new FateLog(view);
  const release = () => runReleasePasses(view, mods).modules.flatMap(m => m.instances);
  const all = runReleasePasses(view, mods, { fates }).modules.flatMap(m => m.instances);
  const instances = key => all.filter(i => (i.shape?.base ?? i.defKey) === key);
  return { view, mods, all, instances, release, sites: fates.report(undefined, fe.sourceBytes).sites };
}

function ops(inst, code) {
  const body = inst.func.body;
  return body.blockOrder().flatMap(b => body.instsOf(b).filter(i => body.op(i) === code));
}
const targets = inst => ops(inst, OP_CALL).map(i => inst.module.def(inst.func.body.a(i)));

test("plain shapes and getter class bind separate entries, C1 folds absent keys, dev stays shared", async () => {
  const { view, mods, instances, all, release } = await program(fixture("specialize"));
  const entries = instances("demo:main.ts#score");
  assert.equal(entries.length, 3);
  assert.equal(new Set(entries.map(i => i.repKey)).size, 3);
  for (const i of entries) {
    assert.match(i.repKey, /^shape:/);
    assert.equal(ops(i, OP_GET_TABLE).length, 0);
    assert.equal(ops(i, OP_HAS_TABLE).length, 0);
    assert.ok(ops(i, OP_FIELD_GET).length > 0);
  }
  const disabled = runReleasePasses(view, mods, { disabled: new Set(["m3-specialize-access"]) });
  assert.ok(disabled.modules.every(m => m.instances.every(i => !i.shape)));
  const cls = entries.find(i => typeof i.shape.flow.objects[0] === "string");
  assert.equal(cls.func.body.valueType(cls.func.params[0]), view.decl(cls.shape.flow.objects[0]).type);
  assert.deepEqual(release().map(i => i.defKey), all.map(i => i.defKey));
  assert.deepEqual(instantiateModuleDev(view, mods[0]).filter(i => i.defKey === "demo:main.ts#score").map(i => i.repKey), [REPKEY_DEFAULT_OPEN]);
});

test("generic k=1, recursive mixed edge and a function value keep the default ABI", async () => {
  const { instances } = await program(fixture("specialize-generic"));
  const key = "demo:main.ts#pick";
  const group = instances(key);
  assert.equal(group.length, 3);
  assert.ok(group.some(i => i.defKey === key));
  for (const i of group.filter(i => i.shape)) {
    assert.equal(i.shape.param, 1);
    assert.ok(targets(i).includes(key));
    assert.equal(ops(i, OP_GET_TABLE).length, 0);
  }
});

const pad = "s += p.n;".repeat(32);
function many(count, body = pad) {
  const fields = Array.from({ length: count }, (_, k) => `x${k}?: number`).join("; ");
  const calls = Array.from({ length: count }, (_, k) => `console.log(read({ n: 1, x${k}: 1 }));`).join("\n");
  return `type P = { n: number; ${fields} };
    function read(p: P) { let s = 0; ${body} return s; }
    function run() { ${calls} }
    run();`;
}

test("shape limit is inclusive, exceeding it keeps every call shared and records the cause", async () => {
  const key = "demo:main.ts#read";
  const at = await program(many(SHAPE_SPEC_CAP));
  assert.equal(at.instances(key).length, SHAPE_SPEC_CAP);
  const over = await program(many(SHAPE_SPEC_CAP + 1) + `
    class Other { n = 3; }
    function ordinary() { console.log(read(new Other())); }
    ordinary();`);
  assert.ok(over.sites.some(s => s.function === "ordinary" && s.via === "callee-param" && s.callee === key));
  assert.deepEqual(over.instances(key).map(i => i.defKey), [key]);
  assert.equal(over.sites.filter(s => s.cap === "SHAPE_SPEC_CAP" && s.need === SHAPE_SPEC_CAP + 1 && s.limit === SHAPE_SPEC_CAP).length, SHAPE_SPEC_CAP + 1);
});

test("charge all copies before rebinding any call", async () => {
  const key = "demo:main.ts#read";
  const { instances, mods } = await program(many(SHAPE_SPEC_CAP, "s += p.n;".repeat(Math.ceil(SHAPE_SPEC_BUDGET / SHAPE_SPEC_CAP / 2) + 1)));
  const size = liveSize(mods[0].funcs.find(f => mods[0].def(f.defIdx) === key).body);
  assert.ok(size < SHAPE_SPEC_BUDGET && size * SHAPE_SPEC_CAP > SHAPE_SPEC_BUDGET);
  assert.deepEqual(instances(key).map(i => i.defKey), [key]);
  assert.equal(targets(instances("demo:main.ts#run")[0]).filter(d => d === key).length, SHAPE_SPEC_CAP);
});

test("cross-module mutual recursion rebinds both backedges before copying", async () => {
  const { instances } = await program(`
    import { left } from "./lib.js";
    console.log(left({ n: 3 }));
  `, { "lib.ts": `
    interface P { n: number }
    export function left(p: P): number { let s = 0; ${pad} return s > 0 ? s : right(p); }
    function right(p: P): number { let s = 0; ${pad} return s > 0 ? s : left(p); }
  ` }, { assembleOptions: { entryModules: ["demo:main.ts"] } });
  const [left] = instances("demo:lib.ts#left").filter(i => i.shape);
  const [right] = instances("demo:lib.ts#right").filter(i => i.shape);
  assert.equal(instances("demo:lib.ts#left").length, 1);
  assert.equal(instances("demo:lib.ts#right").length, 1);
  assert.ok(targets(left).includes(right.defKey));
  assert.ok(targets(right).includes(left.defKey));
});

test("taking the function value alone keeps a default beside the direct clone", async () => {
  const { instances } = await program(`
    interface P { n: number }
    function read(p: P) { let s = 0; ${pad} return s; }
    function get() { return read; }
    console.log(read({ n: 1 }), get()({ n: 2 }));
  `);
  const group = instances("demo:main.ts#read");
  assert.equal(group.length, 2);
  assert.equal(group.filter(i => i.repKey === REPKEY_DEFAULT_OPEN).length, 1);
});

test("open alias at one site prevents absence folding in the shared shape", async () => {
  const { instances } = await program(`
    interface P { n: number; a?: number }
    function read(p: P) { let s = 0; ${pad} return "a" in p ? s : 0; }
    function run() {
      const other: P = { n: 2 };
      other.a = 1;
      console.log(read({ n: 1 }), read(other));
    }
    run();
  `);
  const group = instances("demo:main.ts#read");
  assert.equal(group.length, 1);
  assert.equal(group[0].shape.flow.open, true);
  assert.equal(ops(group[0], OP_HAS_TABLE).length, 1);
});

test("an externally callable module export keeps its original entry", async () => {
  const { instances, view } = await program(`
    import { read } from "./lib.js";
    console.log(read({ n: 3 }));
  `, { "lib.ts": `
    export function read(p: { n: number }): number { let s = 0; ${pad} return s; }
  ` });
  const key = "demo:lib.ts#read";
  assert.equal(view.decl(key).entryExport, true);
  assert.equal(instances(key).length, 2);
  assert.ok(instances(key).some(i => i.defKey === key));
});

test("no shape entry without a resolved access on the selected parameter", async () => {
  const key = "demo:main.ts#read";
  const { instances } = await program(many(2, "s += 1;".repeat(60)));
  assert.deepEqual(instances(key).map(i => i.defKey), [key]);
});

test("a profitable parameter cannot pay for duplicating a tuple guard or an unrelated dynamic read", async () => {
  const key = "demo:main.ts#read";
  for (const expr of ["(other as [number, number])[0]", "(other as { x: number }).x"]) {
    const { instances } = await program(`
      interface P { n: number; extra?: number }
      function read(p: P, other: unknown) { let s = 0; ${pad} return s + ${expr}; }
      function run(other: unknown) {
        console.log(read({ n: 1 }, other), read({ n: 2, extra: 3 }, other));
      }
      export { run };
    `);
    assert.deepEqual(instances(key).map(i => i.defKey), [key], expr);
    if (expr.endsWith(".x")) assert.ok(ops(instances(key)[0], OP_GET_TABLE).length > 0);
    else assert.ok(ops(instances(key)[0], OP_CONVERT_CHECK).length > 0);
  }
});

test("only the closed shape clears every dispatch, the open edge stays shared", async () => {
  const key = "demo:main.ts#read";
  const { instances } = await program(`
    interface P { n: number; extra?: number }
    function read(p: P) { let s = 0; ${pad} return "extra" in p ? s : 0; }
    function run() {
      const open: P = { n: 1 };
      open.extra = 2;
      console.log(read(open), read({ n: 3, extra: 4 }));
    }
    run();
  `);
  const group = instances(key);
  assert.equal(group.length, 2);
  const copy = group.find(i => i.shape);
  assert.equal(ops(copy, OP_HAS_TABLE).length, 0);
  assert.equal(ops(group.find(i => !i.shape), OP_HAS_TABLE).length, 1);
  assert.deepEqual(targets(instances("demo:main.ts#run")[0]).filter(k => k === key || k === copy.defKey), [key, copy.defKey]);
});

test("inlining a small helper cannot reintroduce an unrelated pget in each copy", async () => {
  const { instances } = await program(`
    interface P { n: number; extra?: number }
    function lookup(other: unknown) { return (other as { x: number }).x; }
    function read(p: P, other: unknown) { let s = 0; ${pad} return s + lookup(other); }
    export function run(other: unknown) {
      console.log(read({ n: 1 }, other), read({ n: 2, extra: 3 }, other));
    }
  `);
  const reads = instances("demo:main.ts#read");
  assert.equal(reads.length, 2);
  for (const i of reads) {
    assert.ok(targets(i).includes("demo:main.ts#lookup"));
    assert.equal(ops(i, OP_GET_TABLE).length, 0);
  }
});
