// The acceptance log counts executions of the public CLI. Keep this independent
// of the corpus allowlist, so a new regression cannot disappear before enrollment.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { buildProgram, runProgram } from "./support/build-program.mjs";
import { caseModules } from "./support/case-binary.mjs";

const root = resolve(import.meta.dirname, "../../..");
const modes = ["--dev", "--release"];
/** One program per mode; `programs[mode].output(name)`. */
const buildModes = (cases) => Object.fromEntries(modes.map((mode) => [mode, caseModules(cases, { args: [mode, "--jobs", "4"] })]));

const dispatch = ["builtin", "unrelated", "binding", "writes", "brand", "head", "type-param"];
const stem = (name) => join(root, "tests/trace/own/dispatch", name);
const inheritedThis = `
  let effects = 0;
  function arg() { effects++; return 1; }
  class A {
    get lie(): this { effects++; return new A() as this; }
    bad(x: number): this { effects += x; return new A() as this; }
  }
  class B extends A { y = 1; }
  function read(b: B | undefined) {
    try { console.log(b?.["lie"].y); } catch (e) { console.log(e instanceof TypeError); }
    try { console.log(b?.bad?.(arg()).y); } catch (e) { console.log(e instanceof TypeError); }
    console.log(effects);
  }
  read(undefined);
  read(new B());
`;
const dispatchPrograms = buildModes({ ...Object.fromEntries(dispatch.map((name) => [name, readFileSync(stem(name) + ".ts", "utf8")])), inheritedThis });
for (const name of dispatch) for (const mode of modes) test(name + " " + mode, () => {
  const reference = execFileSync(process.execPath, [stem(name) + ".ts"], { encoding: "utf8" });
  assert.equal(reference, readFileSync(stem(name) + ".expected", "utf8"));
  assert.equal(dispatchPrograms[mode].output(name), reference);
});
for (const mode of modes) test("inherited this guards " + mode, () => {
  assert.equal(dispatchPrograms[mode].output("inheritedThis"), "undefined\nundefined\n0\ntrue\ntrue\n3\n");
});

for (const mode of ["--dev", "--release"]) test("executed sideEffects:false dependency " + mode, t => {
  const dir = mkdtempSync(join(tmpdir(), "init-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, "main.ts"), exe = join(dir, "app");
  mkdirSync(join(dir, "lib"));
  writeFileSync(join(dir, "lib/package.json"), JSON.stringify({ name: "lib", type: "module", sideEffects: false }));
  writeFileSync(input, 'import {read} from "./lib/a.js"; console.log(read());');
  writeFileSync(join(dir, "lib/a.ts"), `
    let n = 0;
    function bump() { return ++n; }
    class Obj { y=0; get x() { console.log("get"); return bump(); } }
    const o = new Obj();
    const call = bump(), get = o.x, write = (o.y = 3);
    export function read() { return n + o.y; }
    console.log(read());
    class Throws { constructor() { throw new Error("init boom"); } }
    const unused = new Throws();
  `);
  buildProgram([mode, "--jobs", "4", input, "-o", exe]);
  const run = spawnSync(exe, [], { encoding: "utf8", timeout: 30000 });
  assert.equal(run.stdout, "get\n5\n");
  assert.notEqual(run.status, null, run.signal);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /init boom/);
});

const evaluationCases = {
  "function types that return themselves": `
    type F = () => F;
    type G = (x: number) => { next: G; seen: number };
    let n = 0;
    const f: F = () => { n++; return f; };
    f()()();
    const g: G = (x) => ({ next: g, seen: x });
    console.log(n, g(1).next(2).seen);
  `,
  "for-of heads that assign": `
    let a: number | undefined, b: number | undefined, c = 0, s: string | undefined, rest: number[] = [];
    const o: { p: number | string | undefined; q: number[] } = { p: "", q: [0] };
    for ([a] of new Set([new Set([1]), new Set<number>()])) console.log(a);
    for ([a, ...rest] of new Map([[1, 2]])) console.log(a, rest.length);
    for ([b = 9] of new Set<number[]>([[3], []])) console.log(b);
    for ({ c } of new Set([{ c: 5 }])) console.log(c);
    for ({ c = 8 } of [{ c: 5 }, {}] as Iterable<{ c?: number }>) console.log(c);
    for ([s] of "xy") console.log(s);
    for ([[a] = new Set<number>()] of new Set([[new Set([6])]])) console.log(a);
    for ([o.p, o.q[0]] of new Map([["k", 7]])) console.log(o.p, o.q[0]);
    function* pairs() { yield new Set([1, 2]); yield new Set([3]); }
    for ([a, b] of pairs()) console.log(a, b);
    // a plain target already narrowed to something narrower than the items
    a = undefined; for (a of new Set([1, undefined])) console.log(a);
    o.p = "x"; for (o.p of new Set([1, undefined, "z"])) console.log(o.p);
    o.q = [0]; for (o.q[0] of new Set([4])) console.log(o.q[0]);
    for (const [x] of new Set([new Set([1])])) console.log(x);
    for (const { x } of new Set([{ x: 2 }])) console.log(x);
    (async () => {
      async function* later() { yield new Set([1]); yield new Set([2]); }
      for await ([a] of later()) console.log(a);
      for await (a of new Set([Promise.resolve(3), undefined])) console.log(a);
      for await ({ c } of [Promise.resolve({ c: 4 })]) console.log(c);
      for await (const { d } of [Promise.resolve({ d: 5 })]) console.log(d);
      class Res { n = 6; async [Symbol.asyncDispose]() { console.log("disposed", this.n); } }
      for await (await using r of [Promise.resolve(new Res())]) console.log(r.n);
    })();
  `,
  "parameter environment": `
    function late(a=()=>b,b=1){return a()}
    function call(f:()=>number){return f()}
    function early(a=call(()=>b),b=1){return a}
    console.log(late(),late(undefined,7));
    try { console.log(early(undefined,9)); } catch(e){ console.log(e instanceof ReferenceError); }
    function boom():number { throw new Error("boom"); }
    function* gen(x=boom()){yield x}
    try { gen(); } catch { console.log("at call"); }
  `,
  "derived exits": `
    class B {}
    class D extends B { constructor(ok:boolean){ const inner = () => { return; }; inner(); if(ok) super(); } }
    class E extends B { constructor(){ if(false) super(); return; } }
    try { new D(false); } catch(e){ console.log(e instanceof ReferenceError); }
    try { new E(); } catch(e){ console.log(e instanceof ReferenceError); }
    console.log(new D(true) instanceof D);
  `,
  "default keys": `
    import { reflect } from "lith:reflect";
    class O { @reflect a(){return 1} @reflect b(){return 2} }
    function pick(o:object,k:string,_=(k="b")){ return Reflect.get(o,k) as unknown }
    const o=new O();
    console.log(pick(o,"a")===o.b,pick(o,"a","given")===o.a);
    class Data { a=1; b=2; }
    const data = new Data();
    console.log(pick(data,"a"), pick(data,"a",undefined), pick(data,"a","given"));
  `,
  "forward pattern TDZ": `
    function forward(): void {
      function read(): number { return later; }
      const [early = read(), later = 1] = [undefined, undefined] as Iterable<number | undefined>;
      console.log(early, later);
    }
    try { forward(); } catch (e) { console.log(e instanceof ReferenceError); }
  `,
  "evaluation points": `
    function* pair(): Generator<number | undefined> { yield 7; yield undefined; }
    function check(): void {
      const [a, b = a, read = () => a] = pair();
      console.log(a, b, typeof read === "function" ? read() : -1);
      function* rows(): Generator<Iterable<number | undefined>> { yield pair(); }
      const [[c, d = c] = [], e = d] = rows();
      console.log(c, d, e);
    }
    try { check(); } catch (e) { console.log(String(e)); }
    let i = 0;
    const original = [0, 0];
    let dest = original;
    class Source { get x(): number | undefined { console.log("get"); i = 1; dest = [2, 2]; return undefined; } }
    ({ x: dest[i] = 9 } = new Source());
    console.log(original.join(), dest.join());
    function* move(): Generator<number | undefined> { i = 1; yield undefined; }
    i = 0;
    [dest[i] = 8] = move();
    console.log(dest.join());
    i = 0;
    [dest[i] = (i = 1, 4)] = [undefined];
    console.log(dest.join());
    const xs = [1];
    console.log([...xs, xs.push(2)].join(), xs.join());
    const tuple: [number, number] = [1, 2];
    function mutate(): [number, number] { tuple[0] = 9; return tuple; }
    console.log([...tuple, ...mutate()].join());
    function f() { console.log("called"); return 1; }
    function run() { return f.call(void x); }
    try { run(); } catch (e) { console.log(e instanceof ReferenceError); }
    const x = 1;
    function* bad(): Generator<number> { throw new Error("stop"); }
    try { console.log([...xs, ...bad(), f()]); } catch { console.log("stopped"); }
  `,
};

// "for-of heads that assign" is the one that prints asynchronously: it goes last.
const { "for-of heads that assign": asynchronous, ...synchronous } = evaluationCases;
const evaluationPrograms = buildModes({ ...synchronous, "for-of heads that assign": asynchronous });
for (const [name, source] of Object.entries(evaluationCases)) {
  for (const mode of modes) test("" + name + " " + mode, t => {
    const dir = mkdtempSync(join(tmpdir(), "evaluation-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    // The runtime requires reflection metadata on methods. Node runs the same
    // program without the compiler-only decorator.
    const input = join(dir, "main.ts");
    writeFileSync(input, source.replace('import { reflect } from "lith:reflect";', "").replaceAll("@reflect ", ""));
    const reference = execFileSync(process.execPath, [input], { encoding: "utf8" });
    assert.equal(evaluationPrograms[mode].output(name), reference);
  });
}

// Every initializer below is unused. Node defines which evaluations a
// sideEffects:false dependency that does run must still perform, and in what order.
const unusedInitializers = {
  effects: `
    const log: string[] = [];
    function hit(name: string): number { log.push(name); return 1; }
    class Empty {}
    class Hidden { #x = hit("private field"); get x(): number { return this.#x; } }
    class Block { static { hit("static block"); } }
    class Base { constructor() { hit("base constructor"); } }
    class Derived extends Base {}
    class Source { get a(): number { return hit("getter"); } }
    class Pattern { constructor({ a }: { readonly a: number }) {} }
    class Extra { constructor(_x: Empty, _y: number) {} }
    const source = new Source();
    function constant(_x: number): number { return 1; }
    function defaulted(_x: number = hit("call default")): number { return 1; }
    function pattern({ a }: { readonly a: number }): number { return 1; }
    export const empty = new Empty();
    export const hidden = new Hidden();
    export const block = new Block();
    export const based = new Base();
    export const nested = [new Empty(), new Derived()];
    export const chosen = hit("condition") > 0 ? new Empty() : new Derived();
    export const keyed = { [String(hit("computed key"))]: new Empty() };
    export const extra = new Extra(new Empty(), hit("constructor argument"));
    export const destructured = new Pattern(source);
    export const called = constant(hit("call argument"));
    export const omitted = defaulted();
    export const matched = pattern(source);
    const local = [new Empty(), constant(hit("local"))];
    export function read(): string { return log.join("|"); }
  `,
  throws: `
    class Throws { constructor() { throw new Error("boom"); } }
    export const unused = [new Throws()];
    export function read(): string { return "unreachable"; }
  `,
};
for (const [name, source] of Object.entries(unusedInitializers)) for (const mode of ["--dev", "--release"]) {
  test("unused initializer " + name + " " + mode, t => {
    const dir = mkdtempSync(join(tmpdir(), "initializer-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "lib/package.json"), '{"name":"lib","type":"module","sideEffects":false}');
    writeFileSync(join(dir, "lib/a.ts"), source);
    const input = join(dir, "main.ts"), exe = join(dir, "app");
    // Node resolves the source file itself, the compiler its .js specifier.
    const main = (ext) => writeFileSync(input, `import { read } from "./lib/a.${ext}";\nconsole.log(read());\n`);
    main("ts");
    const reference = spawnSync(process.execPath, [input], { encoding: "utf8" });
    assert.equal(reference.status, name === "throws" ? 1 : 0, reference.stderr);
    main("js");
    buildProgram([mode, "--jobs", "4", input, "-o", exe]);
    const actual = spawnSync(exe, [], { encoding: "utf8", timeout: 30000 });
    assert.equal(actual.stdout, reference.stdout);
    assert.equal(actual.status, reference.status, actual.stderr);
    if (name === "throws") assert.match(actual.stderr, /boom/);
  });
}

// A generator ended at a yield inside a pattern leaves it neither by a throw nor by completing: every open iterator closes once,
// the inner one first, and an error of return() counts then, not after a throw.
const endedInPattern = `
  const log: string[] = [];
  class Source implements Iterable<number | undefined> {
    constructor(private name: string, private bad: boolean, private left: number = 9) {}
    [Symbol.iterator](): Iterator<number | undefined> {
      const { name, bad } = this;
      let left = this.left;
      return {
        next(): IteratorResult<number | undefined> { return left-- > 0 ? { done: false, value: undefined } : { done: true, value: undefined }; },
        return(): IteratorResult<number | undefined> { log.push("close " + name); if (bad) throw new Error("bad " + name); return { done: true, value: undefined }; },
      };
    }
  }
  class Outer implements Iterable<Source> {
    constructor(private inner: Source, private bad: boolean) {}
    [Symbol.iterator](): Iterator<Source> {
      const { inner, bad } = this;
      return {
        next(): IteratorResult<Source> { return { done: false, value: inner }; },
        return(): IteratorResult<Source> { log.push("close outer"); if (bad) throw new Error("bad outer"); return { done: true, value: undefined }; },
      };
    }
  }
  let x: number | undefined;
  const sink: (number | undefined)[][] = [[]];
  type Gen = Generator<number, void, number>;
  const forms: [string, (bad: boolean) => Gen][] = [
    ["declare", function* (bad): Gen { const [a = yield 1, b] = new Source("s", bad); log.push("body " + a + b); }],
    ["declare second", function* (bad): Gen { const [a, b = yield 1] = new Source("s", bad); log.push("body " + a + b); }],
    ["exhausted", function* (bad): Gen { const [a = yield 1] = new Source("s", bad, 0); log.push("body " + a); }],
    ["assign", function* (bad): Gen { [x = yield 1] = new Source("s", bad); log.push("body " + x); }],
    ["assign nested", function* (bad): Gen { [[x = yield 1] = []] = new Outer(new Source("s", bad), bad); log.push("body " + x); }],
    ["declare nested", function* (bad): Gen { const [[a = yield 1] = []] = new Outer(new Source("s", bad), bad); log.push("body " + a); }],
    ["declare object", function* (bad): Gen { const [{ absent: a = yield 1 } = {}] = new Outer(new Source("s", bad), bad) as unknown as Iterable<{ absent?: number }>; log.push("body " + a); }],
    ["rest target", function* (bad): Gen { [x, ...sink[yield 1]!] = new Source("s", bad, 3); log.push("body " + sink[0]!.length); }],
    ["for-of assign", function* (bad): Gen { for ([x = yield 1] of [new Source("s", bad)]) { log.push("body " + x); break; } }],
    ["for-of declare", function* (bad): Gen { for (const [a = yield 1] of new Outer(new Source("s", bad), bad)) { log.push("body " + a); break; } }],
    ["finally", function* (bad): Gen { try { const [a = yield 1] = new Source("s", bad); log.push("body " + a); } finally { log.push("finally"); } }],
  ];
  function show(label: string, run: () => unknown): void {
    try { log.push(JSON.stringify(run())); } catch (e) { log.push("threw " + (e as Error).message); }
    console.log(label + ": " + log.join(", "));
    log.length = 0;
  }
  for (const [name, make] of forms) for (const bad of [false, true]) {
    const at = (): Gen => { const g = make(bad); if (g.next().done === true) log.push("no yield"); return g; };
    show(name + bad + " next", () => at().next(0));
    show(name + bad + " return", () => at().return());
    show(name + bad + " throw", () => at().throw(new Error("mine")));
  }
  async function* later(bad: boolean): AsyncGenerator<number, void, number> { const [a = await Promise.resolve(5), b = yield 1] = new Source("s", bad); log.push("body " + a + b); }
  async function* laterAssign(bad: boolean): AsyncGenerator<number, void, number> { [[x = yield 1] = []] = new Outer(new Source("s", bad), bad); log.push("body " + x); }
  async function main(): Promise<void> {
    for (const make of [later, laterAssign]) for (const bad of [false, true]) for (const end of ["next", "return", "throw"]) {
      const g = make(bad);
      await g.next();
      try { log.push(JSON.stringify(end === "next" ? await g.next(0) : end === "return" ? await g.return() : await g.throw(new Error("mine")))); }
      catch (e) { log.push("threw " + (e as Error).message); }
      console.log("async " + bad + " " + end + ": " + log.join(", "));
      log.length = 0;
    }
  }
  main();
`;
for (const mode of ["--dev", "--release"]) test("a generator ended inside a pattern closes its iterators " + mode, t => {
  const dir = mkdtempSync(join(tmpdir(), "ended-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, "main.ts"), exe = join(dir, "app");
  // Node strips types but has no parameter properties.
  const plain = endedInPattern.replace("constructor(private name: string, private bad: boolean, private left: number = 9) {}",
    "name; bad; left; constructor(name, bad, left = 9) { this.name = name; this.bad = bad; this.left = left; }")
    .replace("constructor(private inner: Source, private bad: boolean) {}", "inner; bad; constructor(inner, bad) { this.inner = inner; this.bad = bad; }");
  writeFileSync(input, plain);
  const reference = execFileSync(process.execPath, [input], { encoding: "utf8" });
  assert.match(reference, /^declarefalse return: close s, /m);
  writeFileSync(input, endedInPattern);
  buildProgram([mode, "--jobs", "4", input, "-o", exe]);
  assert.equal(runProgram(exe, [], { timeout: 30000 }), reference);
});
