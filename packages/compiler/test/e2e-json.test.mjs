import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildProgram, runProgram } from "./support/build-program.mjs";
import { caseBinary } from "./support/case-binary.mjs";
import { createTypedMacroRunner } from "./support/typed-macro-runner.mjs";
import { compileSource } from "./support/front-end.mjs";
import { HK_CALL_DIRECT, HK_OBJECT_LIT } from "../src/hir/schema.ts";
import { LIT_STRING, MEM_OPTIONAL, TY_LIT, TY_STRING } from "../src/hir/types/types.ts";
import { makeLocalDefRef } from "../src/hir/tree/segment.ts";
// @typelith/db's sources use the repo's `./x.js` relative specifiers (the native compiler resolves them to `./x.ts`); in Node
// only the loader hook maps them, so the test installs it before it imports db (as packages/std/test/serde-*.test.mjs do).
import "../../host-node/src/ts-loader.mjs";
const { readExpr } = await import("../../db/src/generator/types.ts");

function fixture(t, src) {
  const dir = mkdtempSync(join(tmpdir(), "json-v2-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "main.ts");
  const exe = join(dir, "main");
  writeFileSync(file, src);
  return { file, exe, build: release =>
    buildProgram([file, "-o", exe, ...(release ? ["--release"] : [])]) };
}

// One dev and one release binary, a process per case (support/case-binary.mjs).
const programs = {
  tape: String.raw`
function check(s: string): void {
  try { console.log(JSON.stringify(JSON.parse<unknown>(s))); }
  catch (e) { console.log(JSON.stringify((e as Error).message)); }
}
export function run() {
  const row = '{"a":[true,1.23e-5,null,"漢😀","\\ud800","\\t"],"b":"abcdef0123456789"}';
  const text = "[\r\n" + (row + ",\r\n").repeat(4095) + row + "]";
  check(text);
  let seed = 73;
  const changes = ["", "[", "\\", "x", '"', "3", "\n", "\t", "é", "😀", "-", "e", " "];
  for (let i = 0; i < 512; i++) {
    seed = (seed * 48271) % 2147483647;
    const p = seed % text.length;
    const part = text.slice(0, p) + changes[i % changes.length]! + text.slice(p + 1);
    try {
      const parsed = JSON.parse<unknown>(part);
      const value = JSON.stringify(parsed);
      console.log(i, value.length, value.slice(p - 16, p + 16));
    } catch (e) { console.log(i, JSON.stringify((e as Error).message)); }
  }
  for (const s of ["", "t1", "tr-", "01", "[1,]", "true false", '"\\u1z"', '"\\漢"', '["😀",\r\n?]', '"\\ud800"']) check(s);
}
`,
  concrete: `
interface Box<T> { value: T }
interface Link { x: number; child?: Link }
type Tag = { kind: "a"; pair: [true, 2?] } | { kind: "b"; nums: number[] };
export function run() {
  try { JSON.parse<Box<number>>('{"value":"wrong"}'); console.log("accepted"); }
  catch (e) { console.log(e instanceof TypeError); }
  try { JSON.parse<Box<string>>('{"value":1}'); console.log("accepted"); }
  catch (e) { console.log(e instanceof TypeError); }
  for (const text of ['{"value":2}', '{"value":"two"}']) {
    try { console.log(JSON.parse<Box<number>>(text).value + 1); } catch (e) { console.log(e instanceof TypeError); }
    try { console.log(JSON.parse<Box<string>>(text).value.toUpperCase()); } catch (e) { console.log(e instanceof TypeError); }
  }
  for (const text of ['{"pair":[true],"kind":"a"}','{"kind":"a","pair":[true,2]}','{"kind":"b","nums":[1,2]}',
    '{"kind":"a","pair":[false]}','{"kind":"a","pair":[true,3]}','{"kind":"c","nums":[]}', '{"kind":"b","nums":["2"]}']) {
    try { console.log(JSON.stringify(JSON.parse<Tag>(text))); } catch (e) { console.log(e instanceof TypeError); }
  }
  for (const input of ['42', '["x","y"]', 'false', '["x"]']) {
    try { console.log(JSON.stringify(JSON.parse<number | [string, string]>(input))); }
    catch (e) { console.log(e instanceof TypeError); }
  }
  const link = JSON.parse<Link>('{"x":1,"child":{"x":2},"extra":3}');
  console.log(link.child!.x, Object.keys(link).join(","));
  const cycle = JSON.parse<Link>('{"x":1}', function (this: unknown, k, v) {
    if (k === "") (v as Link).child = v as Link;
    return v;
  });
  console.log(cycle.child === cycle);
}
`,
  dispatch: `
type Row = { hint?: "x"; tag: "a"; x: number } | { hint?: "y"; tag: "b"; y: number };
export function run() {
  console.log(JSON.stringify(JSON.parse<Row>('{"tag":"b","y":2}')));
  console.log(JSON.parse<"a" | "b">('"b"'));
  console.log(JSON.parse<"ok" | string>('"other"'));
  try { JSON.parse<"a" | "b">('"c"'); } catch (e) { console.log(e instanceof TypeError); }
}
`,
};
const binaries = [caseBinary(programs), caseBinary(programs, { args: ["--release"] })];

test("Tape and writer agree with Node on large documents, mutations and UTF-16 diagnostics", () => {
  const ref = binaries[0].node("tape");
  assert.equal(ref.split("\n").length, 524);
  for (const binary of binaries) {
    const out = binary.run("tape");
    if (out !== ref) {
      const lines = ref.split("\n");
      const actual = out.split("\n");
      const i = lines.findIndex((line, i) => actual[i] !== line);
      assert.fail(`line ${i}: ${actual[i]?.slice(0, 200)} vs ${lines[i]?.slice(0, 200)}`);
    }
  }
});

test("concrete reader accepts valid inputs and rejects single-field mutations", () => {
  for (const binary of binaries) {
    assert.deepEqual(binary.run("concrete").trim().split("\n"), [
      "true", "true", "3", "true", "true", "TWO", '{"kind":"a","pair":[true]}', '{"kind":"a","pair":[true,2]}',
      '{"kind":"b","nums":[1,2]}', "true", "true", "true", "true", "42", '["x","y"]', "true", "true", "2 x,child,extra", "true",
    ]);
  }
});

for (const target of ["{ f: () => number }", "new () => object", "C"]) {
  test("model boundary rejects " + target, async () => {
    await assert.rejects(compileSource(`class C { x = 1; }\nconsole.log(JSON.parse<${target}>('{}'));`, { stdClosure: true }), /TSS0016.*JSON reader/);
  });
}

test("T2 interns one direct reader per instantiated type and leaves revivers dynamic", async () => {
  const fe = await compileSource(`
    import type { Box } from "./box.js";
    export function read(s: string) {
      console.log(JSON.parse<Box<number>>(s), JSON.parse<Box<number>>(s), JSON.parse<Box<string>>(s));
      console.log(JSON.parse<Box<number>>(s, (k, v) => v), JSON.parse<unknown>(s));
    }
    read('{"value":1}');
  `, { stdClosure: true }, { "box.ts": "export interface Box<T> { value: T }" });
  const seg = fe.hirModules.get("demo:main.ts");
  assert.ok(seg);
  const uses = new Map();
  for (let i = 0; i < seg.declCount; i++) {
    const decl = seg.getDecl(i);
    if (/^__fromJson\$[0-9a-f]{16}$/.test(decl.name)) {
      assert.ok(decl.bodyNode > 0);
      uses.set(makeLocalDefRef(i), 0);
    }
  }
  let literals = 0;
  for (let i = 1; i < seg.nodeCount; i++) {
    if (seg.kindOf(i) === HK_OBJECT_LIT) literals++;
    if (seg.kindOf(i) !== HK_CALL_DIRECT) continue;
    const ref = seg.slotA(i);
    if (uses.has(ref)) uses.set(ref, uses.get(ref) + 1);
  }
  assert.deepEqual([...uses.values()].sort(), [1, 2]);
  assert.equal(literals, 2);
});

test("postMessage preserves reordered static JSON slots and genuine extra keys", t => {
  const { file, exe, build } = fixture(t, `
import { Worker } from "lith:worker";
const w = new Worker(new URL("./worker.ts", import.meta.url));
w.on("message", (value: unknown) => console.log(JSON.stringify(value)));
`);
  writeFileSync(join(file, "../worker.ts"), `
import { parentPort } from "lith:worker";
parentPort!.postMessage(JSON.parse<{a:number;b:number}>('{"b":2,"a":1}'));
parentPort!.postMessage(JSON.parse<{a:number;b:number}>('{"extra":3,"b":2,"a":0,"a":1}'));
`);
  for (const release of [false, true]) {
    build(release);
    assert.deepEqual(runProgram(exe, [], { timeout: 120000 }).trim().split("\n"), ['{"a":1,"b":2}', '{"a":1,"b":2,"extra":3}']);
  }
});

for (const target of [
  "number[] | string[]", "[number] | [string, string]",
  '{ kind?: "a"; x: number } | { kind: "b"; y: number }',
  '{ kind: "a"; x: number } | { kind?: "b"; y: number }',
  '{ kind: "a"; x: number } | { kind: "a"; y: number }',
]) {
  test("reject ambiguous JSON reader " + target, async () => {
    await assert.rejects(compileSource(`console.log(JSON.parse<${target}>('["hi"]'));`, { stdClosure: true }), /TSS0016.*JSON reader: (ambiguous union|object union needs a required discriminant)/);
  });
}

test("dispatch by distinct literals or a second required key and handle normalized string", () => {
  for (const binary of binaries) {
    assert.equal(binary.run("dispatch").trim(), '{"tag":"b","y":2}\nb\nother\ntrue');
  }
});

function assertStaticRow(fe) {
  const seg = fe.hirModules.get("demo:main.ts");
  const roots = new Set();
  for (let i = 0; i < seg.declCount; i++) {
    if (seg.getDecl(i).name.startsWith("__fromJson$")) roots.add(makeLocalDefRef(i));
  }
  let calls = 0, objects = 0;
  for (let i = 1; i < seg.nodeCount; i++) {
    if (seg.kindOf(i) === HK_CALL_DIRECT && roots.has(seg.slotA(i))) calls++;
    if (seg.kindOf(i) === HK_OBJECT_LIT) objects++;
  }
  assert.deepEqual([roots.size, calls, objects], [1, 1, 1]);
}

test("@typelith/db generated JSON column uses a static Row reader", async () => {
  const expr = readExpr({ reader: "json", ts: "Row", cast: null }, false, 0);
  assertStaticRow(await compileSource(`
    interface Row { a: number; b: number }
    export function decode(r: { text(i: number): string }): Row { return ${expr}; }
  `, { stdClosure: true }));
});

test("a typed macro can synthesize a static Row reader", async () => {
  const macros = createTypedMacroRunner({
    "demo:main.ts#decode": ({ reader, editor, site }) => {
      const [parse] = reader.readCallArgs(site);
      // Drop the explicit undefined reviver, producing a new one-argument typed parse.
      const [text] = reader.readCallArgs(parse);
      editor.replaceSiteWith(editor.call(reader.typeOf(parse), reader.readCallee(parse), [text], reader.readCallTypeArgs(parse)));
    },
  });
  assertStaticRow(await compileSource(`
    interface Row { a: number; b: number }
    function decode(value: Row): Row { return value; }
    export function query(text: string) { return decode(JSON.parse<Row>(text, undefined)); }
  `, { stdClosure: true, macroRegistry: macros.registeredMacros(), macros }));
});

// the checker widens "ok" | string and can add undefined to optional member types.
// Exercise the unsimplified TIR that a macro can construct directly.
for (const optional of [true, false]) {
  test("reject unsimplified " + (optional ? "optional literal tag" : "literal and string union"), async () => {
    const macros = createTypedMacroRunner({
      "demo:main.ts#decode": ({ reader, editor, site }) => {
        const [parse] = reader.readCallArgs(site);
        const lit = value => editor.internType({ tag: TY_LIT, lit: { kind: LIT_STRING, value } });
        const row = (value, flags) => editor.internObjectType({ members: [{ name: "kind", type: lit(value), flags }] });
        const target = editor.internUnionType(optional
          ? [row("a", 0), row("b", MEM_OPTIONAL)]
          : [lit("ok"), editor.internPrimitiveType(TY_STRING)]);
        editor.replaceSiteWith(editor.call(target, reader.readCallee(parse), reader.readCallArgs(parse), [target]));
      },
    });
    await assert.rejects(compileSource(`
      function decode(x: unknown): unknown { return x; }
      export function query(text: string) { return decode(JSON.parse<unknown>(text)); }
    `, { stdClosure: true, macroRegistry: macros.registeredMacros(), macros }),
    optional ? /TSS0016.*required discriminant/ : /TSS0016.*multiple branches match JSON string/);
  });
}
