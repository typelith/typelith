// A narrowing the checker made at an assignment does not survive a write it cannot see: a method, a callback or an alias
// changes the property, element or captured local in between. Whatever follows must act on the value, not on that type.
// One program holds every operand shape × operator × kind of change; Node says what each line must be.
import assert from "node:assert/strict"
import {execFile} from "node:child_process"
import {mkdtempSync, rmSync, writeFileSync} from "node:fs"
import {availableParallelism, tmpdir} from "node:os"
import {join} from "node:path"
import {describe, it} from "node:test"
import {promisify} from "node:util"
import {nativeLith} from "../../../tools/lib/native-lith.mjs"

// Two shapes run all operators on all values, and the rest those that differ in how the operand is read.
const core = ["??", "||", "&&", "!||", "?:", "===null", "typeof", "read", "const??", "const||", "=??", "array"]

// from -> to is what the unseen write does; `is` is a value to compare with.
const values = [
  {name: "null-string", type: "string | null", from: "null", to: `"set"`, other: `"other"`, is: `"set"`},
  {name: "string-null", type: "string | null", from: `"set"`, to: "null", other: `"other"`, is: `"set"`},
  {name: "undefined-string", type: "string | undefined", from: "undefined", to: `"set"`, other: `"other"`, is: `"set"`},
  {name: "false-true", type: "boolean", from: "false", to: "true", other: "false", is: "true"},
  {name: "true-false", type: "boolean", from: "true", to: "false", other: "true", is: "false"},
  {name: "a-empty", type: `"a" | ""`, from: `"a"`, to: `""`, other: `"a"`, is: `""`},
  {name: "0-7", type: "0 | 7", from: "0", to: "7", other: "0", is: "7"},
  {name: "null-number", type: "number | null", from: "null", to: "7", other: "9", is: "7"},
  {name: "number-null", type: "number | null", from: "7", to: "null", other: "9", is: "7"},
  {name: "null-object", type: "V | null", from: "null", to: "new V(3)", other: "new V(4)", is: "null"},
  {name: "object-null", type: "V | null", from: "new V(3)", to: "null", other: "new V(4)", is: "null"},
  {name: "string-number", type: "string | number", from: `"s"`, to: "7", other: `"other"`, is: "7"},
  {name: "null-boolean", type: "boolean | null", from: "null", to: "true", other: "false", is: "true"},
]

// decl: statements before; at: the operand; write: the unseen write of `to`.
const shapes = [
  {name: "local", decl: v => `let x: ${v.type} = ${v.init};`, at: "x", write: v => `call(() => { x = ${v.to} })`},
  {name: "local-inner", decl: v => `let x: ${v.type} = ${v.init}; function w() { x = ${v.to} }`, at: "x", write: () => `w()`},
  {name: "param", params: v => `x: ${v.type}`, decl: v => `x = ${v.init};`, at: "x", write: v => `call(() => { x = ${v.to} })`},
  {name: "module", top: (v, n) => `let m${n}: ${v.type} = ${v.init}; function w${n}() { m${n} = ${v.to} }`, decl: (v, n) => `m${n} = ${v.init};`, at: (v, n) => `m${n}`, write: (v, n) => `w${n}()`},
  {name: "prop", top: (v, n) => `class B${n} { f: ${v.type} = ${v.init}; w() { this.f = ${v.to} } }`, decl: (v, n) => `const b = new B${n}(); b.f = ${v.init};`, at: "b.f", write: () => `b.w()`},
  {name: "this", top: (v, n) => `class B${n} { f: ${v.type} = ${v.init}; w() { this.f = ${v.to} } run() {`, close: "} }", decl: v => `this.f = ${v.init};`, at: "this.f", write: () => `this.w()`, run: n => `new B${n}().run()`},
  {name: "private", top: (v, n) => `class B${n} { #f: ${v.type} = ${v.init}; w() { this.#f = ${v.to} } run() {`, close: "} }", decl: v => `this.#f = ${v.init};`, at: "this.#f", write: () => `this.w()`, run: n => `new B${n}().run()`},
  {name: "static", top: (v, n) => `class B${n} { static f: ${v.type} = ${v.init}; static w() { B${n}.f = ${v.to} } }`, decl: (v, n) => `B${n}.f = ${v.init};`, at: (v, n) => `B${n}.f`, write: (v, n) => `B${n}.w()`},
  {name: "nested", decl: v => `const b: { c: { f: ${v.type} } } = { c: { f: ${v.from} } }; const c = b.c; b.c.f = ${v.init};`, at: "b.c.f", write: v => `c.f = ${v.to}`},
  {name: "key", decl: v => `const b: { f: ${v.type} } = { f: ${v.from} }; const c = b; b["f"] = ${v.init};`, at: `b["f"]`, write: v => `c.f = ${v.to}`},
  {name: "accessor", top: (v, n) => `class B${n} { v: ${v.type} = ${v.init}; get f(): ${v.type} { return this.v } set f(x: ${v.type}) { this.v = x } }`, decl: (v, n) => `const b = new B${n}(); b.f = ${v.init};`, at: "b.f", write: v => `b.v = ${v.to}`},
  {name: "element", decl: v => `const a: (${v.type})[] = [${v.from}]; a[0] = ${v.init};`, at: "a[0]", write: v => `call(() => { a[0] = ${v.to} })`},
  {name: "index", decl: v => `const a: (${v.type})[] = [${v.from}]; const i = 0; a[i] = ${v.init};`, at: "a[i]", write: v => `call(() => { a[0] = ${v.to} })`},
  {name: "tuple", decl: v => `const a: [${v.type}, number] = [${v.from}, 1]; a[0] = ${v.init};`, at: "a[0]", write: v => `call(() => { a[0] = ${v.to} })`},
  {name: "record", decl: v => `const r: Record<string, ${v.type}> = {}; r["k"] = ${v.init};`, at: `r["k"]`, write: v => `call(() => { r["k"] = ${v.to} })`},
  {name: "optional", decl: v => `const b = maybe<{ f: ${v.type} }>({ f: ${v.from} }); b!.f = ${v.init};`, at: "b?.f", write: v => `call(() => { b!.f = ${v.to} })`, readOnly: true, reads: v => `${v.type} | undefined`},
  {name: "awaited", decl: v => `const b: { f: ${v.type} } = { f: ${v.from} }; b.f = ${v.init};`, at: "b.f", write: v => `await later(() => { b.f = ${v.to} })`, async: true},
]

const wraps = {
  plain: x => x,
  paren: x => `(${x})`,
  bang: x => `${x}!`,
  as: (x, v) => `(${x} as ${v.type})`,
  asBang: (x, v) => `(${x} as ${v.type})!`,
  satisfies: (x, v) => `(${x} satisfies ${v.type})`,
}

// x: the operand. Statements that end in `return`.
const uses = {
  "??": (x, v) => `return ${x} ?? ${v.other}`,
  "||": (x, v) => `return ${x} || ${v.other}`,
  "&&": (x, v) => `return ${x} && ${v.other}`,
  "!||": x => `return !${x} || "right"`,
  "!&&": x => `return !${x} && "right"`,
  "!!||": x => `return !!${x} || "right"`,
  "!!&&": x => `return !!${x} && "right"`,
  "&&||": (x, v) => `return (${x} && "mid") || ${v.other}`,
  "||??": (x, v) => `return (${x} || null) ?? ${v.other}`,
  "?:": x => `return ${x} ? "then" : "else"`,
  if: x => `if (${x}) return "then"; return "else"`,
  "if!": x => `if (!${x}) return "then"; return "else"`,
  while: x => `let n = 0; while (${x}) { if (++n > 2) break } return n`,
  "while!": x => `let n = 0; while (!${x}) { if (++n > 2) break } return n`,
  for: x => `let n = 0; for (; ${x}; n++) { if (n > 2) break } return n`,
  do: x => `let n = 0; do { if (++n > 2) break } while (${x}); return n`,
  typeof: x => `return typeof ${x}`,
  "typeof===": x => `if (typeof ${x} === "string") return "string"; return "no string"`,
  "===null": x => `return ${x} === null`,
  "!==null": x => `if (${x} !== null) return "value"; return "null"`,
  "==null": x => `return ${x} == null`,
  "!=null": x => `return ${x} != null ? "value" : "nullish"`,
  "===undefined": x => `return ${x} === undefined`,
  read: x => `return ${x}`,
  const: x => `const y = ${x}; return y`,
  template: x => `return \`<\${show(${x})}>\``,
  "const??": (x, v) => `const y = ${x}; return y ?? ${v.other}`,
  "const||": (x, v) => `const y = ${x}; return y || ${v.other}`,
  "const&&": (x, v) => `const y = ${x}; return y && ${v.other}`,
  "right??": (x, v) => `return (maybe<${v.type}>() ?? ${x}) ?? ${v.other}`,
  "?:??": (x, v) => `return (yes() ? ${x} : ${v.other}) ?? "right"`,
  "=??": (x, v) => `let z: ${v.type}; return (z = ${x}) ?? ${v.other}`,
  array: x => `return [${x}, ${x}]`,
}
// These need a type that still allows the comparison, or a place to write to.
const wide = {
  "===": (x, v) => `return ${x} === ${v.is}`,
  "!==": (x, v) => `return ${x} !== ${v.is} ? "differs" : "same"`,
  switch: (x, v) => `switch (${x}) { case ${v.is}: return "case"; default: return "default" }`,
}
const writes = {
  "??=": (x, v) => `const got = (${x} ??= ${v.other}); return [got, ${x}]`,
  "||=": (x, v) => `const got = (${x} ||= ${v.other}); return [got, ${x}]`,
  "&&=": (x, v) => `const got = (${x} &&= ${v.other}); return [got, ${x}]`,
}

const part = (f, ...a) => typeof f === "function" ? f(...a) : f ?? ""

function program(shapes) {
  const lines = []
  let n = 0
  const add = (s, v, w, u, use, tested = false) => {
    v = {...v, init: tested ? `wide<${v.type}>(${v.from})` : v.from}
    n++
    const declared = v
    const x = part(s.at, v, n)
    v = {...v, type: s.reads?.(v) ?? v.type} // from here on: what a read yields
    const operand = wraps[w](x, v)
    const text = use(operand, v)
    const test = tested ? `if (${x} !== ${v.from}) return "not narrowed"; ` : ""
    const body = `${part(s.decl, declared, n)} ${test}${s.write(v, n)}; ${text}`
    // Where the narrowed type is relied on: `!`, a representation of another kind, number[], a dictionary's value. See.
    const throws = w.toLowerCase().includes("bang") && v.to === "null"
      || v.name === "string-number" && (w.toLowerCase().includes("bang") || u === "const??" || u === "=??")
      || v.name === "number-null" && u === "array" || s.name === "record" && (v.to === "null" || v.name === "string-number")
    const name = JSON.stringify(`${throws ? "(may throw) " : ""}${s.name} ${v.name} ${tested ? "tested" : "assigned"} ${w} ${u}`)
    const promise = s.async ? "async " : ""
    if (s.close !== undefined) lines.push(`${s.top(v, n).replace(/run\(\) \{$/, "run(): unknown {")} ${body} ${s.close}`, `line(${name}, () => ${s.run(n)})`)
    else lines.push(`${part(s.top, v, n)} ${promise}function f${n}(${part(s.params, v)}): ${s.async ? "Promise<unknown>" : "unknown"} { ${body} }`,
      s.async ? `await line2(${name}, () => f${n}())` : `line(${name}, () => f${n}(${s.params ? v.from : ""}))`)
  }
  const wrapped = ["??", "||", "&&", "!||", "?:", "if", "===null", "read"]
  for (const s of shapes) for (const v of values) {
    const all = s.name === "local" || s.name === "prop"
    if (!all && !["null-string", "string-null", "false-true", "a-empty", "0-7"].includes(v.name)) continue
    const some = (uses, names) => Object.entries(uses).filter(([u]) => names.includes(u))
    for (const w of Object.keys(wraps)) {
      // What is wrapped differs in type only: the plain operators cover it.
      const which = w === "plain" ? (all ? Object.keys(uses) : core) : all ? wrapped : ["??", "||", "read"]
      for (const [u, use] of some(uses, which)) add(s, v, w, u, use)
    }
    if (all) for (const [u, use] of Object.entries(wide)) add(s, v, "as", u, use)
    const assigns = s.readOnly ? {} : writes
    for (const [u, use] of Object.entries(assigns)) add(s, v, "plain", u, use)
    if (!v.from.startsWith("new")) for (const [u, use] of [...some(uses, core), ...Object.entries(assigns)]) add(s, v, "plain", u, use, true)
  }
  return `export {}
class V { v: number; constructor(v: number) { this.v = v } }
function call(fn: () => void) { fn() }
async function later(fn: () => void) { await null; fn() }
// Keeps the checker from narrowing to the value given.
function wide<T>(x: T): T { return x }
function maybe<T>(x: T | null = null): T | null { return x }
function yes(): boolean { return true }
function show(x: unknown): string {
  if (Array.isArray(x)) return "[" + x.map(show).join() + "]"
  if (x instanceof V) return "V" + String(x.v)
  return typeof x === "string" ? JSON.stringify(x) : String(x)
}
function line(name: string, f: () => unknown) {
  let r: string
  try { r = show(f()) } catch (e) { r = "threw " + String(e) }
  console.log(name + ": " + r)
}
async function line2(name: string, f: () => Promise<unknown>) {
  let r: string
  try { r = show(await f()) } catch (e) { r = "threw " + String(e) }
  console.log(name + ": " + r)
}
${lines.join("\n")}
`
}

async function same(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "narrowed-"))
  t.after(() => { rmSync(dir, {recursive: true, force: true}) })
  const main = join(dir, "main.ts")
  writeFileSync(main, source)
  const run = async (command, args) => {
    const r = await promisify(execFile)(command, args, {encoding: "utf8", maxBuffer: 1 << 26})
      .catch(e => assert.fail((e.stderr + e.stdout).slice(0, 4000)))
    return r.stdout.trimEnd().split("\n")
  }
  const [expected, actual] = await Promise.all([run(process.execPath, ["--no-warnings", main]), run(nativeLith(), ["run", main])])
  assert.equal(actual.length, expected.length)
  const wrong = expected.flatMap((e, i) => actual[i] === e || e.startsWith("(may throw)") && actual[i].includes(": threw TypeError") ? [] : [`${actual[i]}   (Node: ${e.slice(e.indexOf(": ") + 2)})`])
  assert.equal(wrong.length, 0, `${wrong.length} of ${expected.length} differ:\n${wrong.join("\n")}`)
}

// Every case is one build of its own program, which keeps about one core busy
describe("narrowings that a write undoes", {concurrency: availableParallelism()}, () => {

// `??` takes its right side whatever the left one is declared as, for an index can be out of bounds.
it("the right side of ?? keeps its own type when the left one is never nullish by its type", t => {
  return same(t, `export {}
const none: number[] = [], flags: boolean[] = [true]
function pick(i: number, p: boolean): unknown[] { return [none[i] ?? "none", flags[i] ?? "none", p ?? "none", (p && flags[0]) ?? 7, String(none[i] ?? "none") === "none"] }
console.log(String(pick(0, false)), String(pick(3, true)))
`)
})

for (const shape of shapes) it(`a change behind the checker's back is seen: ${shape.name}`, t => {
  return same(t, program([shape]))
})

it("a name taken out of a narrowed object, a let and an exported const keep what the place held", t => {
  return same(t, `export {}
class Box { f: string | null = null; on = false; load() { this.f = "set"; this.on = true } }
function taken(): unknown[] { const b = new Box(); b.f = null; b.on = false; b.load(); const { f, on } = b; return [f ?? "other", on || "other", f, on] }
function renamed(): unknown[] { const b = new Box(); b.f = null; b.load(); const { f: g } = b; return [g ?? "other", g === null] }
function reassigned(): unknown[] { const b = new Box(); b.f = null; b.load(); let y = b.f; const first = y ?? "other"; y = null; return [first, y ?? "other"] }
function captured(): unknown[] { const b = new Box(); b.on = false; b.load(); const on = b.on; const read = (): unknown => on || "other"; return [read(), on ? 1 : 2] }
const shared = new Box(); shared.on = false; shared.load()
const flag = shared.on
function global(): unknown[] { return [flag || "other", flag] }
function member(b: Box): unknown[] { if (b.f !== "set") return []; const n = b.f.length; b.load(); return [n, b.f.length + 1, b.f + "!"] }
const full = new Box(); full.load()
for (const f of [taken, renamed, reassigned, captured, global, () => member(full)]) console.log(String(f()))
`)
})

it("where the narrowed type is relied on, a value that is not of it throws a TypeError and is never taken for one", t => {
  return same(t, `export {}
class Box { f: string | null = null; k: string | number = "s"; n: number | null = null; on = false; clear() { this.f = null; this.k = 7; this.n = null; this.on = true } }
function line(name: string, f: () => unknown) { let r: string; try { r = String(f()) } catch (e) { r = "threw " + String(e) } console.log("(may throw) " + name + ": " + r) }
line("non-null assertion", () => { const b = new Box(); b.f = "set"; b.clear(); return b.f! })
line("a member of null", () => { const b = new Box(); b.f = "set"; b.clear(); return b.f.length })
line("null in number[]", () => { const b = new Box(); b.n = 7; b.clear(); const a = [b.n, b.n]; return a[0] === null })
line("arithmetic on null", () => { const b = new Box(); b.n = 7; b.clear(); return b.n * 2 })
line("a number for a string", () => { const b = new Box(); b.k = "s"; b.clear(); return b.k + "!" })
line("a member of a number", () => { const b = new Box(); b.k = "s"; b.clear(); return b.k.length })
line("a number kept as a string", () => { const b = new Box(); b.k = "s"; b.clear(); const y = b.k; return typeof (y ?? "other") })
line("a dictionary's value", () => { const r: Record<string, string | null> = {}; r["k"] = "set"; (() => { r["k"] = null })(); return r["k"] ?? "other" })
line("a dictionary's value of another kind", () => { const r: Record<string, string | number> = {}; r["k"] = "s"; (() => { r["k"] = 7 })(); return r["k"] })
line("a return type inferred from it", () => { const b = new Box(); b.on = false; b.clear(); const on = b.on; const read = () => on || "other"; return read() })
`)
})

// An out-of-date read that is assigned to another variable narrows that variable too: every way of passing it on, from a
// field, from a local a closure writes and from an element. A branch the checker takes for dead must still be taken.
const passed = [
  {name: "false-true", type: "boolean", from: "false", to: "true", other: "false"},
  {name: "null-string", type: "string | null", from: "null", to: `"set"`, other: `"other"`},
  {name: "literal", type: `"a" | ""`, from: `"a"`, to: `""`, other: `"a"`},
]
const origins = {
  field: {read: "b.f", decl: v => `const b = new Box<${v.type}>(${v.from}); b.f = ${v.from}; b.w(${v.to});`},
  captured: {read: "x", decl: v => `let x = wide<${v.type}>(${v.from}); x = ${v.from}; call(() => { x = ${v.to} });`},
  element: {read: "a[0]", decl: v => `const a: (${v.type})[] = [${v.from}]; a[0] = ${v.from}; call(() => { a[0] = ${v.to} });`},
}
// s: the out-of-date read. Statements that leave it, or what it became, in `r`.
const passes = {
  let: (s, v) => `let r: ${v.type} = ${v.other}; r = ${s};`,
  inferred: (s, v) => v.from === "null" ? `let r = null; r = ${s};` : v.name === "literal" ? `let r = wide<${v.type}>(${v.other}); r = ${s};` : `let r = ${v.other}; r = ${s};`,
  auto: s => `let r; r = ${s};`,
  "annotated let": (s, v) => `let r: ${v.type} = ${s};`,
  "annotated const": (s, v) => `const r: ${v.type} = ${s};`,
  chain: (s, v) => `let m: ${v.type} = ${v.other}, n: ${v.type} = ${v.other}, r: ${v.type} = ${v.other}; m = ${s}; n = m; r = n;`,
  "back edge": (s, v) => `let m: ${v.type} = ${v.other}, r: ${v.type} = ${v.other}; for (let i = 0; i < 2; i++) { r = m; m = ${s} }`,
  "?:": (s, v) => `let r: ${v.type} = ${v.other}; r = yes() ? ${s} : ${v.other};`,
  "??": (s, v) => `let r: ${v.type} = ${v.other}; r = ${s} ?? ${v.other};`,
  "||": (s, v) => `let r: ${v.type} = ${v.other}; r = ${s} || ${v.other};`,
  "&&": (s, v) => `let r: ${v.type} = ${v.other}; r = obj() && ${s};`,
  "??=": (s, v) => `let r = maybe<${v.type}>(); r ??= ${s};`,
  "||=": (s, v) => `let r = wide<${v.type} | null>(null); r ||= ${s};`,
  "&&=": (s, v) => `let r = wide<${v.type} | boolean>(true); r &&= ${s};`,
  comma: (s, v) => `let r: ${v.type} = ${v.other}; r = (yes(), ${s});`,
  "of an assignment": (s, v) => `let m: ${v.type} = ${v.other}; const r: ${v.type} = (m = ${s});`,
  "!": s => `let r = true; r = !${s};`,
  "[] declared": s => `const [r] = [${s}];`,
  "{} declared": s => `const {k: r} = {k: ${s}};`,
  "[] assigned": (s, v) => `let r: ${v.type} = ${v.other}; [r] = [${s}];`,
  "{} assigned": (s, v) => `let r: ${v.type} = ${v.other}; ({k: r} = {k: ${s}});`,
  "shorthand": (s, v) => `let r: ${v.type} = ${v.other}; ({r} = {r: ${s}});`,
  nested: (s, v) => `let r: ${v.type} = ${v.other}; [{k: r}] = [{k: ${s}}];`,
  swap: (s, v) => `let m: ${v.type} = ${v.other}, r: ${v.type} = ${v.other}; m = ${s}; [m, r] = [r, m];`,
  "default": (s, v) => `let r: ${v.type} = ${v.other}; [r = ${s}] = [] as (${v.type})[];`,
  "for of": (s, v) => `let r: ${v.type} = ${v.other}; for (r of [${s}]) {}`,
  "for const of": (s, v) => `let r: ${v.type} = ${v.other}; for (const e of [${s}]) r = e;`,
  "a call's result": (s, v) => `const get = (): ${v.type} => ${s} as ${v.type}; let r: ${v.type} = ${v.other}; r = get();`,
  "captured after": (s, v) => `let r: ${v.type} = ${v.other}; r = ${s}; call(() => {});`,
}
// Taken out of the object the field is in.
const taken = {
  "{f} declared": () => `const {f: r} = b;`,
  "{f} annotated": v => `const {f: r}: Box<${v.type}> = b;`,
  "{f} default": v => `const {f: r = ${v.other}} = b;`,
  "{f} assigned": v => `let r: ${v.type} = ${v.other}; ({f: r} = b);`,
  "{f} auto": () => `let r; ({f: r} = b);`,
}
// What the program then does with r.
const probe = `const seen: unknown[] = [r, r ?? "nullish", r || "falsy", typeof r, r == null]; if (r) seen.push("truthy", r); else seen.push("falsy", r); const c = r; seen.push(c, c || "falsy", {r}, {c: r}); return seen`

for (const [origin, o] of Object.entries(origins)) it(`an out-of-date read stays wide where it is assigned on: ${origin}`, t => {
  const lines = []
  let n = 0
  const add = (name, v, body, params = "", args = "") => lines.push(`function f${++n}(${params}): unknown { ${o.decl(v)} ${body} }`, `line(${JSON.stringify(name)}, () => f${n}(${args}))`)
  for (const v of passed) {
    for (const [name, pass] of Object.entries(passes)) add(`${v.name} ${name}`, v, `${pass(o.read, v)} ${probe}`)
    add(`${v.name} parameter`, v, `r = ${o.read}; ${probe}`, `r: ${v.type}`, v.other)
    if (origin === "field") for (const [name, pass] of Object.entries(taken)) add(`${v.name} ${name}`, v, `${pass(v)} ${probe}`)
    const g = `g${++n}`
    lines.push(`let ${g}: ${v.type} = ${v.other}`)
    add(`${v.name} module`, v, `${g} = ${o.read}; const r = ${g}; ${probe}`)
  }
  return same(t, `export {}
class Box<T> { f: T; constructor(f: T) { this.f = f } w(f: T) { this.f = f } }
function call(fn: () => void) { fn() }
function wide<T>(x: T): T { return x }
function maybe<T>(x: T | null = null): T | null { return x }
function yes(): boolean { return true }
function obj(): object { return {} }
function line(name: string, f: () => unknown) {
  let r: string
  try { r = JSON.stringify(f(), (_, x) => x === undefined ? "undefined" : x) } catch (e) { r = "threw " + String(e) }
  console.log(name + ": " + r)
}
${lines.join("\n")}
`)
})

}) // describe
