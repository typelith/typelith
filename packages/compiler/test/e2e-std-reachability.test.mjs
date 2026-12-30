import { checkoutAbi } from "./support/rt-table.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { compileSource } from "./support/front-end.mjs";

/** The program root is four units (PROG_ROOT_UNITS); aggregate them, never take the last unit. */
async function rootText(units) {
  const { PROG_ROOT_UNITS } = await import('../src/emit/runtime/m5-program-units.ts');
  return units.filter(u => PROG_ROOT_UNITS.includes(u.name)).map(u => u.llText).join("\n");
}

async function modulesOf(name) {
  const src = readFileSync(new URL(`./fixtures/reachability/${name}.ts`, import.meta.url), "utf8");
  const out = await compileSource(src, ({ stdClosure: true }));
  return out.std.modules;
}

it("empty.ts links at most two std modules", async (t) => {
  const modules = await modulesOf("empty");
  t.diagnostic(`empty.ts std modules=${modules.length}: ${modules.join(", ")}`);
  assert.ok(modules.length <= 2, `empty.ts links ${modules.length} std modules: ${modules.join(", ")}`);
});
it("console.log does not link the promises it can print", async () => {
  const modules = async source => (await compileSource(source, { stdClosure: true })).std.modules;
  assert.ok(!(await modules(`console.log("hello");`)).includes("std:src/async/promise.ts"));
  assert.ok((await modules("console.log(Promise.resolve(1));")).includes("std:src/async/promise.ts"));
});
it("fixed tuple destructuring does not link iter.ts", async () => {
  assert.ok(!(await modulesOf("destruct")).includes("std:src/collections/iter.ts"));
});
it("coercion dependencies are real HIR imports", async () => {
  const out = await compileSource('export function number(x: string) { return +x; } export function string(x: unknown) { return `${x}`; }', { stdClosure: true });
  const seg = out.hirModules.get('demo:main.ts');
  const imports = Array.from({ length: seg.importCount }, (_, i) => seg.getImport(i).defKey);
  assert.ok(imports.includes(out.std.index.lang.get('toNumber').def));
  assert.ok(imports.includes(out.std.index.lang.get('toString').def));
});
it("synthetic coroutine functions retain their own numbering references", async () => {
  const { emitDevUnits } = await import('../src/driver/pipeline.ts');
  const { llGlobal, sym } = await import('../src/emit/ir/m5-mangle.ts');
  const out = await compileSource('export async function run() { await Promise.resolve(); return { result: 42 }; } run();', { stdClosure: true });
  const units = emitDevUnits(out, { layoutHash: 0n, layoutSymbol: 'layout_test', abi: checkoutAbi });
  const { lowerProgramDev } = await import('../src/mir/pipeline/dev-pipeline.ts');
  const { devEmitContext } = await import('../src/driver/pipeline.ts');
  const ctx = devEmitContext(out, { layoutHash: 0n, layoutSymbol: 'layout_test' });
  const mir = lowerProgramDev(ctx.view, out.hirModules).find(m => m.mir1.moduleKey === 'demo:main.ts');
  const synthetic = mir.instances.filter(i => i.func.coroStep === true);
  assert.ok(synthetic.length > 0);
  const { referencesOf } = await import('../src/mir/legalization/m4-references.ts');
  for (const i of synthetic) assert.ok(mir.instances.some(caller => referencesOf(ctx.view, caller).defs.has(i.defKey)), i.defKey);
  const main = units.find(u => u.llText.includes('source_filename = "demo:main.ts"'));
  for (const i of synthetic) assert.ok(main.symbols.definedFunctions.includes(sym.fn(i.defKey)), i.defKey);
  const shapes = main.symbols.referencedNumberSymbols.filter(n => n.kind === 'tyid');
  assert.ok(shapes.length > 0);
  const root = await rootText(units);
  for (const n of shapes) assert.ok(root.includes(`${llGlobal(n.symbol)} = hidden global i32`), n.defKey);
  const { releaseLowering } = await import('../src/mir/pipeline/release-pipeline.ts');
  const release = emitDevUnits(out, { layoutHash: 0n, layoutSymbol: 'layout_test', abi: checkoutAbi }, releaseLowering());
  const releaseRoot = await rootText(release);
  const releaseMain = release.find(u => u.llText.includes('source_filename = "demo:main.ts"'));
  const references = releaseMain.symbols.referencedNumberSymbols;
  assert.ok(references.length > 0, "no release numbering references");
  for (const n of references) assert.ok(releaseRoot.includes(`${llGlobal(n.symbol)} = hidden constant i32`), n.defKey);
});

it("relational object coercions register real imports before reachability", async () => {
  const out = await compileSource('export function compare(a: Date, b: Date) { return a < b; }', { stdClosure: true });
  const seg = out.hirModules.get('demo:main.ts');
  const imports = Array.from({ length: seg.importCount }, (_, i) => seg.getImport(i).defKey);
  assert.ok(imports.includes(out.std.index.lang.get('toNumber').def));
});

it("object string concatenation records its conversion before reachability", async () => {
  const out = await compileSource('export function concat(x: { toString(): string }) { return "" + x; }', { stdClosure: true });
  const seg = out.hirModules.get('demo:main.ts');
  const imports = Array.from({ length: seg.importCount }, (_, i) => seg.getImport(i).defKey);
  assert.ok(imports.includes(out.std.index.lang.get('toPrimitiveDefault').def));
});

it("weak finalization keeps the existing job-end checkpoint reachable without async", async () => {
  const out = await compileSource('const registry = new FinalizationRegistry<number>(() => {}); registry.register({}, 1);', { stdClosure: true });
  assert.ok(out.program.reachableDefs.has(out.std.index.lang.get('rustCheckpoint').def));
});

it("dynamic method tables retain Array implementations even for ToPrimitive selector names", async () => {
  const out = await compileSource('export function show(x: { toString(): string }) { return x.toString(); }', { stdClosure: true });
  assert.ok(out.program.reachableDefs.has(out.std.index.lib.get('Array.prototype.toString').def));
});

it("an open dynamic key retains the live classes' accessors and methods, a literal key only its own name", async () => {
  const open = await compileSource('class C { get dormantGetter() { return 17; } dormantMethod() { return 18; } } export function query(k: string) { return Reflect.get<unknown>(new C(), k); }', { stdClosure: true });
  const keep = (out, name) => [...out.program.reachableDefs].some((d) => d.startsWith('demo:main.ts#C.') && d.endsWith(name));
  assert.ok(keep(open, 'dormantGetter') && keep(open, 'dormantMethod'));
  const literal = await compileSource('class C { get dormantGetter() { return 17; } dormantMethod() { return 18; } } export function query() { return Reflect.get<unknown>(new C(), "dormantGetter"); }', { stdClosure: true });
  assert.ok(keep(literal, 'dormantGetter') && !keep(literal, 'dormantMethod'));
});

it("a finite literal key type selects only its names; structural receivers stay open and arrays exclude class getters (REV2-5)", async () => {
  const keep = (out, name) => [...out.program.reachableDefs].some((d) => d.startsWith('demo:main.ts#C.') && d.endsWith(name));
  const cls = 'class C { get alphaGet() { return 1; } get betaGet() { return 2; } get gammaGet() { return 3; } } ';
  const finite = await compileSource(cls + 'export function q(k: "alphaGet" | "betaGet") { return Reflect.get<unknown>(new C(), k); }', { stdClosure: true });
  assert.ok(keep(finite, 'alphaGet') && keep(finite, 'betaGet') && !keep(finite, 'gammaGet'));
  const dict = await compileSource(cls + 'export function q(o: Record<string, unknown>, k: string) { return Reflect.get<unknown>(o, k); } export const c = new C();', { stdClosure: true });
  assert.ok(keep(dict, 'alphaGet') && keep(dict, 'gammaGet'));
  // An index signature constrains the result, not the identity of the receiver (C-06a).
  const numeric = await compileSource(cls + 'export function q(k: string) { const o = new C() as unknown as Record<string, number>; return Reflect.get<unknown>(o, k); }', { stdClosure: true });
  assert.ok(keep(numeric, 'gammaGet'));
  const primitives = await compileSource(cls + 'export function q(o: number[], k: string) { return Reflect.get<unknown>(o, k); } export const c = new C();', { stdClosure: true });
  assert.ok(!keep(primitives, 'gammaGet'));
});

it("a key forwarded from a parameter is bounded at the call site, through std and user wrappers alike (REV2-5)", async () => {
  const keep = (out, name) => [...out.program.reachableDefs].some((d) => d.startsWith('demo:main.ts#C.') && d.endsWith(name));
  const cls = 'class C { get alphaGet() { return 1; } get betaGet() { return 2; } gammaM() { return 3; } } export const c = new C(); ';
  const wrap = 'function g(o: object, k: string): unknown { return Reflect.get<unknown>(o, k); } ';
  const lit = await compileSource(cls + wrap + 'function h(o: object, k: string) { return g(o, k); } export const v = [g(c, "alphaGet"), h(c, "betaGet")];', { stdClosure: true });
  assert.ok(keep(lit, 'alphaGet') && keep(lit, 'betaGet') && !keep(lit, 'gammaM'));
  // Presence checks and own enumeration do not invoke instance prototype members.
  const inOp = await compileSource(cls + 'export function has(o: object, k: string): boolean { return k in o || Object.hasOwn(o, k); }', { stdClosure: true });
  assert.ok(!keep(inOp, 'alphaGet') && !keep(inOp, 'betaGet') && !keep(inOp, 'gammaM'));
  const ownRead = await compileSource(cls + 'export function q(d: Record<string, unknown>) { return Object.values(d); }', { stdClosure: true });
  assert.ok(!keep(ownRead, 'alphaGet') && !keep(ownRead, 'gammaM'));
  // A computed string read uses the same open-key summary as Reflect.get, including instance members.
  const keyed = await compileSource(cls + 'export function q(d: Record<string, unknown>, k: string) { return d[k]; }', { stdClosure: true });
  assert.ok(keep(keyed, 'alphaGet') && keep(keyed, 'gammaM'));
  const bounded = await compileSource(cls + 'function q(d: Record<string, unknown>, k: string) { return d[k]; } export const v = q(c as unknown as Record<string, unknown>, "alphaGet");', { stdClosure: true });
  assert.ok(keep(bounded, 'alphaGet') && !keep(bounded, 'betaGet') && !keep(bounded, 'gammaM'));
  const statics = await compileSource('class S { static get sg() { return 1; } static sm() { return 2; } get ig() { return 3; } } export const s = [S, new S()]; export function q(d: Record<string, unknown>, k: string) { return d[k]; }', { stdClosure: true });
  const keepS = (name) => [...statics.program.reachableDefs].some((d) => d.startsWith('demo:main.ts#S.') && d.endsWith(name));
  assert.ok(keepS('sg') && keepS('sm') && keepS('ig'));
  // the bound is decided at the call: a computed argument opens, and so does an exported wrapper (its callers are not in the program)
  const open = await compileSource(cls + wrap + 'export const v = g(c, ["beta", "Get"].join(""));', { stdClosure: true });
  assert.ok(keep(open, 'alphaGet') && keep(open, 'gammaM'));
  const exported = await compileSource(cls + 'export function g(o: object, k: string): unknown { return Reflect.get<unknown>(o, k); }', { stdClosure: true });
  assert.ok(keep(exported, 'alphaGet') && keep(exported, 'gammaM'));
  const value = await compileSource(cls + wrap + 'export const f: (o: object, k: string) => unknown = g;', { stdClosure: true });
  assert.ok(keep(value, 'alphaGet') && keep(value, 'gammaM'));
});

it("a number key selects only canonical numeric names; std element reads open nothing else", async () => {
  // no console output: its formatting reads own properties by open keys
  const out = await compileSource([
    'class Row { get 0() { return "zero"; } get 1() { return "one"; } get 2() { return "two"; } get "01"() { return "x"; } get other() { return "o"; } }',
    'class Statics { static get 3() { return 3; } static get three() { return 33; } }',
    'class Bytes { length = 2; get 0() { return 7; } get 1() { return 300; } }',
    'const row = new Row();',
    'function at(i: number): unknown { return Reflect.get<unknown>(row, i); }',
    'const picks = [2, 0];',
    'const n: number = picks.length + 1;',
    'export const out = [at(0), at(1), picks.map((i) => Reflect.get<unknown>(row, i)), Reflect.get<unknown>(Statics, n),',
    '  new Map([row as unknown as [string, string]]).get("zero"), new Uint8Array(new Bytes() as unknown as ArrayLike<number>)[0]];',
  ].join('\n'), { stdClosure: true });
  const decls = Array.from({ length: out.program.decls.size }, (_, i) => out.program.decls.getDecl(i + 1)).filter(d => d.moduleKey === 'demo:main.ts');
  // the members so named, in every class
  const kept = (name) => {
    const named = decls.filter(x => x.name === name);
    assert.ok(named.length > 0, name);
    return named.map(d => out.program.reachableDefs.has(d.defKey));
  };
  for (const name of ['0', '1', '2', '3']) assert.ok(kept(name).every(Boolean), name);
  for (const name of ['01', 'other', 'three']) assert.ok(!kept(name).some(Boolean), name);
});

it("dead methods retain observable descriptors without retaining their code", async () => {
  // the literal key reaches std's Reflect$get as an argument: its parameter summary selects only "field" (no std exemption)
  const { emitDevUnits } = await import('../src/driver/pipeline.ts');
  const { sym } = await import('../src/emit/ir/m5-mangle.ts');
  const out = await compileSource('class C { get dormantGetter() { return 17; } static dormantMethod() { return 18; } static field = 23; } export function query() { return Reflect.get<unknown>(new C(), "field"); } export const cls = C;', { stdClosure: true });
  const defs = Array.from({ length: out.program.decls.size }, (_, i) => out.program.decls.getDecl(i + 1)).filter(d => d.moduleKey === 'demo:main.ts');
  const getter = defs.find(d => d.name === 'dormantGetter');
  const method = defs.find(d => d.name === 'dormantMethod');
  assert.ok(getter && method);
  assert.ok(!out.program.reachableDefs.has(getter.defKey));
  assert.ok(!out.program.reachableDefs.has(method.defKey));
  const units = emitDevUnits(out, { layoutHash: 0n, layoutSymbol: 'layout_test', abi: checkoutAbi });
  const root = await rootText(units);
  for (const name of ['dormantGetter', 'dormantMethod']) assert.ok(root.includes(`c"${name}"`), name);
  assert.ok(!root.includes(sym.mthunk(getter.defKey)));
  assert.ok(!root.includes(sym.cthunk(method.defKey, 'default')));
});

it("reading join through an interface retains the array method value and its closure", async () => {
  const out = await compileSource('type J = { join(): string }; export function read(x: J): (this: J) => string { return x.join; }', { stdClosure: true });
  assert.ok(out.program.reachableDefs.has(out.std.index.methodValueLang.get('Array.prototype.join').def));
  assert.ok(out.program.reachableDefs.has('std:src/collections/array.ts#join'));
});

for (const name of ["reachable-this-class", "reachable-tuple-class"]) {
  it(`${name} retains C in the reachable declarations`, async () => {
    const src = readFileSync(new URL(`../../../tests/trace/own/${name}.ts`, import.meta.url), "utf8");
    const out = await compileSource(src, { stdClosure: true });
    assert.ok(out.program.reachableDefs.has("demo:main.ts#C"));
  });
}

it("key summaries skip the receiver a direct call of a private / #private member passes first (REV3-1)", async () => {
  const keep = (out, name) => [...out.program.reachableDefs].some((d) => d.startsWith('demo:main.ts#C.') && d.endsWith(name));
  const cls = 'class C { get alphaGet() { return 1; } get betaGet() { return 2; } gammaM() { return 3; } } export const c = new C(); ';
  const reader = (call) => 'class R { #g(k: string, o: object): unknown { return Reflect.get<unknown>(o, k); } '
    + 'private p(note: string, o: object, k: string): unknown { return Reflect.get<unknown>(o, k); } '
    + `run(): unknown[] { return [${call}]; } } export const v = new R().run(); `;
  // the literal keys select exactly their members (a receiver read one slot to the right is a string and prunes both)
  const lit = await compileSource(cls + reader('this.#g("alphaGet", c), this.p("note", c, "betaGet")'), { stdClosure: true });
  assert.ok(keep(lit, 'alphaGet') && keep(lit, 'betaGet') && !keep(lit, 'gammaM'));
  // a computed key opens every member
  const open = await compileSource(cls + reader('this.#g(["beta", "Get"].join(""), c), this.p("note", c, "betaGet")'), { stdClosure: true });
  assert.ok(keep(open, 'alphaGet') && keep(open, 'gammaM'));
  // a private setter's value is its first declared parameter
  const setter = await compileSource(cls + 'class S { private set key(k: string) { Reflect.get<unknown>(c, k); } go() { this.key = "alphaGet"; } } export const s = new S(); s.go();', { stdClosure: true });
  assert.ok(keep(setter, 'alphaGet') && !keep(setter, 'betaGet') && !keep(setter, 'gammaM'));
});

it("stringify selects toJSON without retaining unrelated static members", async () => {
  const out = await compileSource([
    'class C { static get dormant() { return 1; } static unused() { return 2; } static toJSON() { return 3; } get listed() { return 4; } }',
    'export const text = JSON.stringify([C, new C()]);',
  ].join('\n'), { stdClosure: true });
  const { decls, reachableDefs } = out.program;
  const members = Array.from({ length: decls.size }, (_, i) => decls.getDecl(i + 1)).filter(d => d.moduleKey === "demo:main.ts");
  for (const name of ["toJSON", "listed", "dormant", "unused"]) {
    const member = members.find(d => d.name === name);
    assert.ok(member, name);
    assert.equal(reachableDefs.has(member.defKey), name === "toJSON" || name === "listed", name);
  }
});
