// Differential test of the incremental front end: after each edit of a program the open session (`lith dev`), a new session over the
// cache all earlier rounds wrote, and a build that has compiled nothing of the program must give the same diagnostics, TIR and HIR,
// byte for byte. An importer reads much more of a declaration than its type, so each feature below is one fact another file (or
// another definition of the file) reads, in several forms; every form of every feature is visited, in a random order, on top of
// the edits made before. LITH_DIFF_SEED replays an order; the failure message prints the seed. The usual run makes two edits at a
// time; LITH_DIFF_ORDERS=<n> (the daily gate) makes them one at a time, in n orders.
// Without the binary: NOT RUN.

import { it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { InMemoryFrontendCacheStore, InlineSerialWorkerPool, NoopMacroRunner, createFrontendSession } from "../src/fe/index.ts";
import { viewUint8 } from "../src/hir/ids.ts";
import { DriverFrontendPool } from "../src/driver/workers/fe-pool.ts";
import { prepareMacros } from "../src/driver/frontend.ts";
import { ProjectMacros } from "../src/driver/project-macros.ts";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";
import { openChecker } from "../../../tools/lib/checker.mjs";
import { LITH_TSCONFIG } from "./support/front-end.mjs";

const STD_ROOT = new URL("../../std", import.meta.url).pathname;

/** `lib`: the forms of the edited file, `use`: the file that reads it, `mid`: a file between the two, `dts`: lib is a .d.ts. */
const FEATURES = {
  // facts of definitions that are not exported: the index holds declaration numbers and names
  order: {
    lib: [["a", "b"], ["b", "a"], ["c", "b", "a"]].map((names) => `class S {\n${names.map((n) => `  static ${n}() { return "${n}"; }\n`).join("")}}\n` +
      'export function get(): string { return S.a() + S.b(); }\n'),
    use: 'import { get } from "./LIB.js";\nexport const run = (): string => get();\n',
  },
  hidden: {
    lib: ["#x", "#y", "#z"].map((n) => `class P {\n  ${n} = 1;\n  read() { return this.${n}; }\n}\nexport function get(): number { return new P().read(); }\n`),
    use: 'import { get } from "./LIB.js";\nexport const run = (): number => get();\n',
  },
  // facts of a method beyond its type
  length: {
    lib: ["x?: number", "x: number | undefined = 1", "...x: (number | undefined)[]"].map((p) => `export class C { m(${p}): void {} }\n`),
    use: 'import { C } from "./LIB.js";\nexport const run = (): number => new C().m.length;\n',
  },
  receiver: {
    lib: ["1", "this.n", "[1].map(() => this.n)[0]!"].map((e) => `export class C { n = 1; m(): number { return ${e}; } }\n`),
    use: 'import { C } from "./LIB.js";\nconst f = new C().m;\nexport const run = (): number => f();\n',
  },
  literalReceiver: {
    lib: ["1", "this.n"].map((e) => `export const o = { n: 1, m(): number { return ${e}; } };\n`),
    use: 'import { o } from "./LIB.js";\nexport const run = (): number => { const f = o.m; return f(); };\n',
  },
  destructuredReceiver: {
    lib: ["1", "this.n"].map((e) => `export class C { n = 1; m(): number { return ${e}; } }\nexport const { m } = new C();\n`),
    use: 'import { m } from "./LIB.js";\nexport const run = (): number => m();\n',
  },
  accessor: {
    lib: ["n = 1;", "get n(): number { return 1; }", "readonly n: number = 1;", "accessor n = 1;"].map((m) => `export class C { ${m} }\n`),
    use: 'import { C } from "./LIB.js";\nexport const run = (): number => { const c = new C(); return c.n + Object.keys(c).length; };\n',
  },
  fluent: {
    lib: ["this", "B"].map((t) => `export class B { step(): ${t} { return this; } }\n`),
    use: 'import { B } from "./LIB.js";\nclass D extends B { own = 2; }\nexport const run = (): number => { const d: B = new D().step(); return d instanceof D ? d.own : 0; };\n',
  },
  // checker facts that no runtime type holds
  readonlyIndex: {
    dts: true,
    lib: ["", "readonly "].map((r) => `export interface Bag { ${r}[k: string]: number }\n`),
    use: 'import type { Bag } from "./LIB.js";\nexport const run = (): number => { const b: Bag = {}; b["x"] = 1; return b["x"]!; };\n',
  },
  mappedReadonly: {
    lib: ["{ x: number }", "Readonly<{ x: number }>", "{ [K in \"x\"]: number }"].map((t) => `export type Row = ${t};\n`),
    mid: 'import type { Row } from "./LIB.js";\nexport interface Held { r: Row }\n',
    use: 'import type { Held } from "./MID.js";\nexport const run = (): number => { const h: Held = { r: { x: 0 } }; h.r.x = 1; return h.r.x; };\n',
  },
  predicate: {
    lib: ['typeof x === "string"', 'typeof x === "string" && x !== ""'].map((e) => `export function isStr(x: string | number) { return ${e}; }\n`),
    use: 'import { isStr } from "./LIB.js";\nexport const run = (v: string | number = 1): number => isStr(v) ? 0 : v + 1;\n',
  },
  // facts of an initializer
  // whether what was written to the variable it comes from is out of date
  staleSource: {
    lib: ["b.on", "false"].map((e) => "class B { on = false; load(): void { this.on = true; } }\nconst b = new B();\nb.on = false;\nb.load();\n" +
      `let seen = false;\nseen = ${e};\nexport const flag = seen;\n`),
    use: 'import { flag } from "./LIB.js";\nexport const run = (): string => flag ? "yes" : "no";\n',
  },
  constants: {
    lib: ["{ a: 1, b: \"s\" }", "{ b: \"s\", a: 1 }", "{ a: 2, b: \"s\" }", "{ get a() { return 1; }, b: \"s\" }"].map((e) => `export const o = ${e};\n`),
    use: 'import { o } from "./LIB.js";\nexport const run = (): string => { const { a, ...rest } = o; return a + rest.b + Object.keys(o).join(); };\n',
  },
  classAlias: {
    lib: ["export const K = A;", "export const K = [A][0]!;", "export let K = A;"].map((s) => `export class A { v = 1; }\n${s}\n`),
    use: 'import { K } from "./LIB.js";\nexport const run = (): number => new K().v;\n',
  },
  factory: {
    lib: ["return new Box();", "const b = new Box(); return b;"].map((s) => `export class Box { items: string[] = []; }\nexport function make(): Box { ${s} }\n`),
    use: 'import { make } from "./LIB.js";\nexport const run = (): number => { const b: { items: (string | number)[] } = make(); return b.items.length; };\n',
  },
  enums: {
    lib: ["A, B", "B, A", "A = 4, B", 'A = "a", B = "b"'].map((m) => `export enum E { ${m} }\n`),
    use: 'import { E } from "./LIB.js";\nexport const run = (): string => String(E.B);\n',
  },
  constEnum: {
    lib: ["1", "2"].map((n) => `const base = ${n};\nexport const enum E { A = base }\n`),
    use: 'import { E } from "./LIB.js";\nexport const run = (): number => E.A;\n',
  },
  pure: {
    lib: ["", "/*#__NO_SIDE_EFFECTS__*/ "].map((c) => `let n = 0;\n${c}export function f(): number { return n++; }\n`),
    use: 'import { f } from "./LIB.js";\nexport const run = (): number => { f(); return 1; };\n',
  },
  // a local name now means another declaration
  rebound: {
    lib: ["number", "string"].map((t) => `type Local = ${t};\nexport interface Has { v: Local }\nexport const has = {} as Has;\n`),
    mid: 'import { has } from "./LIB.js";\nexport const again = has;\n',
    use: 'import { again } from "./MID.js";\nexport const run = () => again.v;\n',
  },
  inferred: {
    lib: ["x", "[x]", "{ x }"].map((e) => `export function f(x: number) { return ${e}; }\n`),
    mid: 'import { f } from "./LIB.js";\nexport const g = () => f(1);\n',
    use: 'import { g } from "./MID.js";\nexport const run = () => g();\n',
  },
  // the same text, another declaration
  reexport: {
    lib: ['export { v } from "./one.js";', 'export { v } from "./two.js";', 'export * from "./two.js";', 'export { w as v } from "./one.js";'].map((s) => s + "\n"),
    use: 'import { v } from "./LIB.js";\nexport const run = () => v;\n',
  },
  source: {
    lib: ["./one.js", "./two.js"].map((m) => `import type { Shape } from "${m}";\nexport interface Has { s: Shape }\n`),
    mid: 'import type { Has } from "./LIB.js";\nexport const has: Has = { s: {} };\n',
    use: 'import { has } from "./MID.js";\nexport const run = () => has.s.v;\n',
  },
  typeOnly: {
    lib: ["import { Box }", "import type { Box }", "import { type Box }"].map((s) => `${s} from "./one.js";\nexport function size(b: Box): number { return b.n; }\n`),
    use: 'import { size } from "./LIB.js";\nimport { Box } from "./one.js";\nexport const run = () => size(new Box());\n',
  },
  global: {
    dts: true,
    lib: ["v: number", "v?: number", "readonly v: number", "v: string"].map((m) => `interface DiffGlobal { ${m} }\n`),
    use: 'const g = { v: 1 } as DiffGlobal;\nexport const run = () => { g.v = 2; return g.v; };\n',
  },
  augmented: {
    dts: true,
    lib: ["extra?: number", "readonly extra?: number", "extra?: string"].map((m) => `export {};\ndeclare global { interface DiffOuter { ${m} } }\n`),
    use: 'export const run = () => { const s: DiffOuter = {}; s.extra = 1; return s.extra; };\n',
  },
  heritage: {
    lib: ["class Base { protected n = 1; }", "class Base { protected n = 1; m() { return 2; } }", "class Base { n = 1; }", 'class Base { protected n = "s"; }'].map((c) => `${c}\nexport class C extends Base { get() { return this.n; } }\n`),
    use: 'import { C } from "./LIB.js";\nclass D extends C { more() { return this.n; } }\nexport const run = () => new D().more();\n',
  },
  optional: {
    lib: ["a?: number", "a: number | undefined", "readonly a?: number", "a?: number; b?: string"].map((m) => `export interface O { ${m} }\n`),
    use: 'import type { O } from "./LIB.js";\nexport const run = () => { const o: O = { a: 1 }; o.a = 2; return Object.keys(o).length; };\n',
  },
  generic: {
    lib: ["<T>(x: T): T", "<T extends object>(x: T): T", "<T = string>(x: T): T", "<const T>(x: T): T"].map((s) => `export function id${s} { return x; }\n`),
    use: 'import { id } from "./LIB.js";\nexport const run = () => id([1, 2]).length;\n',
  },
  conditional: {
    lib: ["number", "string"].map((t) => `export type Pick1<T> = T extends string ? ${t} : boolean;\n`),
    mid: 'import type { Pick1 } from "./LIB.js";\nexport const make = (x: Pick1<string>) => ({ x });\n',
    use: 'import { make } from "./MID.js";\nexport const run = () => make(1 as never).x;\n',
  },
  recursive: {
    lib: ["next: Node | undefined", "readonly next: Node | undefined", "next: Node | undefined; prev?: Node"].map((m) => `export interface Node { v: number; ${m} }\nexport const root = (): Node => ({ v: 1, next: undefined });\n`),
    use: 'import { root } from "./LIB.js";\nexport const run = () => { const r = root(); r.next = root(); return r.next.v; };\n',
  },
  cycle: {
    lib: ["number", "string"].map((t) => `import type { B } from "./cycle-mid.js";\nexport interface A { b?: B; v: ${t} }\n`),
    mid: 'import type { A } from "./LIB.js";\nexport interface B { a: A }\n',
    use: 'import type { B } from "./MID.js";\nexport const run = () => (undefined as B | undefined)?.a.v;\n',
  },
  computed: {
    lib: ['"p"', '"q"'].map((k) => `export const key = ${k};\n`),
    mid: 'import { key } from "./LIB.js";\nexport class K { [key] = 1; }\n',
    use: 'import { K } from "./MID.js";\nexport const run = () => Object.keys(new K()).join();\n',
  },
};
/** The program of the features in `state` (feature -> form). */
function files(state) {
  const out = {}, names = Object.keys(state);
  for (const name of names) {
    const f = FEATURES[name], link = (text) => text.replaceAll("LIB", `${name}-lib`).replaceAll("MID", `${name}-mid`);
    out[`${name}-lib${f.dts ? ".d.ts" : ".ts"}`] = f.lib[state[name]];
    if (f.mid !== undefined) out[`${name}-mid.ts`] = link(f.mid);
    out[`${name}-use.ts`] = link(f.use);
  }
  out["one.ts"] = 'export const v = 1;\nexport const w = 1.5;\nexport interface Shape { v?: number }\nexport class Box { n = 1; }\n';
  out["two.ts"] = 'export const v = "two";\nexport interface Shape { v?: string }\n';
  out["main.ts"] = names.map((n) => `import { run as ${n} } from "./${n}-use.js";\n`).join("") + names.map((n) => `console.log(${n}());\n`).join("");
  return out;
}

function openSession(dir, cache, macros) {
  const checker = openChecker(dir);
  const workers = macros === undefined ? new InlineSerialWorkerPool() : new DriverFrontendPool(undefined, macros);
  return createFrontendSession({ tsconfigPath: join(dir, "tsconfig.json"), stdRoot: STD_ROOT },
    { fs: createNodeReadonlyFs(), checker, cache, workers, macros: new NoopMacroRunner() },
    { stdClosure: true, macroSource: macros });
}

/** What a compilation said and made: one entry per diagnostic list and per segment. */
async function result(session, changes, opts) {
  const facts = new Map();
  let out;
  try {
    out = await session.compile(changes, opts);
  } catch (e) {
    return facts.set("exception", String(e.message));
  }
  facts.set("diagnostics", out.diagnostics.map((d) => JSON.stringify(d)).sort().join("\n"));
  if (!out.ok) return facts;
  for (const [stage, segs] of [["TIR", out.tirModules], ["HIR", out.hirModules]]) {
    for (const [key, seg] of segs) {
      facts.set(`${stage} ${key}: imports`, Array.from({ length: seg.importCount }, (_, i) => seg.getImport(i).defKey).join("\n"));
      facts.set(`${stage} ${key}`, Buffer.from(viewUint8(seg.backing())).toString("latin1"));
    }
  }
  return facts;
}

async function once(dir, cache, macros) {
  const session = openSession(dir, cache, macros);
  try { return await result(session); } finally { await session.dispose(); }
}

const show = (v) => v === undefined ? "absent" : /[\0-\x08]/.test(v) ? `${v.length} bytes` : v.slice(0, 300) || "none";
const differences = (got, want) => {
  const keys = [...new Set([...got.keys(), ...want.keys()])].filter((k) => got.get(k) !== want.get(k));
  return (keys.includes("diagnostics") ? ["diagnostics"] : keys).map((k) => {
    const a = got.get(k), b = want.get(k);
    if (a === undefined || b === undefined || /[\0-\x08]/.test(a + b)) return `${k} (${show(a)}; cold: ${show(b)})`;
    // the first line that differs says more than the beginning of a long list
    const left = a.split("\n"), right = b.split("\n"), at = left.findIndex((l, i) => l !== right[i]);
    return `${k}, line ${at < 0 ? left.length : at} (${show(left[at] ?? "")}; cold: ${show(right[at < 0 ? left.length : at])})`;
  });
};

/** mulberry32: the same order for the same seed on every machine. */
function random(seed) {
  let s = seed >>> 0;
  return (n) => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

const firstSeed = Number(process.env.LITH_DIFF_SEED ?? 1), orders = Number(process.env.LITH_DIFF_ORDERS ?? 0);
const shuffled = (items, pick) => {
  for (let i = items.length - 1; i > 0; i--) { const j = pick(i + 1); [items[i], items[j]] = [items[j], items[i]]; }
  return items;
};
// Programs of a few features each: a round compiles its whole program twice from nothing.
const GROUPS = 5, AT_ONCE = orders === 0 ? 2 : 1;
const seeds = Array.from({ length: Math.max(orders, 1) }, (_, i) => firstSeed + i);

// std is compiled once; what a program puts into a store stays there
let std;

for (const seed of seeds) {
const pick = random(seed), order = shuffled(Object.keys(FEATURES), pick);
for (const names of Array.from({ length: GROUPS }, (_, g) => order.filter((_, i) => i % GROUPS === g))) it(`edits of ${names.join(", ")}: the open session and the shared cache give what a cold build gives`, { timeout: 600_000 }, async (t) => {
  t.diagnostic(`LITH_DIFF_SEED=${seed}`);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-diff-")));
  const written = new Map();
  /** Writes the program and returns the change list the watcher would give. */
  const write = (state) => {
    const changes = [];
    for (const [name, text] of Object.entries(files(state))) {
      if (written.get(name) === text) continue;
      written.set(name, text);
      writeFileSync(join(dir, name), text);
      changes.push({ path: join(dir, name), kind: "update" });
    }
    return changes;
  };
  const state = Object.fromEntries(names.map((n) => [n, 0]));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web"] }, files: Object.keys(files(state)),
  }));
  if (std === undefined) {
    std = new InMemoryFrontendCacheStore();
    for (const name of Object.keys(files(state))) writeFileSync(join(dir, name), "export {};\n");
    assert.equal((await once(dir, std)).get("diagnostics"), "");
  }
  const store = () => {
    const own = new InMemoryFrontendCacheStore();
    return {
      getTir: async (k) => await own.getTir(k) ?? await std.getTir(k), putTir: (k, e) => own.putTir(k, e),
      getHir: async (k) => await own.getHir(k) ?? await std.getHir(k), putHir: (k, e) => own.putHir(k, e),
    };
  };
  const queue = shuffled(names.flatMap((name) => FEATURES[name].lib.slice(1).map((_, i) => [name, i + 1])), pick);
  queue.push(...shuffled(names.map((n) => [n, 0]), pick)); // and back again
  const shared = store(), found = [];
  write(state);
  const open = openSession(dir, store());
  try {
    assert.equal((await result(open)).get("diagnostics"), "", "every first form compiles");
    await once(dir, shared);
    let accepted = { ...state };
    const batches = [];
    while (queue.length > 0) {
      const last = batches.at(-1);
      // forms of one feature stay apart
      if (last !== undefined && last.length < AT_ONCE && last[0][0] !== queue[0][0]) last.push(queue.shift());
      else batches.push([queue.shift()]);
    }
    while (batches.length > 0) {
      const batch = batches.shift().filter(([name, form]) => state[name] !== form);
      if (batch.length === 0) continue;
      for (const [name, form] of batch) state[name] = form;
      const edit = batch.map(([name, form]) => `${name}: form ${accepted[name]} -> ${form}`).join(", ");
      const changes = write(state);
      const [warm, reused, cold] = await Promise.all([result(open, changes, { verifyIncremental: true }), once(dir, shared), once(dir, store())]);
      for (const [who, got] of [["open session", warm], ["shared cache", reused]]) {
        for (const d of differences(got, cold)) found.push(`${edit}, ${who}: ${d}`);
      }
      // a rejected form is taken back, so that the next edits are compiled to the end; of two edits, each is made alone
      if (cold.has("exception") || cold.get("diagnostics") !== "") {
        for (const [name] of batch) state[name] = accepted[name];
        await result(open, write(state));
        if (batch.length > 1) batches.unshift(...batch.map((b) => [b]));
      } else accepted = { ...state };
    }
  } finally {
    await open.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(found, [], `LITH_DIFF_SEED=${seed}`);
});
}

// A macro is a program too: its entry, a file the entry imports, and a file of another package that one imports. `lith dev`
// loads it again in the same process after a failed first build, so the process is the one that wrote the shared cache.
it("edits of a macro and of what it imports: the shared cache gives what the macro says now", { timeout: 600_000 }, async (t) => {
  t.diagnostic(`LITH_DIFF_SEED=${firstSeed}`);
  const pick = random(firstSeed), dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-diff-macro-")));
  const put = (name, text) => { mkdirSync(join(dir, name, ".."), { recursive: true }); writeFileSync(join(dir, name), text); };
  const macro = "app/node_modules/mark-macro", other = "app/node_modules/mark-lib/index.ts";
  const parts = {
    entry: (n) => put(`${macro}/macro.ts`, 'import { helper } from "./helper.ts";\n' +
      `import { TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk"; export const mark = defineMacro<() => string>(expand); function expand(ctx: TirMacroContext): void { ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), "entry${n}-" + helper())); }\n`),
    helper: (n) => put(`${macro}/helper.ts`, `import { other } from "../mark-lib/index.ts";\nexport const helper = (): string => "helper${n}-" + other;\n`),
    other: (n) => put(other, `export const other = "other${n}";\n`),
  };
  put(`${macro}/package.json`, JSON.stringify({ name: "mark-macro", type: "module", exports: { "./api": "./api.ts" } }));
  put(`${macro}/api.ts`, 'export { mark } from "./macro.js" with { type: "macro" };\n');
  put("app/package.json", JSON.stringify({ name: "demo", type: "module", dependencies: { "mark-macro": "0.0.0" } }));
  put("app/tsconfig.json", JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { moduleResolution: "bundler", moduleDetection: "force" }, files: ["main.ts"] }));
  put("app/main.ts", 'import { mark } from "mark-macro/api";\nconsole.log(mark());\n');
  const app = join(dir, "app"), host = createNodeCliHost(), shared = new InMemoryFrontendCacheStore(), found = [];
  const state = { entry: 0, helper: 0, other: 0 }, names = Object.keys(state);
  for (const name of names) parts[name](0);
  try {
    // every edit once, then every edit taken back
    for (const [name, form] of [[], ...shuffled(names.map((n) => [n, 1]), pick), ...shuffled(names.map((n) => [n, 0]), pick)]) {
      if (name !== undefined) parts[name](state[name] = form);
      const macros = new ProjectMacros(({ file, moduleKey, exports }) => ({ name: moduleKey, dir: join(dir, macro), entry: file, exports, options: undefined }),
        (packages) => prepareMacros(host, join(app, "tsconfig.json"), packages, undefined, undefined, 1, undefined, {}, false, true, false, undefined), () => 0);
      try {
        const got = await once(app, shared, macros), want = `entry${state.entry}-helper${state.helper}-other${state.other}`;
        assert.equal(got.get("diagnostics"), "", got.get("exception"));
        const said = /entry\d-helper\d-other\d/.exec([...got].find(([k]) => k.startsWith("HIR") && k.endsWith("main.ts"))[1])?.[0];
        if (said !== want) found.push(`${name ?? "first build"}: ${said}, the macro says ${want}`);
      } finally { await macros.dispose(); }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.deepEqual(found, [], `LITH_DIFF_SEED=${firstSeed}`);
});

// No declaration changes here, only which file a specifier means.
it("another path mapping: the shared cache gives what a cold build gives", { timeout: 600_000 }, async (t) => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-diff-paths-"));
  const dir = realpathSync(tmp.path);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  for (const n of ["one", "two"]) writeFileSync(join(dir, `${n}.ts`), `export interface Box { ${n}: number }\nexport const make = (): Box => ({ ${n}: 1 });\n`);
  writeFileSync(join(dir, "mid.ts"), 'import { make } from "@box";\nexport const box = make();\n');
  writeFileSync(join(dir, "main.ts"), 'import { box } from "./mid.js";\nconsole.log(Object.keys(box)[0], box);\n');
  const shared = new InMemoryFrontendCacheStore();
  for (const n of ["one", "two", "one"]) {
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ extends: LITH_TSCONFIG,
      compilerOptions: { moduleDetection: "force", paths: { "@box": [`./${n}.ts`] } }, files: ["main.ts"] }));
    const cold = await once(dir, new InMemoryFrontendCacheStore());
    assert.equal(cold.get("diagnostics"), "");
    assert.deepEqual(differences(await once(dir, shared), cold), [], n);
  }
});
