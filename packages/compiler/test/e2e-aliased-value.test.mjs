// A value read from a container is only as good as its last write: `as` checked the container once, and an alias has written
// another value into it since. Whoever then uses the value must get what Node gets, or a TypeError; never a wrong number, a
// field of another class or a crash. One program holds every kind of value × container × way to use it × wrong value.
import assert from "node:assert/strict"
import {spawnSync} from "node:child_process"
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {it} from "node:test"
import {fileURLToPath} from "node:url"
import {buildProgram} from "./support/build-program.mjs"

// ALIASED_FULL=1 runs every combination. Otherwise three wrong values, and each container and each way to use it at least
// once for every kind of value.
const full = process.env.ALIASED_FULL === "1"

const kinds = {
  string: {type: "string", good: `"ok"`, use: `v.length + v.charCodeAt(0) + ("<" + v + ">").length`},
  object: {type: "P", good: "new P()", use: `v.score + v.tag().length + v.name.length`},
  list: {type: "number[]", good: "[1, 2]", use: `v.length + v[0]! + v.indexOf(2)`},
  call: {type: "(() => number)", good: "() => 5", use: `v() + 1`},
  number: {type: "number", good: "1", use: `v * 2 + 1`},
  boolean: {type: "boolean", good: "false", use: `(v ? 10 : 20) + 1`},
}
const bads = {
  int: "7", other: "new Q()", text: `"bad"`, undefined: "undefined", null: "null", literal: `{ score: 3, name: "lit" }`,
  list: `["x"]`, call: `() => "s"`, sub: "new R()", true: "true", big: "5n",
}
// decl: statements that leave `at` holding `bad`, typed as T
const containers = {
  tuple: {decl: (T, g) => `const raw: unknown[] = [${g}]; const t = raw as unknown as readonly [${T}]; raw[0] = bad;`, at: "t[0]"},
  array: {decl: (T, g) => `const raw: unknown[] = [${g}]; const t = raw as ${T}[]; raw[0] = bad;`, at: "t[0]!"},
  passed: {decl: (T, g) => `const raw: unknown[] = [${g}]; const t = raw as ${T}[]; raw[0] = bad;`, at: "same(t[0]!)"},
  claimed: {decl: () => "", at: k => `claim<${kinds[k].type}>(bad)`},
  covariant: {decl: (T, g) => `const t: ${T}[] = [${g}]; const raw: unknown[] = t; raw[0] = bad;`, at: "t[0]!"},
  literal: {decl: (T, g) => `const raw: { v: unknown } = { v: ${g} }; const t = raw as { v: ${T} }; raw.v = bad;`, at: "t.v"},
  record: {decl: (T, g) => `const raw: Record<string, unknown> = { v: ${g} }; const t = raw as Record<string, ${T}>; raw["v"] = bad;`, at: `t["v"]!`},
  map: {decl: (T, g) => `const raw = new Map<string, unknown>([["v", ${g}]]); const t = raw as unknown as Map<string, ${T}>; raw.set("v", bad);`, at: `t.get("v")!`},
  iterated: {decl: (T, g) => `const raw = new Set<unknown>([${g}]); const t = raw as unknown as Set<${T}>; raw.clear(); raw.add(bad);`, at: "[...t][0]!"},
  getter: {decl: () => `const k = pick(bad);`, at: k => `k.get_${k}[0]`},
  method: {decl: () => `const k = pick(bad);`, at: k => `k.ret_${k}()[0]`},
  setter: {decl: () => `const k = pick(bad); k.set_${"KIND"} = k.ret_${"KIND"}();`, at: k => `k.kept_${k}[0]`},
}
// what a class or an object keeps is read without a check: those ways to store run for the containers that check least
const stores = ["field", "initial", "hidden", "static", "derived", "literal", "member", "unpacked", "narrowed", "assigned", "keyed", "reflected"]
const typed = {tuple: T => `readonly [${T}]`, literal: T => `{ v: ${T} }`}
const uses = {
  direct: (T, k, at) => `return use_${k}(${at});`,
  field: (T, k, at) => `const s = new Kept_${k}(); keep.push(s); s.v = ${at}; return s.use();`,
  initial: (T, k, at, c) => `from_${k}_${c} = t; const s = new Initial_${k}_${c}(); keep.push(s); return s.use();`,
  hidden: (T, k, at, c) => `const s = new Hidden_${k}_${c}(); keep.push(s); s.put(t); return s.use();`,
  static: (T, k, at) => `Static_${k}.v = ${at}; return Static_${k}.use();`,
  derived: (T, k, at) => `const s = new Derived_${k}(); keep.push(s); s.v = ${at}; return s.use();`,
  literal: (T, k, at) => `const s: { v: ${T} } = { v: ${at} }; keep.push(s); return of_${k}(s);`,
  member: (T, k, at) => `const s: { v: ${T} } = { v: ${kinds[k].good} }; keep.push(s); s.v = ${at}; return of_${k}(s);`,
  unpacked: (T, k, at) => `const s = new Kept_${k}(); keep.push(s); ({ v: s.v } = { v: ${at} }); return s.use();`,
  narrowed: (T, k, at) => `const s = new Thin_${k}(${at}); keep.push(s); return s.use();`,
  assigned: (T, k, at) => `const s = new Kept_${k}(); keep.push(s); Object.assign(s, { v: ${at} }); return s.use();`,
  keyed: (T, k, at) => `const s = new Pair_${k}(); keep.push(s); s[keep.length > 0 ? "v" : "w"] = ${at}; return s.use();`,
  reflected: (T, k, at) => `const s = new Kept_${k}(); keep.push(s); Reflect.set(s, "v", ${at}); return s.use();`,
  built: (T, k, at) => `const s = new Built_${k}(${at}); keep.push(s); return s.use();`,
  global: (T, k, at) => `global_${k} = ${at}; return read_${k}();`,
  captured: (T, k, at) => `const v = ${at}; const f = (): number => use_${k}(v); keep.push(f); return f();`,
  returned: (T, k, at) => `const f = (): ${T} => ${at}; keep.push(f); return use_${k}(f());`,
  stored: (T, k, at) => `const a: ${T}[] = [${at}]; keep.push(a); return use_${k}(a[0]!);`,
  inline: (T, k, at) => `const v = ${at}; return ${kinds[k].use};`,
}

function program(host) {
  const out = [], runs = [], names = Object.keys(kinds)
  const each = f => names.map(k => f(k, kinds[k].type, kinds[k].good)).join("\n")
  out.push(each((k, T, g) => `function use_${k}(v: ${T}): number { return ${kinds[k].use}; }
class Kept_${k} { v: ${T} = ${g}; use(): number { const v = this.v; return ${kinds[k].use}; } }
class Derived_${k} extends Kept_${k} { more = 1; }
class Pair_${k} { v: ${T} = ${g}; w: ${T} = ${g}; use(): number { const v = this.v; return ${kinds[k].use}; } }
class Wide_${k} { v: unknown; constructor(v: unknown) { this.v = v; } }
class Middle_${k} extends Wide_${k} { more = 1; }
class Thin_${k} extends Middle_${k} { declare v: ${T}; use(): number { const v = this.v; return ${kinds[k].use}; } }
class Static_${k} { static v: ${T} = ${g}; static use(): number { const v = Static_${k}.v; return ${kinds[k].use}; } }
function of_${k}(s: { v: ${T} }): number { const v = s.v; return ${kinds[k].use}; }
class Built_${k} { v: ${T}; constructor(v: ${T}) { this.v = v; } use(): number { const v = this.v; return ${kinds[k].use}; } }
let global_${k}: ${T} = ${g};
function read_${k}(): number { return use_${k}(global_${k}); }
function spoil_${k}(bad: unknown): readonly [${T}] { const raw: unknown[] = [${g}]; const t = raw as unknown as readonly [${T}]; raw[0] = bad; return t; }`))
  out.push(`class K { bad: unknown; constructor(bad: unknown) { this.bad = bad; }
${each((k, T, g) => `  kept_${k}: readonly [${T}] = [${g}]; get get_${k}(): readonly [${T}] { return spoil_${k}(this.bad); } set set_${k}(t: readonly [${T}]) { this.kept_${k} = t; } ret_${k}(): readonly [${T}] { return spoil_${k}(this.bad); }`)}
}
class L extends K {
${each((k, T) => `  override get get_${k}(): readonly [${T}] { return spoil_${k}(this.bad); } override ret_${k}(): readonly [${T}] { return spoil_${k}(this.bad); }`)}
}
let turn = 0;
function same<T>(v: T): T { turn += 2; return v; }
function claim<T>(v: unknown): T { turn += 2; return v as T; }
function pick(bad: unknown): K { return turn++ % 2 === 0 ? new K(bad) : new L(bad); }`)
  for (const [c, type] of Object.entries(typed)) out.push(each((k, T, g) => `let from_${k}_${c}: ${type(T)};
class Initial_${k}_${c} { v: ${T} = from_${k}_${c}${containers[c].at.slice(1)}; use(): number { const v = this.v; return ${kinds[k].use}; } }
class Hidden_${k}_${c} { #v: ${T} = ${g}; put(t: ${type(T)}): void { this.#v = ${containers[c].at}; } use(): number { const v = this.#v; return ${kinds[k].use}; } }`))
  names.forEach((k, ki) => Object.entries(containers).forEach(([c, box], ci) => Object.entries(uses).forEach(([u, use], ui) => {
    if ((u === "initial" || u === "hidden") && typed[c] === undefined) return
    if (!full && u !== "field" && !(stores.includes(u) && typed[c] !== undefined) && (ki + ci + ui) % 4 !== 0) return
    const {type: T, good} = kinds[k], at = typeof box.at === "string" ? box.at : box.at(k)
    out.push(`function ${k}_${c}_${u}(bad: unknown): number { ${box.decl(T, good).replaceAll("KIND", k)} ${use(T, k, at, c)} }`)
    runs.push(`report("${k} ${c} ${u}", ${k}_${c}_${u});`)
  })))
  // a base class claimed to be its subclass, whose fields lie behind the end of the object
  out.push(`class Base { a = 1; }
class Low extends Base { more = 5; text = "low"; #own = 8; tag(): string { return this.text; } static own(v: Low): number { return v.#own; } static write(v: Low): number { v.#own = 9; return v.#own; } }
function lower<T extends Base>(v: Base): T { turn += 2; return v as T; }
// large: a release build calls it
function lowerFar<T extends Base>(v: Base): T { ${Array.from({length: 8}, (_, i) => `for (let i = 0; i < 3; i++) turn = (turn * ${31 + 2 * i} + i) % 1000;`).join(" ")} return v as T; }
class Lowering { static of<T extends Base>(v: Base): T { return lowerFar<T>(v); } }
function reads(v: Low): number { return v.more; }
const bases = [new Base(), new Base(), new Base(), new Base()];`)
  const lowered = {inlined: "lower<Low>", called: "lowerFar<Low>", static: "Lowering.of<Low>"}, at = "(bases[1]!)", low = "(new Low())"
  for (const [how, f] of Object.entries(lowered)) for (const [name, use] of Object.entries({
    true: `${f}${low}.text.length + Low.own(${f}${low}) + ${f}${low}.more`, text: `${f}${at}.text.length`, method: `${f}${at}.tag().length`, number: `reads(${f}${at})`,
    "private": `Low.own(${f}${at})`, "private write": `Low.write(${f}${at})`,
    "number write": `(${f}${at}.more = 7)`, "text write": `(${f}${at}.text = "far").length`,
    beside: "bases[0]!.a + bases[1]!.a * 10 + bases[2]!.a * 100 + bases[3]!.a * 1000",
  })) runs.push(`report("lowered ${how} ${name}", () => ${use});`)
  return `import * as process from "${host}:process";${host === "lith" ? `\nimport { paths } from "./paths.js";` : ""}
class P { pad = 11; name = "p"; score = 2.5; tag(): string { return "P" + this.name; } }
class Q { name = 77; other = "q"; tag(): string { return "Q" + this.other; } }
class R extends P { extra = 9; override tag(): string { return "R" + this.extra; } }
const keep: unknown[] = [];${host === "lith" ? `\nif (process.argv[2] === "paths") paths();` : ""}
const bads: (() => unknown)[] = [${Object.entries(bads).filter((_, i) => full || i < 3).map(([, b]) => `() => (${b})`).join(", ")}];
const names = ${JSON.stringify(Object.keys(bads))};
const from = process.argv[2] === "paths" ? 1e9 : Number(process.argv[2] ?? "0");
let at = 0;
function report(what: string, f: (bad: unknown) => number): void {
  for (let i = 0; i < bads.length; i++) {
    if (at++ < from) continue;
    let r: string;
    try { const v: unknown = f(bads[i]!()); r = typeof v + " " + String(v); } catch (e) { r = e instanceof TypeError ? "TypeError" : "threw " + String(e); }
    console.log(what + " " + names[i]! + ": " + r);
  }
}
${out.join("\n")}
${runs.join("\n")}
console.log("end");
`
}

/** Every line of the program; a line that kills the process is noted, and the next run starts behind it. */
function lines(command, args) {
  const out = []
  for (;;) {
    const r = spawnSync(command, [...args, String(out.length)], {encoding: "utf8", maxBuffer: 1 << 27})
    const got = r.stdout.split("\n").filter(Boolean)
    if (got.at(-1) === "end") return [...out, ...got.slice(0, -1)]
    out.push(...got, `line ${out.length + got.length}: died, ${r.signal ?? r.status} ${r.stderr.slice(-200)}`)
    assert.ok(out.length < 100000)
  }
}

// The matrix is the main program. Started with "paths" it runs what one program needs once instead: stores that are refused, from code a
// macro generated and in an object a worker received among them, a wrong value made into text, and a read of what the runtime built from a
// native record.
function project(dir) {
  const pkg = join(dir, "node_modules/store-macro")
  mkdirSync(pkg, {recursive: true})
  const write = (name, text) => { writeFileSync(join(dir, name), typeof text === "string" ? text : JSON.stringify(text)) }
  write("node_modules/store-macro/package.json", {name: "store-macro", type: "module", exports: {"./api": "./api.ts"}, lith: {macro: {entry: "./macro.ts", triggers: ["store-macro:api.ts#store"]}}})
  write("node_modules/store-macro/api.ts", `export function store(to: { v: string }, from: readonly [string]): string { return to.v + from[0]; }\n`)
  // store(a, b) becomes a.v = b[0]. The entry is compiled like any program, so it declares the part of the context it uses.
  write("node_modules/store-macro/macro.ts", `interface Ctx {
  site: number;
  reader: { readCallArgs(site: number): number[] };
  editor: {
    moveNode(node: number): number; internStr(text: string): number; litNum(ty: number, value: number): number;
    prop(ty: number, object: number, key: number): number; elem(ty: number, object: number, index: number): number;
    assign(ty: number, op: number, target: number, value: number): number; replaceSiteWith(node: number): void;
  };
  typeTable: { internString(): number; internNumber(): number };
}
export function macro(ctx: Ctx): void {
  const e = ctx.editor, text = ctx.typeTable.internString(), args = ctx.reader.readCallArgs(ctx.site);
  e.replaceSiteWith(e.assign(text, 0, e.prop(text, e.moveNode(args[0]!), e.internStr("v")), e.elem(text, e.moveNode(args[1]!), e.litNum(ctx.typeTable.internNumber(), 0))));
}
`)
  write("package.json", {name: "aliased", type: "module", dependencies: {"store-macro": "0.0.0"}})
  write("tsconfig.json", {extends: fileURLToPath(new URL("../../tsconfig/tsconfig.json", import.meta.url)), compilerOptions: {moduleResolution: "bundler"}, files: ["main.ts", "worker.ts"]})
  write("shared.ts", `import * as process from "lith:process"; export class S { v: string = "old"; #w: string = "old"; put(s: readonly [string], alias: unknown[]): void { alias[0] = 7;
  this.#w = s[0];
} get w(): string { return this.#w; } }
export function refused(what: string, f: () => void): string { if (process.argv[3] === what) f(); try { f(); return what + " stored"; } catch (e) { return what + " " + String(e instanceof TypeError) + " " + (e as Error).message; } }
`)
  write("worker.ts", `import { parentPort } from "lith:worker";
import { S, refused } from "./shared.js";
const port = parentPort!;
port.on("message", (m: unknown) => {
  const s = new S(), raw: unknown[] = ["ok"], t = raw as unknown as readonly [string]; s.v = (m as { v: string }).v;
  raw[0] = 7;
  const said = refused("worker", () => {
    s.v = t[0];
  });
  port.postMessage(said + "\\n" + s.v + " " + String(s.v.length));
  port.close();
});
`)
  write("paths.ts", `import { statSync } from "lith:fs";
import { Worker } from "lith:worker";
import { store } from "store-macro/api";
import { S, refused } from "./shared.js";
export function paths(): void {
const s = new S(), raw: unknown[] = ["ok"], t = raw as unknown as readonly [string];
console.log(refused("private", () => s.put(t, raw)));
console.log(refused("field", () => {
  s.v = t[0];
}));
console.log(refused("destructured", () => {
  [s.v] = t;
}));
console.log(refused("compound", () => {
  s.v &&= t[0];
}));
console.log(refused("macro", () => {
  store(s, t);
}));
const pair: unknown[] = [1], count = pair as unknown as readonly [number]; pair[0] = [1, 2];
console.log(refused("text", () => {
  console.log("v" + count[0]);
}));
console.log(s.v, s.v.length, s.w, s.w.length);
raw[0] = "new";
store(s, t);
const stat = statSync(".");
console.log(s.v, stat.isDirectory(), stat.mode > 0);
const w = new Worker(new URL("./worker.ts", import.meta.url));
w.on("message", (m: unknown) => { console.log(m as string); });
w.postMessage(s);
}
`)
  write("main.ts", program("lith"))
  write("node.ts", program("node"))
}

for (const mode of ["--dev", "--release"]) it(`a value an alias has replaced is Node's value or a TypeError where it is used: ${mode}`, async t => {
  const dir = mkdtempSync(join(tmpdir(), "aliased-")), bin = join(dir, "main")
  t.after(() => { rmSync(dir, {recursive: true, force: true}) })
  project(dir)
  buildProgram([mode, "--project", join(dir, "tsconfig.json"), "-o", bin], {})
  await t.test("every kind of value, container and use", () => {
    const expected = lines(process.execPath, ["--no-warnings", join(dir, "node.ts")]), actual = lines(bin, [])
    assert.equal(actual.length, expected.length)
    const wrong = expected.flatMap((e, i) => {
      const control = /^lowered \S+ (true|beside) /.test(e)
      if (actual[i] === e || (!control && actual[i] === `${e.slice(0, e.indexOf(": "))}: TypeError`)) return []
      return [`${e}   (Lith: ${actual[i]})`]
    })
    assert.equal(wrong.length, 0, `${wrong.length} of ${expected.length} differ:\n${wrong.join("\n")}`)
  })
  // the store is where the value is found out: an uncaught error names its line, and the field still holds what it held
  await t.test("a refused store names its line and changes nothing", () => {
    const got = spawnSync(bin, ["paths"], {encoding: "utf8", cwd: dir, timeout: 60000}), out = got.stdout.trimEnd().split("\n").filter(line => line !== "end")
    assert.equal(out.length, 10, got.stdout + got.stderr)
    const refusals = [["private", 2], ["field", 9], ["destructured", 12], ["compound", 15], ["macro", 18], ["text", 22]].map(([what, line], i) => [out[i], what, line])
    for (const [line, what] of [...refusals, [out[8], "worker"]]) assert.ok(/^\w+ true (?:value does not match its declared type|expected an? \w+, got \w+)$/.test(line) && line.startsWith(`${what} `), line)
    if (mode === "--dev") for (const [, what, at] of refusals) {
      const {status, stderr} = spawnSync(bin, ["paths", what], {encoding: "utf8", cwd: dir, timeout: 60000})
      assert.equal(status, 1, `${what}: ${stderr}`)
      const file = what === "private" ? "shared" : "paths", frame = stderr.split("\n").find(l => l.includes(`${file}.ts:`))
      assert.match(frame ?? stderr, new RegExp(`${file}\\.ts:${at}:\\d+\\)$`), what)
    }
    assert.deepEqual([out[6], out[7], out[9]], ["old 3 old 3", "new true true", "new 3"])
  })
})
