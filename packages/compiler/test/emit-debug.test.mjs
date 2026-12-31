// Frame-pointer attributes ("non-leaf" in release, "all" in dev),
// compile-time DWARF line tables with 1-based UTF-16 code unit columns (m5-debug.ts),
// and utf8OffsetToUtf16LineCol across ASCII, CJK (3B BMP = 1 unit), and non-BMP emoji (4B = 2 units).
import { checkoutAbi } from "./support/rt-table.mjs";
import assert from "node:assert/strict";
import { it } from "node:test";
import { lowerProgramDev } from "../src/mir/pipeline/dev-pipeline.ts";
import { devModuleUnit, emitDevUnits, rtBindingsOf } from "../src/driver/pipeline.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { framePointerAttrs, UnitBuilder } from "../src/emit/ir/m5-unit.ts";
import { DebugInfo } from "../src/emit/debug/m5-debug.ts";
import { MirBody } from "../src/mir/ir/body.ts";
import { sym } from "../src/emit/ir/m5-mangle.ts";
import { computeLineStartsUtf8, utf8OffsetToUtf16LineCol } from "../src/fe/diag.ts";
import { findLibLlvm, openLlvm } from "../../host-node/src/libllvm.mjs";
import { compileSource } from "./support/front-end.mjs";

const SOURCE = "export function add(a: number, b: number): number { return a + b; }\nconsole.log(add(1, 2));\n";

const UTF16_SOURCE = [
  "export function thrower(n: number): number {",                         // 1
  '  const 名前 = "😀"; if (n > 0) throw new Error("bad " + 名前);',      // 2
  "  return n;",                                                          // 3
  "}",                                                                    // 4
  "class Box {",                                                          // 5
  "  run(n: number): number {",                                           // 6
  '    const 絵文字 = "🚀漢字"; return thrower(n) + 絵文字.length;',       // 7
  "  }",                                                                  // 8
  "}",                                                                    // 9
  'const 入口 = "🎉"; console.log(new Box().run(0), 入口);',              // 10
].join("\n");

async function unitsOf(framePointers, release = false) {
  const fe = await compileSource(SOURCE, { stdClosure: true });
  return emitDevUnits(
    fe,
    { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi, framePointers },
    ...(release ? [releaseLowering()] : []),
  );
}

it("a frame-pointer unit writes #0 before the debug scope", () => {
  assert.equal(framePointerAttrs(true), 'attributes #0 = { "frame-pointer"="non-leaf" }');
  assert.equal(framePointerAttrs(false), 'attributes #0 = { "frame-pointer"="all" }');
  const head = (framePointers, header) => new UnitBuilder("u", undefined, { framePointers }).define("f", { ret: "i32", params: [], ...header }, "  ret i32 0\n}").split("\n")[0];
  assert.equal(head(true, {}), "define i32 @\"f\"() #0 {");
  assert.equal(head(true, { attrs: " cold", scope: 10 }), "define i32 @\"f\"() cold #0 !dbg !10 {");
  assert.equal(head(false, { scope: 10 }), "define i32 @\"f\"() !dbg !10 {");
});

it("utf8OffsetToUtf16LineCol counts BMP/CJK as 1 unit and non-BMP surrogate pairs as 2 units", () => {
  const text = 'let a = 1;\nconst 名前 = f("😀", x);\n';
  const bytes = Buffer.from(text, "utf8");
  const lineStarts = computeLineStartsUtf8(bytes);
  const fOff = bytes.indexOf(Buffer.from('f("', "utf8"));
  const xOff = bytes.indexOf(Buffer.from("x)", "utf8"));
  const aOff = bytes.indexOf(Buffer.from("a = 1", "utf8"));
  // Line 2: a constant with a two-character Japanese name = f(<emoji>, x)
  // `f` is UTF-8 byte col 16, UTF-16 col 12; `x` is UTF-8 byte col 26, code-point col 19, UTF-16 col 20.
  assert.deepEqual(utf8OffsetToUtf16LineCol(lineStarts, bytes, aOff), { line: 1, col: 5 });
  assert.deepEqual(utf8OffsetToUtf16LineCol(lineStarts, bytes, fOff), { line: 2, col: 12 });
  assert.deepEqual(utf8OffsetToUtf16LineCol(lineStarts, bytes, xOff), { line: 2, col: 20 });
  // Without source bytes, falls back to 1-based byte column.
  assert.deepEqual(utf8OffsetToUtf16LineCol(lineStarts, undefined, fOff), { line: 2, col: 16 });
  assert.deepEqual(utf8OffsetToUtf16LineCol(lineStarts, undefined, xOff), { line: 2, col: 26 });
});

it("without framePointers the unit emits no frame-pointer attributes or debug metadata", async () => {
  const units = await unitsOf(false, false);
  for (const u of units) assert.doesNotMatch(u.llText, /frame-pointer|!dbg|DICompileUnit/);
});

it("release keeps frames only in non-leaf functions; dev in all of them", async () => {
  const frameAttrs = (units) => new Set(units.flatMap((u) => [...u.llText.matchAll(/"frame-pointer"="([a-z-]+)"/g)].map((m) => m[1])));
  assert.deepEqual([...frameAttrs(await unitsOf(true, true))], ["non-leaf"]);
  assert.deepEqual([...frameAttrs(await unitsOf(true, false))], ["all"]);
});

it("AD71-20: lineTables emits DWARF 5 with compile-time 1-based UTF-16 columns on CJK and non-BMP lines", async () => {
  const fe = await compileSource(UTF16_SOURCE, { stdClosure: true });
  const units = emitDevUnits(fe, { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi, lineTables: true });
  const main = units.find((u) => u.name === sym.moduleUnit("demo:main.ts"));
  assert.ok(main);
  const ll = main.llText;
  assert.match(ll, /DICompileUnit\(language: DW_LANG_C11, file: !\d+, producer: "lith", isOptimized: true, runtimeVersion: 0, emissionKind: FullDebug\)/);
  assert.match(ll, /!DIFile\(filename: "main\.ts", directory: "demo"\)/);
  assert.match(ll, /Dwarf Version", i32 5/);
  assert.match(ll, /DISubprogram\(name: "thrower", linkageName: "lithfn_[0-9a-f]+/);
  assert.match(ll, /DISubprogram\(name: "Box\.run"/);
  assert.match(ll, /DISubprogram\(name: "<init>"/);

  const lines = UTF16_SOURCE.split("\n");
  const wantLine2Col = lines[1].indexOf("new Error") + 1; // UTF-16 col 37 (byte col 43, code-point col 36)
  const wantLine7Col = lines[6].indexOf("thrower(n)") + 1; // UTF-16 col 32 (byte col 44, code-point col 31)
  assert.equal(wantLine2Col, 37);
  assert.equal(wantLine7Col, 32);
  assert.match(ll, new RegExp(`!DILocation\\(line: 2, column: ${wantLine2Col}, scope: !\\d+\\)`), ll);
  assert.match(ll, new RegExp(`!DILocation\\(line: 7, column: ${wantLine7Col}, scope: !\\d+\\)`), ll);
  // Byte columns (43 on line 2, 44 on line 7) must NOT appear as the throw/call location.
  assert.doesNotMatch(ll, /!DILocation\(line: 2, column: 43, scope: !\d+\)/);
  assert.doesNotMatch(ll, /!DILocation\(line: 7, column: 44, scope: !\d+\)/);

  // Direct calls inside functions with a subprogram carry !dbg
  let calls = 0;
  for (const fn of ll.split("\ndefine ").slice(1)) {
    if (!/^[^\n]*!dbg !\d+ \{/.test(fn)) continue;
    const body = fn.slice(0, fn.indexOf("\n}"));
    for (const c of body.split("\n").filter((l) => /^\s+(%\S+ = )?call .*@"lithfn_/.test(l))) {
      calls++;
      assert.match(c, /, !dbg !\d+$/, c);
    }
  }
  assert.ok(calls > 0);

  // LLVM verifies the emitted IR cleanly
  const llvm = openLlvm(findLibLlvm());
  try {
    const mod = llvm.parse(Buffer.from(ll), "main.ll");
    try { mod.verify(); } finally { mod.dispose(); }
  } finally { llvm.close(); }
});

it("inspect with line tables describes physical arguments, EH slots and live bindings", async () => {
  const fe = await compileSource([
    "function probe(n: number) {",
    "  const boxed: unknown = n < 0 ? 0 : undefined;",
    "  console.log(boxed);",
    "  let x = n;",
    "  try { x = n + 1; if (n < 0) throw new Error('negative'); }",
    "  catch { x++; }",
    "  return x;",
    "}",
    "console.log(probe(42));",
  ].join("\n"), { stdClosure: true });
  const emit = (inspect, lineTables, lower = lowerProgramDev) => emitDevUnits(fe, {
    layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi, hot: true, lineTables, inspect,
  }, lower, undefined, false).find(u => u.name === sym.moduleUnit("demo:main.ts")).llText;
  let base;
  assert.doesNotMatch(emit(false, true, (view, modules) => {
    base = view;
    return lowerProgramDev(view, modules);
  }), /DILocalVariable|DICompositeType|#dbg_/);
  assert.doesNotMatch(emit(true, false), /DICompileUnit|DILocalVariable|#dbg_/);
  const ll = emit(true, true);
  assert.doesNotMatch(ll, /!undefined/);
  assert.match(ll, /DW_TAG_structure_type, name: "\{ double, i1 \}", size: 128/);
  assert.match(ll, /DW_TAG_member, name: "failed", .*size: 8, offset: 64/);
  assert.match(ll, /DILocalVariable\(name: "a0", arg: 2,/);
  assert.match(ll, /#dbg_value\(\w+ %a0, !\d+, !DIExpression\(\), !\d+\)/);
  assert.match(ll, /#dbg_declare\(ptr %ls0, !\d+, !DIExpression\(\), !\d+\)/);
  const binding = ll.match(/!(\d+) = distinct !DILocalVariable\(name: "x",/);
  assert.ok(binding);
  assert.ok(ll.includes(`#dbg_value(i64 poison, !${binding[1]},`));
  assert.match(ll, new RegExp(`#dbg_value\\(i64 %\\w+, !${binding[1]},`));
  for (const name of ["Value", "ObjectHeader", "ArrayObject", "StringHeader", "SlotObject"]) {
    assert.ok(ll.includes(`!DICompositeType(tag: DW_TAG_structure_type, name: "${name}"`));
  }
  assert.match(ll, /DW_TAG_member, name: "data", .*size: 64, offset: 128/);
  // Reuse the non-inspect program view and re-emit only the user module with -g.
  const arm = devModuleUnit({
    ...fe, view: { ...base, debugInfo: true }, rt: rtBindingsOf({ abi: checkoutAbi, pointerWidth: 32 }),
    lineTables: true, hot: true,
  }, "demo:main.ts").llText;
  const boxed = arm.match(/!(\d+) = distinct !DILocalVariable\(name: "boxed",/)?.[1];
  assert.ok(boxed);
  assert.match(arm.split("\n").find(line => line.includes(`, !${boxed}, !DIExpression`)), /#dbg_value\(i32 %/);
  const llvm = openLlvm(findLibLlvm());
  try {
    const mod = llvm.parse(Buffer.from(ll), "inspect.ll");
    try { mod.verify(); } finally { mod.dispose(); }
  } finally { llvm.close(); }
});

it("-g tracks SSA definitions and join parameters without inspector polls", async () => {
  const fe = await compileSource([
    "export function probe(n: number) {",
    "  let subtotal = n + 7;",
    "  if (n < 0) subtotal = n - 3;",
    "  console.log(subtotal);",
    "  return subtotal;",
    "}",
    "console.log(probe(42));",
  ].join("\n"), { stdClosure: true });
  const options = { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi, lineTables: true };
  const main = units => units.find(u => u.name === sym.moduleUnit("demo:main.ts")).llText;
  assert.doesNotMatch(main(emitDevUnits(fe, options, releaseLowering())), /DILocalVariable|#dbg_/);
  const ll = main(emitDevUnits(fe, { ...options, debugInfo: true }));
  assert.doesNotMatch(ll, /lith_inspect_poll|dbg\.roots/);
  assert.match(ll, /DILocalVariable\(name: "n", arg: 2,/);
  const id = ll.match(/!(\d+) = distinct !DILocalVariable\(name: "subtotal",/)?.[1];
  assert.ok(id);
  const values = [...ll.matchAll(new RegExp(`#dbg_value\\(double (%v\\d+), !${id},`, "g"))];
  assert.ok(values.length >= 3);
  assert.ok(values.some(m => ll.includes(`${m[1]} = phi double`)));
  const llvm = openLlvm(findLibLlvm());
  try {
    const mod = llvm.parse(Buffer.from(ll), "ssa.ll");
    try { mod.verify(); } finally { mod.dispose(); }
  } finally { llvm.close(); }
});

it("optimized -g keeps aliases and separate lexical scopes at two inline sites", async () => {
  const fe = await compileSource(`import { adjust } from "./scale.js";
function twice(input: number) {
  const scaled = input * 2;
  return scaled;
}
export function pair(seed: number) {
  const first = twice(seed);
  const second = twice(seed + 1);
  const alias = first;
  return adjust(alias) + second;
}
console.log(pair(5));`, { stdClosure: true }, { "scale.ts": `export function adjust(n: number) {
  const adjusted = n + 1;
  return adjusted;
}` });
  const units = emitDevUnits(fe, { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi, lineTables: true, debugInfo: true }, releaseLowering());
  const ll = units.find(u => u.name === sym.moduleUnit("demo:main.ts")).llText;
  assert.doesNotMatch(ll, /lith_inspect_poll/);
  // A variable of a copied function is in the scope of that function, and each copy has its own call
  const scopeOf = (name) => new Set([...ll.matchAll(new RegExp(`!(\\d+) = distinct !DISubprogram\\(name: "${name}",`, "g"))].map(m => m[1]));
  const vars = [...ll.matchAll(/!(\d+) = distinct !DILocalVariable\(name: "scaled", scope: !(\d+), file: !\d+, line: 3,/g)];
  const twice = new Set(vars.filter(m => scopeOf("twice").has(m[2])).map(m => m[1]));
  const calls = new Map([...ll.matchAll(/!(\d+) = !DILocation\(line: \d+, column: \d+, scope: !(\d+), inlinedAt: !(\d+)\)/g)].map(m => [m[1], { scope: m[2], call: m[3] }]));
  const copies = [...ll.matchAll(/#dbg_value\([^!]*!(\d+), !DIExpression\(\), !(\d+)\)/g)].filter(m => twice.has(m[1]) && calls.has(m[2])).map(m => calls.get(m[2]));
  assert.ok(new Set(copies.map(c => c.call)).size >= 2 && copies.every(c => scopeOf("twice").has(c.scope)), JSON.stringify(copies));
  const file = ll.match(/!(\d+) = !DIFile\(filename: "scale.ts"/);
  const adjusted = ll.match(/DILocalVariable\(name: "adjusted", scope: !(\d+), file: !(\d+), line: 2,/);
  assert.ok(file && adjusted?.[2] === file[1] && scopeOf("adjust").has(adjusted[1]));
  for (const name of ["alias", "first", "second"]) assert.ok(ll.includes(`DILocalVariable(name: "${name}",`), name);
  const llvm = openLlvm(findLibLlvm());
  try {
    const mod = llvm.parse(Buffer.from(ll), "inline.ll");
    try { mod.verify(); } finally { mod.dispose(); }
  } finally { llvm.close(); }
});

it("ends a line where TypeScript does: LF, CRLF, CR, U+2028 and U+2029", () => {
  const lines = ["const 汉 = 1;\n", "a\r\n", "b\r", "c\u2028", "\u{1f600}\u2029", "\r", "\n\r".slice(0, 1), "\u2027 \u202a"];
  let at = 0;
  const want = lines.slice(0, -1).map((l) => (at += Buffer.byteLength(l)));
  // a CR before an LF is one line break
  assert.deepEqual([...computeLineStartsUtf8(Buffer.from(lines.join("")))], [0, ...want.filter((_, i) => i !== 5)]);
});

it("keeps line information when a UTF-16 column exceeds LLVM's 16-bit field", () => {
  const bytes = Buffer.from("\n" + "x".repeat(65534) + "ab");
  const starts = computeLineStartsUtf8(bytes);
  const debug = new DebugInfo("app:long.ts", starts, bytes);
  debug.location(42, 65535);
  debug.location(42, 65536);
  const body = new MirBody();
  const copy = body.addInlinedSite(65536, { defKey: "app:inline.ts#f", module: { moduleKey: "app:inline.ts", lineStarts: starts }, site: 65535 });
  debug.placeOf(42, body, copy);
  assert.match(debug.text(), /!DILocation\(line: 2, column: 65535,/);
  assert.match(debug.text(), /!DILocation\(line: 2, column: 0,/);
  assert.match(debug.text(), /!DILocation\(line: 2, column: 0, scope: !\d+, inlinedAt: !\d+\)/);
});
