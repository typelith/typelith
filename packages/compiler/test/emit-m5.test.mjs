import { emitSupportUnit, reportPending } from "../src/emit/ir/m5-support.ts";
import { CodeGen } from "../src/emit/functions/m5-codegen.ts";
import { UnitBuilder } from "../src/emit/ir/m5-unit.ts";
import { REP_F64 } from "../src/mir/ir/ops.ts";
import { checkoutRtBindings } from "./support/rt-table.mjs";
import { programViewOf } from "../src/mir/ir/program-view.ts";
// m5-emit-ll unit tests: ABI lock (constants of m5-abi.gen.ts checked against lith-abi sources), manifest line parsing, unit determinism,
// numbering symbols appear only as symbols in module units, every unit passes LLVMVerifyModule (needs libLLVM, else "NOT RUN").

import { LAYOUT_HASH } from "../src/driver/toolchain/layout-hash.gen.ts";
import { checkoutAbi } from "./support/rt-table.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { hash16, sym, llGlobal } from "../src/emit/ir/m5-mangle.ts";
import * as abi from "../src/emit/ir/m5-abi.gen.ts";
import { BIG_BINARY_PRIMS } from "../src/hir/intrinsics/registry-defs.ts";
import { manifestLinkFlags, readLiblithManifest } from "../src/driver/project/prefix.ts";
import { linkArgs } from "../src/driver/toolchain/link.ts";
import { ar, elf, enc, macho } from "./support/archive-builder.mjs";
import { emitDevUnits } from "../src/driver/pipeline.ts";
import { lowerModuleMir1, lowerProgramDev } from "../src/mir/pipeline/dev-pipeline.ts";
import { printModule } from "../src/mir/ir/print.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { objectFieldSlot } from "../src/mir/ir/object-layout.ts";
import { findLibLlvm, openLlvm } from "../../host-node/src/libllvm.mjs";
import { FIXTURES, compileSource } from "./support/front-end.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ABI = resolve(HERE, "../../../crates/lith-abi/src");
const constants = readFileSync(join(ABI, "abi.gen.rs"), "utf8");
const constOf = (name) => {
  const m = new RegExp(`pub const ${name}: [A-Za-z0-9]+ = (?:[A-Za-z]+\\()?(0x[0-9a-f]+|\\d+)\\)?;`).exec(constants);
  assert.ok(m, `${name} is not in abi.gen.rs`);
  return BigInt(m[1]);
};
// entries of lith:internal:runtime called by std are emitted per AbiManifestV1 (the same file accompanies the liblith.a manifest line)
const FAKE_LAYOUT = { layoutHash: 0x0123456789abcdefn, layoutSymbol: "lith_layout_v0123456789abcdef", abi: checkoutAbi };
/** Unit of the user module (demo:main.ts); the dev chain always compiles with std, whose modules have their own units. */
const userUnit = (units) => units.find((u) => u.llText.includes('source_filename = "demo:main.ts"'));

describe("m5-abi: checked item by item against the lith-abi sources", () => {
  it("Value encoding, header flags and built-in type numbers", () => {
    for (const name of ["VAL_NULL", "VAL_UNDEFINED", "VAL_FALSE", "VAL_TRUE", "VAL_EXCEPTION", "VAL_HOLE", "HEAP_REF_MIN", "DOUBLE_OFFSET", "CANONICAL_NAN", "EXCEPTION_F64_BITS"]) {
      assert.equal(abi[name], constOf(name), name);
    }
    for (const name of ["BIGINT_OP_ADD", "BIGINT_OP_DIV", "BIGINT_OP_REM", "BIGINT_OP_POW", "BIGINT_OP_SAR", "BIGINT_OP_NEG", "BIGINT_OP_NOT", "TYPE_BIGINT"]) {
      assert.equal(BigInt(abi[name]), constOf(name), name);
    }
    // operation number of big.<op> = BIGINT_OP_ADD + position in BIG_BINARY_PRIMS (m5-registry.ts)
    BIG_BINARY_PRIMS.forEach((op, k) => assert.equal(BigInt(abi.BIGINT_OP_ADD + k), constOf(`BIGINT_OP_${op.toUpperCase()}`), op));
    for (const name of ["TYPE_ASCII_STRING", "TYPE_UTF16_STRING", "TYPE_VALUE_ARRAY", "TYPE_NUMBER_ARRAY", "TYPE_CAPTURED_VALUE", "TYPE_CAPTURED_SCALAR", "TYPE_NATIVE_FUNCTION", "TYPE_FIRST_GENERATED", "TYPE_ID_MASK", "HF_READ_ONLY", "HF_STATIC", "IMMORTAL_COUNT", "MEMBER_METHOD", "MEMBER_GETTER", "MEMBER_SETTER"]) {
      assert.equal(BigInt(abi[name]), constOf(name), name);
    }
  });

  it("slot 0 of an object is ext, fields start at OBJECT_FIRST_FIELD (mir/ir/object-layout.ts matches abi.gen.rs)", () => {
    assert.equal(constOf("OBJECT_FIRST_FIELD"), constOf("OBJECT_EXT_SLOT") + 1n);
    assert.equal(BigInt(objectFieldSlot(0)), constOf("OBJECT_EXT_SLOT") + 1n);
    assert.equal(objectFieldSlot(3) - objectFieldSlot(0), 3);
  });

  it("liblith.a manifest line: takes the layout hash, guard symbol and AbiManifestV1", () => {
    const row = JSON.stringify({
      k: "runtime", triple: "x86_64-unknown-linux-gnu",
      layout: { layoutHash: LAYOUT_HASH[64], layoutSymbol: "lith_layout_v" + LAYOUT_HASH[64] },
      abi: checkoutAbi,
    });
    // manifest lines are in the manifest section of object members (archive.ts); bytes in other members are not read
    const bytes = ar([{ name: "junk", data: enc('garbage{"k":"x"}\n') }, { name: "rt.o", data: elf([{ name: ".lith_manifest", data: enc(`${row}\n`) }]) }]);
    const m = readLiblithManifest(bytes);
    assert.equal(m.layoutHash, BigInt("0x" + LAYOUT_HASH[64]));
    assert.equal(m.layoutSymbol, "lith_layout_v" + LAYOUT_HASH[64]);
    assert.throws(() => readLiblithManifest(ar([{ name: "x.o", data: elf([]) }])), /no runtime row/);
  });

  it("liblith.a manifest lines: entries, classes and link lines of native app modules (m5-native-app.ts)", () => {
    const row = JSON.stringify({
      k: "runtime", triple: "aarch64-apple-darwin",
      layout: { layoutHash: LAYOUT_HASH[64], layoutSymbol: "lith_layout_v" + LAYOUT_HASH[64] },
      abi: checkoutAbi,
    });
    const method = '{"k":"fn","m":"lith:internal:system","rt":1,"abi":"status-out","sym":"lithapp_lith_ChildExit_signal","name":"signal","params":[],"result":{"kind":"option","value":{"kind":"string"}},"class":"ChildExit","static":false,"constructor":false}';
    const fn = '{"k":"fn","m":"lith:internal:system","rt":1,"abi":"status-out","sym":"lithapp_lith_process_child_wait","name":"processChildWait","params":[{"name":"child","type":{"kind":"opaque"}}],"result":{"kind":"class","name":"ChildExit"}}';
    const old = '{"k":"fn","m":"crypto","sym":"crypto_digest","name":"digest","params":[],"result":{"kind":"void"}}';
    const childExit = '{"k":"class","m":"lith:internal:system","rt":1,"name":"ChildExit","size":40,"align":8,"dataOffset":16,"fields":[]}';
    const cls = '{"k":"class","m":"lith:internal:system","rt":1,"name":"FsDirent","size":48,"align":8,"dataOffset":16,"fields":[{"name":"isFile","type":{"kind":"bool"},"offset":16,"readonly":true}]}';
    const links = ['{"k":"link","os":"macos","framework":"CoreServices"}', '{"k":"link","os":"linux","lib":"rt"}', '{"k":"link","os":"macos","lib":"iconv"}'];
    // the same line twice in an archive (two objects carry it) counts once
    const bytes = ar([
      { name: "a.o", data: elf([{ name: ".lith_manifest", data: enc(`${row}\n${method}\n${fn}\n`) }]) },
      { name: "b.o", data: macho([{ seg: "__LITH", sect: "__manifest", data: enc(`${method}\n${old}\n${childExit}\n${cls}\n${links.join("\n")}\n`) }]) },
    ]);
    const m = readLiblithManifest(bytes);
    assert.deepEqual(m.nativeFns.map((f) => [f.symbol, f.className, f.paramKinds]).sort(), [
      ["lithapp_lith_ChildExit_signal", "ChildExit", []],
      ["lithapp_lith_process_child_wait", undefined, ["opaque"]],
    ]);
    assert.deepEqual(m.nativeClasses, [
      { module: "lith:internal:system", nativeModule: "lith:internal:system", name: "ChildExit", dataOffset: 16, fields: [] },
      { module: "lith:internal:system", nativeModule: "lith:internal:system", name: "FsDirent", dataOffset: 16, fields: [{ name: "isFile", kind: "bool", repr: undefined, offset: 16, readonly: true }] },
    ]);
    assert.deepEqual(manifestLinkFlags(m.links, "darwin"), ["-framework", "CoreServices", "-liconv"]);
    assert.deepEqual(manifestLinkFlags(m.links, "linux"), ["-lrt"]);
    const tc = { allocator: "a.o", liblith: "liblith.a", systemLibs: ["-framework", "CoreServices", "-lc++"] };
    assert.deepEqual(linkArgs(tc, ["x.o"], "prog", m.links, "darwin"), ["-fuse-ld=lld", "-Wl,-dead_strip", "x.o", "a.o", "liblith.a", "-o", "prog", "-framework", "CoreServices", "-lc++", "-liconv"]);
  });
});

describe("m5-emit-ll: units", () => {
  it("large numeric literals use bulk initialization in dev and release", async () => {
    const cg = new CodeGen(new UnitBuilder("cold", checkoutRtBindings()));
    cg.checkedResult("%pair", REP_F64);
    assert.match(cg.lines.join("\n"), /extractvalue \{ double, i1 \} %pair, 1\n +br i1 %\w+, label %exc, label %ok\.\d+, !prof !0/);
    const zero = Array(32).fill(0);
    const sparse = zero.with(9, "-0").with(31, 42);
    const dense = zero.map((_, i) => i);
    const out = await compileSource([zero, sparse, dense, Array(32).fill(7)].map((xs, i) =>
      `const a${i}: number[] = [${xs}]; a${i}.push(1); console.log(a${i}.join());`).join("\n"), { stdClosure: true });
    const view = programViewOf(out.program, out.std?.index.lang, out.hirModules);
    const mir = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
    const lengths = mir.funcs.flatMap(({ body }) =>
      body.blockOrder().flatMap(b => body.instsOf(b).map(i => body.literalLength(i)))).filter(Boolean);
    assert.deepEqual(lengths, [32, 32, 32, 32]);
    for (const lower of [lowerProgramDev, releaseLowering()]) {
      const ll = userUnit(emitDevUnits(out, FAKE_LAYOUT, lower)).llText;
      assert.equal(ll.match(/call void [^\n]*llvm\.memset/g)?.length, 2);
      assert.match(ll, /store double 0x8000000000000000/);
      assert.match(ll, /private unnamed_addr constant \[32 x double\]/);
      assert.match(ll, /call void [^\n]*llvm\.memcpy/);
      assert.match(ll, /call i32 [^\n]*lithrt_array_fill_number/);
    }
  });

  it("R8: checked function parameters call code directly; function-typed method reads retain the callability guard", async () => {
    const out = await compileSource(`
      export function trusted(f: (x: number) => number) { return f(1); }
      export function read(a: number[]) { const f = a['join']; return f.call(a, '|'); }
      console.log(trusted(x => x + 1), read([1, 2]));
    `, { stdClosure: true });
    for (const lowering of [lowerProgramDev, releaseLowering()]) {
      const mod = userUnit(emitDevUnits(out, FAKE_LAYOUT, lowering));
      const body = name => {
        // Dev with a hot archive emits lithfn_<h> as a musttail trampoline through lith_fslot (body lithfn_<h>$v0); without one, lithfn_<h> is the body.
        const impl = mod.llText.indexOf(` ${llGlobal(sym.fnImpl('demo:main.ts#' + name, 0))}(`);
        const start = impl >= 0 ? impl : mod.llText.indexOf(` ${llGlobal(sym.fn('demo:main.ts#' + name))}(`);
        assert.ok(start >= 0, name);
        return mod.llText.slice(start, mod.llText.indexOf('\n}', start));
      };
      assert.doesNotMatch(body('trusted'), /lith_cg_call/);
      assert.match(body('trusted'), /call i64 %t\d+\(ptr %iso, ptr/);
      assert.match(body('read'), /lith_cg_call/);
    }
  });

  it("projects short numeric code arrays directly and preserves checked closure dispatch", async () => {
    const out = await compileSource(`
      function check(x: unknown) { return x ? 1 : 0; }
      function encode(n: number) { return String.fromCharCode(n, 65537); }
      const calls = [encode, (x: number) => String.fromCharCode(x)];
      console.log(calls[0]!(-1.5), calls[1]!(65), check(calls[1]!(97)));
    `, { stdClosure: true });
    const units = emitDevUnits(out, FAKE_LAYOUT, releaseLowering(), undefined, true);
    const ll = userUnit(units).llText;
    assert.match(ll, /call ptr @lithrt_string_from_utf16\(.*i32 2, i32/);
    assert.doesNotMatch(ll, /call ptr @lithrt_string_from_codes/);
    const all = units.map(u => u.llText).join("\n");
    assert.match(all, /call zeroext i1 @lithrt_value_truthy\(i64 [^)]+\)/);
    assert.doesNotMatch(all, /call zeroext i1 @lithrt_value_truthy\(ptr/);
    const dispatch = units.find(u => u.name === "prog_dispatch").llText;
    const call = dispatch.match(/define hidden i64 @"lith_cg_call"[^]*?\n}/)?.[0];
    assert.ok(call);
    assert.match(call, /switch i32 %tid, label %miss/);
    assert.ok(call.includes(`i32 ${abi.TYPE_NATIVE_FUNCTION}, label %call`));
    assert.doesNotMatch(call, /lithrt_value_is_function/);
    assert.match(call, /call void @"lith_cg_raise"/);
  });

  it("two emissions of the same input are byte-identical; module units mention whole-program numbers only as symbols", async () => {
    const out = await compileSource(readFileSync(join(FIXTURES, "class.ts"), "utf8"), ({ stdClosure: true }));
    const a = emitDevUnits(out, FAKE_LAYOUT);
    const b = emitDevUnits(out, FAKE_LAYOUT);
    assert.deepEqual(a.map((u) => u.llText), b.map((u) => u.llText));
    const dispatch = a.find(u => u.name === "prog_dispatch").llText;
    const call = dispatch.match(/define hidden i64 @"lith_cg_call"[^]*?\n}/)?.[0];
    assert.ok(call);
    assert.ok(call.includes(`%heap = getelementptr inbounds i8, ptr %iso, i64 ${abi.OFF_ISOLATE_HEAP}\n`));
    const miss = call.match(/^miss:\n((?: +[^\n]+\n)+)/m)?.[1].trim().split(/\n +/);
    assert.ok(miss);
    const box = miss.indexOf("%self = ptrtoint ptr %p to i64");
    const check = miss.indexOf("%callable = call zeroext i1 @lithrt_value_is_function(ptr %heap, i64 %self)");
    assert.ok(box >= 0 && check > box);
    assert.equal(miss.at(-1), "br i1 %callable, label %call, label %nonobj");
    assert.doesNotMatch(a.map(u => u.llText).join("\n"), /lithrt_isolate_heap/);
    const mod = userUnit(a);
    assert.ok(mod);
    assert.match(mod.llText, /@"lith_tyid\.[0-9a-f]{16}" = external hidden global i32/);
    assert.match(mod.llText, new RegExp(`@"lith_slot\\.[0-9a-f]{16}\\.${hash16("count")}" = external hidden constant i32`));
    assert.doesNotMatch(mod.llText, /lithrt_slot_new\(ptr %heap, i32 2\d,/, "type numbers must not appear as immediates in module units");
    const kinds = mod.symbols.referencedNumberSymbols.map((r) => r.kind).sort();
    // pre / pre_end: the closure adapter entry of a method value checks this_val against the preorder range of the implementing class. No goff: `const c` is used only by module top-level code,
    // it is a local of <init> (topLevelOnlyGlobals of t6-closures) and takes no global slot
    assert.deepEqual([...new Set(kinds)], ["pre", "pre_end", "slot", "tyid"]);
    assert.deepEqual(Array.from(new Map(mod.symbols.dispatchTables.map(d => [d.symbol, [d.selector, d.argc]])).values()), [["tick", 0]]);
    const root = a.find((u) => u.name === "prog_root");
    const report = root.llText.match(/define void @lithprog_report[^}]+}/)[0];
    assert.match(report, /%message = select i1 %complete, ptr %line, ptr %text/);
    assert.match(report, /lithrt_console_log\(ptr %iso, i32 1, ptr %message\)/);
    assert.doesNotMatch(report, /lithrt_array_new/);
    assert.match(root.llText, /@lithprog_info = constant \{ i64, ptr, i32, i32, ptr, ptr \} \{ i64 81985529216486895, [^\n]+ptr @entry\.infos, ptr null \}/);
    assert.match(root.llText, /@"lith_layout_v0123456789abcdef" = external constant i8/);
  });

  it("emits an LLVM integer switch for named case constants", async () => {
    const out = await compileSource(`const A = 1, B = 2;
function f(x: number): number { switch (x) { case A: return 7; case B: return 9; default: return 0; } }
console.log(f(1));`, { stdClosure: true });
    assert.match(userUnit(emitDevUnits(out, FAKE_LAYOUT)).llText, /switch i32 [^\n]+\[\s*i32 1, label [^\n]+\s+i32 2, label/);
  });

  it("emits an LLVM switch for imported case constants in release", async () => {
    const out = await compileSource(`import { A, B } from "./keys.js";
export function f(k: number): number { switch(k) { case A: return 4; case B: return 5; default: return 6; } }`,
      { stdClosure: true }, { "keys.ts": "export const A = 1, B = 2;" });
    const ll = userUnit(emitDevUnits(out, FAKE_LAYOUT, releaseLowering(), undefined, true)).llText;
    assert.match(ll, /switch i32 [^\n]+\[\s*i32 1, label [^\n]+\s+i32 2, label/);
  });

  it("guards reference array storage and sends unexpected kinds to the generic getter", async () => {
    const fe = await compileSource(`
class Row { x = 1; }
export function read(rows: Row[], i: number) { return rows[i]!.x; }
console.log(read([new Row()], 0));`, { stdClosure: true });
    const ll = userUnit(emitDevUnits(fe, FAKE_LAYOUT, releaseLowering())).llText;
    assert.match(ll, new RegExp("icmp eq i32 %\\w+, " + abi.TYPE_VALUE_ARRAY + "\\b"));
    assert.match(ll, /call i64 @"?lith_cg_array_get/);
    assert.doesNotMatch(ll, /agetnum/);
  });

  it("uses the checked i64 loop index for array loads and stores, but validates arbitrary number indices", async () => {
    const out = await compileSource(`
export function bump(a: number[], key: number): number {
  for (let i = 0; i < a.length; i++) a[i] = a[i]! + 1;
  return a[key]!;
}
console.log(bump([1, 2], 0.5));`, { stdClosure: true });
    const ll = userUnit(emitDevUnits(out, FAKE_LAYOUT, releaseLowering())).llText;
    const loop = /icmp ult i64 (%v\d+), %t\d+/.exec(ll);
    assert.ok(loop);
    // The load and both stores (number and widened value storage) share the induction variable.
    const indices = [...ll.matchAll(/getelementptr inbounds i64, ptr %\w+, i64 (%\w+)/g)].map(m => m[1]);
    assert.equal(indices.filter(index => index === loop[1]).length, 3);
    const key = /(%t\d+) = freeze i32 .*\n\s+%t\d+ = uitofp i32 \1 to double\n\s+%t\d+ = fcmp oeq double/.exec(ll);
    assert.ok(key);
    assert.ok(ll.includes("icmp ult i32 " + key[1] + ","));
    // GEP sign-extends an i32 index. Preserve the checked uint32 value above 2^31.
    const wide = new RegExp("(%t\\d+) = zext i32 " + key[1] + " to i64\\b").exec(ll);
    assert.ok(wide);
    assert.match(ll, new RegExp("getelementptr inbounds i64, ptr %\\w+, i64 " + wide[1] + "\\b"));
    assert.match(ll, /call i64 @"?lith_cg_array_get/);
  });

  it("the hot path does not call the runtime: ToInt32, stack checks, array element access are inlined, typed array elements are read directly through bytes.*", async () => {
    const src = "export function f(a: Uint32Array, b: number[], x: number): number { b[0] = x; return (a[0]! ^ (x | 0)) + (x % 3) + b[1]!; }\nconsole.log(f(new Uint32Array(2), [1, 2], 5));\n";
    const out = await compileSource(src, ({ stdClosure: true }));
    const units = emitDevUnits(out, FAKE_LAYOUT);
    const mod = userUnit(units);
    assert.ok(mod);
    assert.doesNotMatch(mod.llText, /lith_cg_to_int32|lithrt_isolate_stack_check/);
    assert.match(mod.llText, /fcmp uge double .*9\.2233720368547758e18/);
    assert.match(mod.llText, /fptosi double .* to i64/);
    assert.match(mod.llText, /@"llvm\.frameaddress\.p0"\(i32 0\)/);
    // array elements: an integer index in range reads / writes element storage directly, others go to support units
    assert.match(mod.llText, /load i64, ptr %t\d+, align 8, !tbaa !7/);
    assert.match(mod.llText, /store i64 %t\d+, ptr %t\d+, align 8, !tbaa !7/);
    assert.doesNotMatch(mod.llText, /(?:load i32, ptr %t\d+|store i32 %t\d+, ptr %t\d+), align 4, !tbaa !7/);
    assert.match(mod.llText, /lith_cg_array_get/);
    // integer fast path of % and the fmod slow path
    assert.match(mod.llText, /srem i32/);
    assert.match(mod.llText, /frem double/);
    assert.match(mod.llText, /^!7 = !\{!6, !6, i64 0\}$/m);
    // typed arrays: find the unit implementing taGetU32; it reads byte storage directly by kind (with TBAA), no lithrt_bytes_get_* call
    const getU32 = sym.fn(out.std.index.lang.get("taGetU32").def);
    const buffer = units.find((u) => u.symbols.definedFunctions.includes(getU32));
    assert.ok(buffer);
    assert.match(buffer.llText, /load i32, ptr %t\d+, align 1, !tbaa !5/);
    assert.doesNotMatch(buffer.llText, /lithrt_bytes_get_(?:u8|i8|u16|i16|u32|i32|f32|f64)\(/);
  });

  it("one method adapter entry per implementation: inherited methods / accessors not overridden by a subclass are not emitted again, dispatch tables refer to the implementer's entry", async () => {
    const src = [
      "class Base { foo(): number { return 1; } bar(): number { return 2; } get v(): number { return 3; } }",
      "class Mid extends Base { override bar(): number { return 20; } }",
      "class Leaf extends Mid {}",
      "interface Fooable { foo(): number; bar(): number; readonly v: number; }",
      "const xs: Fooable[] = [new Base(), new Mid(), new Leaf()];",
      "for (const x of xs) console.log(x.foo(), x.bar(), x.v);",
    ].join("\n");
    const out = await compileSource(src, ({ stdClosure: true }));
    const units = emitDevUnits(out, FAKE_LAYOUT);
    const mod = userUnit(units);
    const defs = [...mod.llText.matchAll(/^define weak_odr hidden i64 @"(lith_mthunk\.[^"]+)"/gm)].map((m) => m[1]);
    // Base.foo, Base.bar, Base.get$v, Mid.bar: one per implementation
    assert.equal(defs.length, 4, defs.join(", "));
    assert.equal(new Set(defs).size, 4);
    const root = { llText: units.filter((u) => u.root).map((u) => u.llText).join("\n") };
    const all = new Set(units.flatMap((u) => [...u.llText.matchAll(/^define weak_odr hidden i64 @"(lith_mthunk\.[^"]+)"/gm)].map((m) => m[1])));
    const used = new Set([...root.llText.matchAll(/@"(lith_mthunk\.[^"]+)"/g)].map((m) => m[1]));
    for (const u of used) assert.ok(all.has(u), `a dispatch table references undefined ${u}`);
  });

  it("closure adapter entries and the indirect call of lith_cg_call follow ClosureEntryFn of lith-abi (iso, closure, this_val, args, argc)", async () => {
    const types = readFileSync(join(ABI, "types.rs"), "utf8");
    const m = /pub type ClosureEntryFn = unsafe extern "C" fn\(([^)]*)\) -> Value;/.exec(types);
    assert.ok(m, "types.rs has no ClosureEntryFn");
    const rust = m[1].split(",").map((x) => x.trim().split(":")[1].trim());
    assert.deepEqual(rust, ["*mut Isolate", "ObjectPtr<ClosureObject>", "Value", "*const Value", "u32"]);
    const want = "ptr, ptr, i64, ptr, i32";
    const out = await compileSource("const add = (a: number, b: number): number => a + b;\nconst f: (a: number, b: number) => number = add;\nconsole.log(f(1, 2));\n", ({ stdClosure: true }));
    const units = emitDevUnits(out, FAKE_LAYOUT);
    const all = units.map((u) => u.llText).join("\n");
    const heads = [...all.matchAll(/^define weak_odr hidden i64 @"lith_cthunk\.[^"]+"\(([^)]*)\)/gm)].map((x) => x[1].split(",").map((p) => p.trim().split(" ")[0]).join(", "));
    assert.ok(heads.length > 0);
    for (const h of heads) assert.equal(h, want);
    const call = /%r = call i64 %code\(([^)]*)\)/.exec(all);
    assert.ok(call, "the indirect call of lith_cg_call was not found");
    assert.equal(call[1].split(",").map((p) => p.trim().split(" ")[0]).join(", "), want);
  });

  it("inlines the std string and array predicates", async () => {
    const out = await compileSource("console.log(Array.isArray([1]));", { stdClosure: true });
    const units = emitDevUnits(out, FAKE_LAYOUT);
    for (const [file, predicate] of [["values/core.ts", "string"], ["collections/array.ts", "array"]]) {
      const unit = units.find((u) => u.llText.includes(`source_filename = "std:src/${file}"`));
      assert.ok(unit, file);
      assert.match(unit.llText, /tc\.obj/);
      assert.doesNotMatch(unit.llText, new RegExp(`call zeroext i1 @"?lithrt_value_is_${predicate}\\b`));
    }
  });

  it("lowers std array primitives to MIR and emits scalar/callable tests inline", async () => {
    const out = await compileSource("console.log([1, 2].reverse().sort((a, b) => a - b).slice(0).join(','));", { stdClosure: true });
    const mir = printModule(lowerModuleMir1(out.hirModules.get("std:src/collections/array.ts"), programViewOf(out.program)));
    for (const op of ["arr.get", "arr.set", "arr.len"]) assert.ok(mir.includes(op), op);
    const units = emitDevUnits(out, FAKE_LAYOUT);
    const array = units.find((u) => u.llText.includes('source_filename = "std:src/collections/array.ts"'));
    assert.ok(array);
    assert.match(array.llText, /agetjoin/);
    assert.match(array.llText, /asetjoin/);
    for (const unit of units) {
      assert.doesNotMatch(unit.llText, /call (?:zeroext )?i1 @"?lithrt_value_is_(?:number|boolean|null|undefined)\b/);
    }
    const core = units.find((u) => u.llText.includes('source_filename = "std:src/values/core.ts"'));
    assert.ok(core);
    assert.doesNotMatch(core.llText, /call zeroext i1 @"?lithrt_value_is_function\b/);
    assert.match(core.llText, /icmp eq i32 .*?, 16777214/);
    assert.equal(abi.OFF_STRING_LENGTH, 8);
    assert.doesNotMatch(core.llText, /call i32 @"?lithrt_string_length\b/);
  });

  it("block layout order carries no meaning: with shuffled layout (except the entry) the emitted IR is byte-identical and passes LLVMVerifyModule (dev and release)", async () => {
    const scramble = (lower) => (view, hir) => {
      const mods = lower(view, hir);
      let moved = 0;
      for (const m of mods) for (const inst of m.instances) {
        const body = inst.func.body;
        const order = body.blockOrder();
        if (order.length < 3) continue;
        body.relayout([order[0], ...order.slice(1).reverse()]);
        moved++;
      }
      assert.ok(moved > 0, "no function to shuffle");
      return mods;
    };
    const src = "export function f(n: number, xs: number[]): number {\n  let s = 0;\n  for (let i = 0; i < n; i++) { if (i % 2 === 0) s += xs[i % 3]!; else s -= 1; }\n  return s > 10 ? s : -s;\n}\nfunction g(a: number, b: number): number { return a > b ? a - b : b - a; }\nconsole.log(f(5, [1, 2, 3]), g(1, 2));\n";
    const out = await compileSource(src, ({ stdClosure: true }));
    const llvm = openLlvm(findLibLlvm());
    try {
      for (const [name, lower] of [["dev", lowerProgramDev], ["release", releaseLowering()]]) {
        const closedWorld = name === "release";
        const plain = emitDevUnits(out, FAKE_LAYOUT, lower, undefined, closedWorld);
        const shuffled = emitDevUnits(out, FAKE_LAYOUT, scramble(lower), undefined, closedWorld);
        assert.deepEqual(shuffled.map((u) => u.llText), plain.map((u) => u.llText), name);
        for (const unit of shuffled) {
          const m = llvm.parse(new TextEncoder().encode(unit.llText), unit.name);
          try { m.verify(); } finally { m.dispose(); }
        }
      }
    } finally {
      llvm.close();
    }
  });
});

it("release numbering emits immediates for fields, globals, classes, shapes and closures", async () => {
  const out = await compileSource(`
    class A { x = 1; }
    let g = 2;
    function make(x: number) { return () => x + g; }
    const a = new A();
    const shape = { y: 3 };
    console.log(a.x + shape.y + make(g)(), a instanceof A);
  `, { stdClosure: true });
  const dev = emitDevUnits(out, FAKE_LAYOUT);
  assert.match(userUnit(dev).llText, /load i32, ptr @"?lith_(slot|goff|tyid)/);
  const release = emitDevUnits(out, FAKE_LAYOUT, releaseLowering());
  for (const unit of release) assert.doesNotMatch(unit.llText, /load i32, ptr @"?lith_(slot|goff|tyid|pre)/);
  const llvm = openLlvm();
  try {
    for (const unit of release) {
      const mod = llvm.parse(new TextEncoder().encode(unit.llText), unit.name);
      try { mod.verify(); } finally { mod.dispose(); }
    }
  } finally { llvm.close(); }
  assert.match(release.at(-1).llText, /lith_layout_v0123456789abcdef/);
});

it("release keeps std IR byte-identical across changes to user classes and globals", async () => {
  async function build(source) {
    const fe = await compileSource(source, { stdClosure: true });
    const std = new Set(fe.std.modules.map(sym.moduleUnit));
    const units = emitDevUnits(fe, FAKE_LAYOUT, releaseLowering());
    return new Map(units.filter(u => std.has(u.name)).map(u => [u.name, u.llText]));
  }
  const first = await build("console.log(1);");
  const filled = await build("const a = new Array<number>(8); a.fill(3); console.log(a[0]);");
  assert.deepEqual([...filled.keys()], [...first.keys()]);
  for (const [name, text] of first) assert.equal(filled.get(name), text, name);
  const second = await build(`
    class Base { n = 1; }
    class Child extends Base { m = 2; }
    const obj = new Child();
    console.log(obj.n + obj.m);
  `);
  assert.ok(first.size > 0);
  assert.deepEqual([...second.keys()], [...first.keys()]);
  for (const [name, text] of first) assert.equal(second.get(name), text, name);
});

it("full Array.fill uses the checked bulk intrinsic after evaluating its argument", async () => {
  const fe = await compileSource(`
    const a = [1, 2];
    function resize() { a.length = 1; return 5; }
    console.log(a.fill(resize()) === a, a[0]);
  `, { stdClosure: true });
  const text = userUnit(emitDevUnits(fe, FAKE_LAYOUT)).llText;
  const call = text.indexOf(llGlobal(sym.fn("demo:main.ts#resize")) + "(ptr %iso");
  const fill = text.indexOf('call i32 @"lith_cg_array_fill"');
  assert.ok(call >= 0 && fill > call);
});

it("failed Status and plain type guards share cold helpers and keep the local handler", () => {
  const rt = checkoutRtBindings();
  const cg = new CodeGen(new UnitBuilder("failures", rt));
  cg.excLabel = "lp7";
  cg.failIf("%failed", "lithrt_reflect_get", "%status", "refused");
  cg.guard("%valid");
  const caller = cg.lines.join("\n");
  assert.match(caller, /br i1 %failed, label %rtfail\.\d+, label %rtok\.\d+, !prof !0/);
  assert.match(caller, /call void @"lith_cg_status_error"\(ptr %iso, i32 %status, .*\) cold\n  br label %lp7/);
  assert.match(caller, /call void @"lith_cg_type_error"\(ptr %iso\) cold\n  br label %lp7/);
  assert.doesNotMatch(caller, /switch i32|lith_cg_raise|lithrt_isolate_exception/);
  const support = emitSupportUnit(rt).llText;
  const helper = support.match(/define hidden void @"lith_cg_status_error"[^}]+}/)?.[0];
  assert.match(helper, /cold noinline/);
  assert.match(helper, /%pending = call i64 @lithrt_isolate_exception\(ptr %iso\)\n  %has = icmp ne i64 %pending, 5\n  br i1 %has, label %done, label %classify/);
  assert.ok(helper.includes(`switch i32 %status, label %type [ i32 ${abi.STATUS_OVERFLOW}, label %range i32 ${abi.STATUS_OUT_OF_MEMORY}, label %range ]`));
  assert.match(helper, /range:\n  tail call void @"lith_cg_raise"\(ptr %iso, i32 2, ptr %rangeMsg\)/);
  assert.match(helper, /type:\n  tail call void @"lith_cg_raise"\(ptr %iso, i32 0, ptr %typeMsg\)/);
  assert.match(helper, /done:\n  ret void/);

  const dev = new CodeGen(new UnitBuilder("located", rt, { dev: true }));
  dev.where = "demo.ts#read";
  dev.lineStarts = new Uint32Array([0, 10]);
  dev.site = 11;
  dev.excLabel = "lp7";
  dev.failIf("%failed", "lithrt_reflect_get", "%status", "refused");
  dev.guard("%valid");
  dev.site = 12;
  dev.guard("%number", 0, { boxed: "%v", ifUndefined: "TypeError: expected a number, got undefined" });
  const calls = dev.lines.join("\n");
  assert.match(calls, /call void @"lith_cg_status_error_at"\(ptr %iso, i32 %status, ptr @"lith_error_table\.located", i32 0, i32 1, i32 0\) cold\n  br label %lp7/);
  assert.match(calls, /call void @"lith_cg_raise_at"\(ptr %iso, i32 0, ptr @"lith_error_table\.located", i32 2, i32 0\) cold\n  br label %lp7/);
  assert.match(calls, /(%t\d+) = select i1 %t\d+, i32 3, i32 2\n  call void @"lith_cg_raise_at"\(ptr %iso, i32 0, ptr @"lith_error_table\.located", i32 \1, i32 0\)/);
  assert.doesNotMatch(calls, /lithrt_string_|lithrt_number_to_string/);
  const messages = dev.unit.finish("").llText;
  assert.match(messages, /@"lith_places\.located" = private constant \[1 x \{ i32, i32 \}\] \[\{ i32, i32 \} \{ i32 0, i32 2 \}\]/);
  const texts = ["refused", "lithrt_reflect_get failed", "value does not match its declared type", "expected a number, got undefined"];
  const refs = texts.map(text => 'ptr @"lith_error.' + hash16(text) + '"');
  assert.ok(messages.includes('@"lith_messages.located" = private constant [4 x ptr] [' + refs.join(", ") + "]"));
  for (const text of [...texts, " @demo.ts", "#read:"]) assert.equal(messages.split('c"' + text + '"').length, 2);
  const located = support.match(/define hidden void @"lith_cg_status_error_at"[^}]+}/)?.[0];
  assert.match(located, /br i1 %has, label %done, label %classify/);
  assert.match(located, /range:\n  tail call void @"lith_cg_raise_at"\(ptr %iso, i32 2, ptr %table, i32 %rangeMsg, i32 %site\)/);
  assert.match(located, /type:\n  tail call void @"lith_cg_raise_at"\(ptr %iso, i32 0, ptr %table, i32 %typeMsg, i32 %site\)/);
});

it("one sentence serves many lines, with a single file and one name per function", () => {
  const cg = new CodeGen(new UnitBuilder("many", checkoutRtBindings(), { dev: true }));
  cg.lineStarts = Uint32Array.from({ length: 70000 }, (_, i) => i);
  for (const name of ["read", "write"]) {
    cg.where = "demo:main.ts#" + name;
    for (const offset of [0, 65535, 69999, 0]) {
      cg.site = offset;
      cg.guard("%ok");
    }
  }
  const ir = cg.unit.finish("").llText;
  assert.match(ir, /@"lith_places\.many" = private constant \[6 x \{ i32, i32 \}\]/);
  assert.match(ir, /@"lith_names\.many" = private constant \[2 x \{ ptr, ptr \}\]/);
  assert.match(ir, /@"lith_messages\.many" = private constant \[1 x ptr\]/);
  for (const text of [" @demo:main.ts", "#read:", "#write:", "value does not match its declared type"]) {
    assert.equal(ir.split('c"' + text + '"').length, 2);
  }
  assert.doesNotMatch(ir, /declared type @/);
  const rows = [...ir.matchAll(/\{ i32 (\d+), i32 (\d+) \}/g)].map(m => [+m[1], +m[2]]);
  assert.deepEqual(rows, [[0, 1], [0, 65536], [0, 70000], [1, 1], [1, 65536], [1, 70000]]);
});

it("debug line tables leave release messages unlocated and dev messages indexed", async () => {
  const fe = await compileSource("function read(xs: number[]) { return xs[0]! + 1; }\nconsole.log(read([]));", { stdClosure: true });
  const manifest = { ...FAKE_LAYOUT, lineTables: true, debugInfo: true };
  const units = emitDevUnits(fe, { ...manifest, inspect: true, hot: true });
  const dev = userUnit(units).llText;
  assert.match(dev, /lith_inspect_push/);
  assert.match(dev, /call void @"lith_cg_raise_at".* cold, !dbg !\d+/);
  const root = units.find(u => u.name === "prog_root").llText;
  assert.match(root, /c"lith_cg_raise_at"/);
  assert.match(root, /c"lith_cg_status_error_at"/);
  const release = emitDevUnits(fe, manifest, releaseLowering());
  assert.match(userUnit(release).llText, /!DILocation/);
  for (const unit of release) assert.doesNotMatch(unit.llText, /lith_places\.|lith_cg_raise_at|lith_cg_status_error_at|declared type @/);
  const text = "value does not match its declared type";
  const definitions = release.flatMap(u => u.llText.split("\n").filter(l => l.includes('c"' + text + '"') && l.includes("lith_error.")));
  assert.ok(definitions.length > 0);
  for (const def of definitions) assert.ok(def.startsWith('@"lith_error.' + hash16(text) + '" = linkonce_odr hidden constant'));
});

it("numeric fill guards a bulk write and retains the checked setter fallback", () => {
  const text = emitSupportUnit(checkoutRtBindings()).llText;
  const fill = text.match(/define hidden i32 [^\n]*lith_cg_array_fill[^}]+}/)?.[0];
  assert.match(fill, /icmp ult i32 %start, %end/);
  assert.match(fill, /call i32 @lithrt_array_fill_number\(ptr %heap, ptr %a, double %d, i32 %start, i32 %end\)/);
  assert.match(fill, /call i32 [^\n]*lith_cg_array_set/);
});

it("typed captured calls and guarded equal-slot reads retain their fallback ABI", async () => {
  const fe = await compileSource(`
    function use(x: number, choose: boolean) {
      const add = (y: number) => x + y;
      const a = { value: 1, a: true }, b = { value: 2, b: true };
      const pair = [a, b];
      return add(x) + pair[choose ? 0 : 1]!.value;
    }
    console.log(use(3, true));
  `, { stdClosure: true });
  const dev = userUnit(emitDevUnits(fe, FAKE_LAYOUT)).llText;
  assert.match(dev, /call .*@"lithfn_[^"]+"\(ptr %iso, ptr %[^,]+, double /);
  const release = userUnit(emitDevUnits(fe, FAKE_LAYOUT, releaseLowering())).llText;
  assert.match(release, /shapeHit/);
  const llvm = openLlvm();
  try {
    for (const text of [dev, release]) {
      const mod = llvm.parse(new TextEncoder().encode(text), "guards");
      try { mod.verify(); } finally { mod.dispose(); }
    }
  } finally { llvm.close(); }
});

it("flat local scalar arithmetic retains the checked public entry", async () => {
  const fe = await compileSource(`
    function square(x: number) { return x * x; }
    console.log(square(3));
  `, { stdClosure: true });
  const text = userUnit(emitDevUnits(fe, FAKE_LAYOUT, releaseLowering({ disabled: new Set(["m3-inline-small"]) }))).llText;
  assert.match(text, /define internal double @"lithfn_\w+\.scalar"\(double %a0\) alwaysinline/);
  assert.ok((text.match(/call double @"lithfn_\w+\.scalar"/g) ?? []).length >= 2);
  assert.match(text, /%stk.low = icmp ult/);
  const llvm = openLlvm();
  try {
    const mod = llvm.parse(new TextEncoder().encode(text), "leaf");
    try { mod.verify(); } finally { mod.dispose(); }
  } finally { llvm.close(); }
});

it("short three- and four-part templates keep the general Unicode join on guard failure", async () => {
  const fe = await compileSource('function join(x: string, y: string) { console.log(`[${x}]`, `[${x}]${y}`); } join("x", "文");', { stdClosure: true });
  const text = userUnit(emitDevUnits(fe, FAKE_LAYOUT, releaseLowering({ disabled: new Set(["m3-inline-small"]) }))).llText;
  assert.equal((text.match(/call ptr @lithrt_string_alloc_ascii\(/g) ?? []).length, 2);
  assert.equal((text.match(/call ptr @lithrt_string_concat_n\(/g) ?? []).length, 2);
  const llvm = openLlvm();
  try {
    const mod = llvm.parse(new TextEncoder().encode(text), "templates");
    try { mod.verify(); } finally { mod.dispose(); }
  } finally { llvm.close(); }
});

it("number array versions guard capacity and preserve checked slow paths", async () => {
  const fe = await compileSource(`
    function update(xs: number[], scale: number): number {
      for (let i = 0; i < xs.length; i++) xs[i] = xs[i]! * scale;
      let sum = 0;
      for (let i = 0; i < xs.length; i++) sum += xs[i]!;
      return sum;
    }
    console.log(update([1, 2, 3], 2));
  `, { stdClosure: true });
  const text = userUnit(emitDevUnits(fe, FAKE_LAYOUT, releaseLowering())).llText;
  const update = text.split("\n}").find(fn => fn.includes(llGlobal(sym.fn("demo:main.ts#update")) + "(ptr noalias"));
  assert.ok(update);
  assert.equal((update.match(/^reduceNumber\S*:/gm) ?? []).length, 2);
  assert.equal((text.match(/^reduceNumber\S*:/gm) ?? []).length, 3); // plus the inlined store
  assert.match(text, /store double /);
  assert.match(text, /lith_cg_array_get/);
  assert.match(text, /lith_cg_array_set/);
  const llvm = openLlvm();
  try {
    const mod = llvm.parse(new TextEncoder().encode(text), "numbers");
    try { mod.verify(); } finally { mod.dispose(); }
  } finally { llvm.close(); }
});

it("byte loop versions retain atomic fallback and pass LLVM verification", async () => {
  const src = readFileSync(join(HERE, "../../../tools/bench/ratchet/u8-hot.ts"), "utf8");
  const fe = await compileSource(src, { stdClosure: true });
  const text = userUnit(emitDevUnits(fe, FAKE_LAYOUT, releaseLowering())).llText;
  assert.equal((text.match(/^privateBytes\S*:/gm) ?? []).length, 2);
  assert.match(text, /xor i8 /);
  assert.match(text, /load atomic i8/);
  assert.match(text, /store atomic i8/);
  const llvm = openLlvm();
  try {
    const mod = llvm.parse(new TextEncoder().encode(text), "bytes");
    try { mod.verify(); } finally { mod.dispose(); }
  } finally { llvm.close(); }
});

it("same-code scalarized closures call directly with the selected environment", async () => {
  const fe = await compileSource(readFileSync(join(HERE, "../../../tools/bench/ratchet/closure-call.ts"), "utf8"), { stdClosure: true });
  const text = userUnit(emitDevUnits(fe, FAKE_LAYOUT, releaseLowering())).llText;
  const target = llGlobal(sym.fn("demo:main.ts#counter.$arrow0"));
  const call = text.split("\n").find(line => line.includes("call ") && line.includes(target + "(ptr %iso, ptr %t"));
  assert.ok(call, text.split("\n").filter(line => line.includes(target)).join("\n"));
  const selected = call.match(/ptr (%t[0-9]+)\)/)[1];
  assert.ok(text.includes(selected + " = inttoptr i64 %v"));
  const llvm = openLlvm();
  try {
    const mod = llvm.parse(new TextEncoder().encode(text), "closures");
    try { mod.verify(); } finally { mod.dispose(); }
  } finally { llvm.close(); }
});

it("reportPending skips lithprog_report and preserves pending sentinel on cooperative termination VAL_EXCEPTION", () => {
  const unit = new UnitBuilder("pending_test", checkoutRtBindings());
  const ir = reportPending(unit).join("\n");
  assert.match(ir, new RegExp(`icmp eq i64 %pending\\.exc, ${abi.VAL_EXCEPTION}`));
  assert.match(ir, /br i1 %pending\.skip, label %pending\.done, label %pending\.report/);
});
