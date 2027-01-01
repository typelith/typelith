// Shadow probes stay only where the program may write a same-name own data property on a class object (soundness.md §7,
// Q4): fe/assemble/shadow-writes.ts collects the written names over the reachable code, and
// m3-instantiate folds the probes of every other key (ProgramView.mayShadow).

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

import { mayBeClassObject } from "../src/fe/assemble/open-keys.ts";
import { resolveMember } from "../src/fe/passes/t5/t5-members.ts";
import { TypeTable } from "../src/hir/types/types.ts";
import { devEmitContext } from "../src/driver/pipeline.ts";
import { printFunc } from "../src/mir/ir/print.ts";
import { instantiateModuleDev, lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { compileSource } from "./support/front-end.mjs";


// \`bump\` needs no receiver, so the subset lets a structural view hold it as a function property.
const CLASS = `class Counter {
  n = 1;
  bump(): number { return 2; }
}
interface Bumps { bump(): number }
function viaView(b: Bumps): number { return b.bump(); }
const c = new Counter();
console.log(c.bump(), viaView(c));
`;

/** The probes of `demo:main.ts` after the dev instantiation, and the view's answer for `bump`. */
async function probes(source, { hotLayout = false } = {}) {
  const out = await compileSource(source, { stdClosure: true });
  const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std.index.lib, hotLayout);
  const mir1 = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
  const byFunc = new Map(instantiateModuleDev(view, mir1).map((inst) => [inst.defKey, printFunc(mir1, inst.func)]));
  const text = [...byFunc.values()].join("\n");
  return { program: out.program, bump: view.mayShadow("bump"), view, byFunc, probes: text.match(/__rt_shadow(?:Read|ed)/g) ?? [], text };
}

async function releaseMir(source, fnSuffix) {
  const out = await compileSource(source, { stdClosure: true });
  const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std.index.lib);
  const mods = releaseLowering()(view, out.hirModules);
  const main = mods.find((m) => m.mir1.moduleKey === "demo:main.ts");
  assert.ok(main, "missing demo:main.ts");
  const inst = main.instances.find((x) => x.defKey.endsWith(fnSuffix));
  assert.ok(inst, `missing ${fnSuffix}`);
  return printFunc(inst.module, inst.func);
}

test("a class whose method name nothing writes keeps no shadow probe", async () => {
  const r = await probes(CLASS);
  const types = new TypeTable();
  const union = types.internUnion([types.internClass("demo:main.ts#Counter"), types.internNumber()]);
  assert.equal(resolveMember(r.program, types, union, "bump").fallback, "prototype");
  assert.equal(r.bump, false);
  assert.deepEqual(r.probes, [], r.text);
});

test("a structural write of the method's name keeps the probes of that name", async () => {
  const types = new TypeTable();
  const dictionary = types.internObject({ members: [], stringIndex: { valueType: types.internNumber(), readonly: false } });
  assert.equal(mayBeClassObject(types, dictionary), true);
  const r = await probes(CLASS + `const view: { bump: () => number } = c;\nview.bump = () => 7;\nconsole.log(c.bump());\n`);
  assert.equal(r.bump, true);
  assert.ok(r.probes.length > 0, r.text);
});

test("a super write defines the name on the receiver (objectSpreadSet, unflagged by t5): its probes stay", async () => {
  const r = await probes(CLASS + `class Patched extends Counter {\n  patch(): number { super.bump = (): number => 3; return this.bump(); }\n}\nconsole.log(new Patched().patch());\n`);
  assert.equal(r.bump, true);
  assert.ok(r.probes.length > 0, r.text);
});

test("Object.assign onto a class object (std copies whatever keys the source has) keeps every probe", async () => {
  const r = await probes(CLASS + `Object.assign(c, (() => ({ n: 3 }))());\nconsole.log(c.n, c.bump());\n`);
  assert.equal(r.bump, true);
  assert.ok(r.probes.length > 0, r.text);
});

const FILL = `class Other { own = 1; }
function fill<T extends object>(o: T, key: string, value: unknown): T { (o as Record<string, unknown>)[key] = value; return o; }
const key = ["bu", "mp"].join("");
`;
/** Whether \`bump\` may be hidden, after \`fill\` has written an unknown key to \`target\`. */
const hides = async (target, before = "") => (await probes(CLASS + FILL + before + `fill(${target}, key, () => 7);\n`)).bump;

test("an unknown key on `new C()` can hide only members of C and its bases", async () => {
  const other = await probes(CLASS + FILL + "fill(new Other(), key, 1);\n");
  assert.ok(Array.isArray(other.program.shadowWrites));
  assert.equal(other.bump, false);
  assert.deepEqual(other.probes, [], other.text);
  assert.equal(await hides("new Counter()"), true);
  assert.equal(await hides("new Later()", "class Later extends Counter { m = 1; }\n"), true);
});

test("where the class of the object is not known exactly, an unknown key can hide every member", async () => {
  const HIDDEN = "class Hidden extends Other { bump(): number { return 1; } }\n";
  // a variable, a class held in a variable, a function that makes the object
  assert.equal(await hides("o", HIDDEN + "const o: Other = new Hidden();\n"), true);
  assert.equal(await hides("new K()", HIDDEN + "const K: typeof Other = Hidden;\n"), true);
  assert.equal(await hides("make()", HIDDEN + "function make(): Other { return new Hidden(); }\n"), true);
  assert.equal(await hides("key ? new Other() : new Hidden()", HIDDEN), true);
  // an object that the callee reads out of the new one
  const inner = await probes(CLASS + FILL + "class Box { held: object = c; }\nfunction inside(b: Box, k: string): void { (b.held as Record<string, unknown>)[k] = () => 7; }\ninside(new Box(), key);\n");
  assert.equal(inner.bump, true);
});

test("a constructor that returns another object, which can be of a derived class", async () => {
  const ODD = "class Odd { m = 5; constructor(other?: Odd) { if (other !== undefined) return other; } }\nclass Hidden extends Odd { bump(): number { return 1; } }\n";
  assert.equal(await hides("new Odd(new Hidden())", ODD), true);
  assert.equal(await hides("new Sub(new Hidden())", ODD + "class Sub extends Odd { s = 3; }\n"), true);
  // a return without a value gives the new object
  assert.equal(await hides("new Even(1)", "class Even { m = 5; constructor(n: number) { if (n > 0) return; this.m = n; } }\n"), false);
});

test("Object.assign of a literal that is written out counts only its keys", async () => {
  const onto = async (target, source) => (await probes(CLASS + `Object.assign(${target}, ${source});\nconsole.log(c.bump());\n`)).bump;
  assert.equal(await onto('new Error("m")', '{ code: "E", status: 4 }'), false);
  assert.equal(await onto("c", "{ n: 3 }"), false);
  assert.equal(await onto('new Error("m")', "{ bump: 1 }"), true);
  assert.equal(await onto('new Error("m")', '{ code: "E" }, { bump: 1 }'), true);
  // the static type does not bound the keys of any other source
  assert.equal(await onto('new Error("m")', "(() => ({ code: 1 }))()"), true);
  assert.equal(await onto('new Error("m")', '{ code: "E" }, (() => ({ status: 1 }))()'), true);
  assert.equal(await onto('new Error("m")', "{ ...{ code: 1 } }"), true);
});

test("a spread copies any key, but into a fresh literal: no probe stays for it", async () => {
  const r = await probes(CLASS + `const copy = { ...{ a: 1, b: 2 } };\nconsole.log(copy.a);\n`);
  assert.equal(r.bump, false);
  assert.deepEqual(r.probes, [], r.text);
});

test("declared class field write does not open shadowWrites for that name", async () => {
  const src = `class Vec2 { constructor(public x: number, public y: number) {} }
export function readX(p: { x: number }): number { return p.x; }
const v = new Vec2(1, 2);
console.log(readX(v));
`;
  const r = await probes(src);
  assert.equal(r.view.mayShadow("x"), false);
  assert.deepEqual(r.probes, [], r.text);
});

test("non-escaping fresh object literal folds shadowRead in hot-dev and when Object.assign opens shadowWrites", async () => {
  const src = `class Holder { constructor(public x: number) {} }
export function localRead(bx: number, by: number): number {
  const b = { x: bx, y: by };
  return b.x + b.y;
}
export function escapedRead(bx: number): number {
  const b = { x: bx };
  Object.assign(b, (() => ({ x: 9 }))());
  return b.x;
}
const h = new Holder(1);
Object.assign(h, (() => ({ x: 2 }))());
console.log(localRead(3, 4), escapedRead(5));
`;
  for (const hotLayout of [false, true]) {
    const r = await probes(src, { hotLayout });
    assert.equal(r.view.mayShadow("x"), true);
    const localMir = r.byFunc.get("demo:main.ts#localRead") ?? "";
    const escapedMir = r.byFunc.get("demo:main.ts#escapedRead") ?? "";
    assert.equal(localMir.includes("__rt_shadow"), false, `hotLayout=${hotLayout}:\n${localMir}`);
    assert.equal(escapedMir.includes("__rt_shadowRead"), true, `hotLayout=${hotLayout}:\n${escapedMir}`);
  }
});

test("release folds probes on locally allocated objects and classes even when Object.assign opens shadowWrites, enabling SROA", async () => {
  const src = `class Vec2 {
  constructor(public x: number, public y: number) {}
  mag2(): number { return this.x * this.x + this.y * this.y; }
}
class PatchedVec2 extends Vec2 {
  patch(): number {
    super.mag2 = (): number => 99;
    return this.mag2();
  }
}
export function dotAndMag(ax: number, ay: number, bx: number, by: number): number {
  const a = new Vec2(ax, ay);
  const b = { x: bx, y: by };
  return a.mag2() + a.x * b.x + a.y * b.y;
}
export function shadowedAfterEscape(x: number, y: number): number {
  const a = new PatchedVec2(x, y);
  return a.patch();
}
const opener = new Vec2(0, 0);
Object.assign(opener, (() => ({ x: 1 }))());
console.log(dotAndMag(1, 2, 3, 4), shadowedAfterEscape(1, 2), opener.x);
`;
  const fast = await releaseMir(src, "#dotAndMag");
  assert.equal(fast.includes("obj.new"), false, fast);
  assert.equal(fast.includes("class.new"), false, fast);
  assert.equal(fast.includes("objectOwnKind"), false, fast);
  assert.equal(fast.includes("__rt_shadow"), false, fast);
  const escaped = await releaseMir(src, "#shadowedAfterEscape");
  assert.equal(escaped.includes("objectOwnKind") || escaped.includes("__rt_shadow"), true, escaped);
});

test("release folds probes on closed shape parameters even when Object.assign opens shadowWrites, keeping open edges dynamic", async () => {
  const pad = "s += p.n;".repeat(32);
  const src = `class Opener { constructor(public n: number) {} }
interface P { n: number; extra?: number; absent?: number }
function read(p: P): number {
  let s = 0;
  ${pad}
  return ("extra" in p ? s : 0) + (p.absent ?? 0);
}
function run(): void {
  const open: P = { n: 1 };
  open.extra = 2;
  console.log(read(open), read({ n: 3, extra: 4 }));
}
const opener = new Opener(0);
Object.assign(opener, (() => ({ n: 1 }))());
run();
`;
  const out = await compileSource(src, { stdClosure: true });
  const view = programViewOf(out.program, out.std.index.lang, out.hirModules, out.std.index.lib);
  assert.equal(view.mayShadow("n"), true);
  const mods = releaseLowering()(view, out.hirModules);
  const main = mods.find((m) => m.mir1.moduleKey === "demo:main.ts");
  assert.ok(main, "missing demo:main.ts");
  const reads = main.instances.filter((i) => (i.shape?.base ?? i.defKey) === "demo:main.ts#read");
  assert.equal(reads.length, 2);
  const closed = reads.find((i) => i.shape !== undefined);
  const shared = reads.find((i) => i.shape === undefined);
  assert.ok(closed && shared);
  const closedText = printFunc(closed.module, closed.func);
  const sharedText = printFunc(shared.module, shared.func);
  assert.equal(closedText.includes("__rt_shadow"), false, closedText);
  assert.equal(closedText.includes("objectOwnKind"), false, closedText);
  assert.equal(closedText.includes("has.table"), false, closedText);
  assert.equal(sharedText.includes("has.table"), true, sharedText);
  assert.equal(sharedText.includes("objectOwnKind") || sharedText.includes("__rt_shadow"), true, sharedText);
});

test("hot-dev keeps probes on non-local parameters even when shadowWrites is empty", async () => {
  const src = `interface P { n: number }
export function readParam(p: P): number { return p.n; }
console.log(readParam({ n: 1 }));
`;
  const cold = await probes(src, { hotLayout: false });
  assert.equal(cold.view.mayShadow("n"), false);
  assert.equal((cold.byFunc.get("demo:main.ts#readParam") ?? "").includes("__rt_shadowRead"), false);
  const hot = await probes(src, { hotLayout: true });
  assert.equal((hot.byFunc.get("demo:main.ts#readParam") ?? "").includes("__rt_shadowRead"), true);
});

test("a by-value capture and its local alias share the fresh literal proof", async () => {
  const r = await probes(CLASS + `
function build(key: string) {
  const dict: Record<string, unknown> = {};
  const write = () => { const alias = dict; alias[key] = 1; dict[key] = 2; };
  write();
  return dict;
}
console.log(build("bump"));`);
  assert.equal(r.bump, false);
});

test("a captured box can acquire a class receiver", async () => {
  const r = await probes(CLASS + `
function build(key: string, other: Record<string, unknown>) {
  let dict: Record<string, unknown> = {};
  const write = () => { dict[key] = 2; };
  dict = other;
  write();
}
build("bump", c as unknown as Record<string, unknown>);`);
  assert.equal(r.bump, true);
});

test("dynamic rest writes only its fresh result, cache-style writes have finite generation keys", async () => {
  const r = await probes(CLASS + `
function sizes(source: Record<string, unknown>, rows: Record<string, Record<string, unknown>>) {
  const { a, ...rest } = source;
  for (const gen of ["cur", "old"] as const) rows["tier"]![gen] = rest;
  return a;
}
console.log(sizes({ a: 1 }, { tier: {} }));`);
  assert.equal(r.bump, false);
});

test("reviving JSON and writing back a private own-key snapshot introduce no shadow name", async () => {
  const r = await probes(CLASS + `
function update(o: Record<string, unknown>) {
  for (const k of Object.keys(o)) o[k] = 1;
}
update(c as unknown as Record<string, unknown>);
console.log(JSON.parse('{"a":1}', (key, value) => value));`);
  assert.equal(r.bump, false);
});

for (const [label, loop] of [
  ["different receiver", "for (const k of Object.keys(other)) o[k] = 1;"],
  ["reassigned receiver", "for (const k of Object.keys(o)) { o = other; o[k] = 1; }"],
  ["changed key", "for (let k of Object.keys(o)) { k = name; o[k] = 1; }"],
  ["aliased snapshot", "const keys = Object.keys(o); keys.push(name); for (const k of keys) o[k] = 1;"],
  ["unchecked index", "const k = Object.keys(o)[42]!; o[k] = 1;"],
]) {
  test(`own-key proof rejects ${label}`, async () => {
    const r = await probes(CLASS + `
function update(o: Record<string, unknown>, other: Record<string, unknown>, name: string) {
  ${loop}
}
const target = c as unknown as Record<string, unknown>;
update(target, target, "bump");`);
    assert.equal(r.bump, true);
  });
}

test("a write preceding parameter reassignment still sees the incoming receiver", async () => {
  const r = await probes(CLASS + `
function write(o: Record<string, unknown>, key: string) {
  o[key] = 1;
  o = {};
}
write(c as unknown as Record<string, unknown>, "bump");`);
  assert.equal(r.bump, true);
});

test("one-shot and watch use the same hot layout but only one-shot can rely on the write set", async () => {
  const out = await compileSource(CLASS, { stdClosure: true });
  const fixed = devEmitContext(out, { hot: true, fixedProgram: true });
  const watch = devEmitContext(out, { hot: true });
  assert.equal(fixed.view.hotLayout, true);
  assert.equal(watch.view.hotLayout, true);
  assert.equal(fixed.view.mayShadow("bump"), false);
  assert.equal(watch.view.mayShadow("bump"), true);
});

test("the native compiler has a finite shadow-write set", async () => {
  const entry = new URL("../../host-native/bin/lith.ts", import.meta.url);
  const llvmRoot = fileURLToPath(new URL("../../llvm", import.meta.url));
  // As the archive of the native compiler declares it (tools/build/checker-archive.mjs)
  const linked = (specifier, ownerPackage, path) => {
    const file = fileURLToPath(new URL(path, import.meta.url));
    return { specifier, ownerPackage, file, hash: createHash("sha256").update(readFileSync(file)).digest("hex") };
  };
  const out = await compileSource(entry, { stdClosure: true, packageOptions: { llvmRoot } }, {}, undefined,
    ["esnext", "lith.web", "lith", "lith.ffi"], [
      linked("lith:native:checker", "@typelith/compiler", "../src/fe/checker/native.gen.d.ts"),
      linked("lith:native:compiler", "@typelith/host-native", "../../host-native/src/native.gen.d.ts"),
    ]);
  assert.ok(Array.isArray(out.program.shadowWrites));
});

test("a folded method guard drops the closure arm and preserves argument evaluation", async () => {
  const source = `
class Acc { take(n: number): number { return n; } }
function arg(): number { console.log("arg"); return 4; }
function apply(a: Acc): number { return a.take(arg()); }
const acc = new Acc();
console.log(apply(acc));`;
  for (const hotLayout of [false, true]) {
    const r = await probes(source, { hotLayout });
    const text = r.byFunc.get("demo:main.ts#apply");
    assert.ok(text);
    assert.equal(text.includes("call.closure"), hotLayout, text);
    assert.equal(text.match(/demo:main\.ts#arg/g)?.length, 1, text);
  }
});

test("a parameter initializer can change the forwarded shadow key", async () => {
  const r = await probes(CLASS + `
    function write(o: object, key: string, _ = (key = "bump")) { Reflect.set(o,key,1); }
    write(c,"other"); write(c,"other","given");
  `);
  assert.equal(r.bump, true);
  assert.ok(r.probes.length > 0, r.text);
});

test("a type-parameter call without arguments is a send again once nothing can shadow the method", async () => {
  const source = (extra) => `interface Hashed { hash(): number }
class Base { hash(): number { return 0; } }
class Key extends Base { n: number; constructor(n: number) { super(); this.n = n; } override hash(): number { return this.n; } mask(): void { ${extra} } }
export function probe<K extends Hashed>(key: K): number { return key.hash(); }
const key = new Key(3);
key.mask();
console.log(probe(key));
`;
  const text = async (extra) => {
    const r = await probes(source(extra));
    return [...r.byFunc].filter(([def]) => def.includes("#probe")).map(([, mir]) => mir).join("\n");
  };
  const open = await text("super.hash = () => 4;");
  assert.match(open, /__rt_shadowed/, open);
  const closed = await text("");
  assert.doesNotMatch(closed, /__rt_shadow|prop\.get|call\.closure/, closed);
});
