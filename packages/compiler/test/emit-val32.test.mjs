import assert from "node:assert/strict";
import { test } from "node:test";
import { checkoutAbi } from "./support/rt-table.mjs";
import { ABI32, SLOT_KIND_NONE, SLOT_KIND_VALUE } from "../src/emit/ir/m5-abi.gen.ts";
import { CodeGen } from "../src/emit/functions/m5-codegen.ts";
import { NUM_SLOT, UnitBuilder } from "../src/emit/ir/m5-unit.ts";
import { loadAbiManifest, rtDecl } from "../src/emit/runtime/rt-signature.ts";
import { emitRtCall } from "../src/emit/runtime/m5-rt-bindings.ts";
import { atomsPredicate, emptyAtoms, unboxTo } from "../src/emit/functions/m5-type-check.ts";
import { OP_CONST_STR, REP_F32, REP_F64, REP_I32, REP_I64, REP_U32, REP_VALUE, VK_INST } from "../src/mir/ir/ops.ts";
import { compileSource } from "./support/front-end.mjs";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { lowerProgramDev } from "../src/mir/pipeline/dev-pipeline.ts";
import { emitModuleUnit, repSlotKind } from "../src/emit/runtime/m5-program-units.ts";
import { emitSupportUnit } from "../src/emit/ir/m5-support.ts";
import { classLayout } from "../src/emit/objects/m5-slot-layout.ts";
import { emitDevUnits } from "../src/driver/pipeline.ts";
import { ReleaseNumbering } from "../src/emit/ir/m5-numbering.ts";
import { valueCodec } from "../src/emit/ir/m5-value-codec.ts";
import { LIT_STRING, MACH_I64, TY_MACHINE } from "../src/hir/types/types.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { targetFacts } from "../src/util/target.ts";
import { findLibLlvm, openLlvm } from "../../host-node/src/libllvm.mjs";

test("ARM layout has two closure prefix words and keeps bigint limbs aligned", () => {
  assert.equal(ABI32.OFF_CLOSURE_SLOTS, 16);
  assert.equal(ABI32.OFF_CLOSURE_EXT, 12);
  assert.equal(ABI32.CLOSURE_PREFIX_SLOTS, 2);
  assert.equal(ABI32.BIGINT_PREFIX_SLOTS, 2);
  assert.equal(ABI32.OFF_ISOLATE_HEAP, 12);
  assert.equal(ABI32.LL_TABLE_ENTRY, "{ i32, i32 }");
  assert.equal(ABI32.LL_EXTERNAL_BYTES, "{ ptr, i32, ptr, ptr }");
});

test("Value direct results and pending exceptions use the target word, independent of fixed i64", () => {
  for (const width of [32, 64]) {
    const table = loadAbiManifest(checkoutAbi, width);
    const unit = new UnitBuilder("values", table);
    const cg = new CodeGen(unit);
    const word = "i" + width;
    const exc = width === 32 ? "16" : "4";
    assert.deepEqual(cg.codec.directDecl({ params: [REP_VALUE, REP_I64], ret: REP_VALUE }),
      { ret: word, params: ["ptr", word, "i64"] });
    assert.equal(cg.codec.exceptionResult(REP_VALUE), exc);
    assert.equal(rtDecl(table, "lithrt_isolate_exception"), `declare ${word} @lithrt_isolate_exception(ptr)`);
    assert.equal(rtDecl(table, "lithrt_value_strict_equals"), `declare zeroext i1 @lithrt_value_strict_equals(ptr, ${word}, ${word})`);
    cg.checkedResult("%v", REP_VALUE);
    cg.returnDirect(REP_VALUE, "%v");
    const ir = cg.lines.join("\n");
    assert.ok(ir.includes(`icmp eq ${word} %v, ${exc}`));
    assert.ok(ir.includes(`ret ${word} %v`));
  }
});

test("ARM Value status-out, tag guard, unboxing and reference counts use four-byte values", () => {
  const out = {
    alias: "ValueOutFn", symbol: "lithrt_value_out", domain: "entries", managed: { name: "valueOut" },
    params: [{ name: "result", kind: "Value", role: "out", managedType: "unknown" }],
    ret: { kind: "Status", convention: "status_out" },
  };
  const table = loadAbiManifest({ ...checkoutAbi, entries: [...checkoutAbi.entries, out] }, 32);
  const cg = new CodeGen(new UnitBuilder("arm", table));
  cg.startLabel("entry");
  const v = emitRtCall({ cg }, out, { params: [], ret: REP_VALUE }, 0, [], []);
  atomsPredicate(cg, v, { ...emptyAtoms(), num: true, bool: true, undef: true, nul: true });
  unboxTo(cg, v, REP_VALUE, v, REP_I32);
  cg.box("%f", REP_F32);
  cg.release(v, true);
  const ir = [...cg.prologue, ...cg.lines].join("\n");
  assert.match(ir, /alloca i32,/);
  assert.match(ir, /load i32, ptr %rtout/);
  assert.match(ir, /call void @"lith_cg_status_error"\(ptr %iso, i32 %\w+, ptr [^,]+, ptr [^)]+\) cold/);
  const support = emitSupportUnit(table).llText;
  const helper = support.match(/define hidden void @"lith_cg_status_error"[^}]+}/)?.[0];
  assert.match(helper, /%pending = call i32 @lithrt_isolate_exception\(ptr %iso\)\n  %has = icmp ne i32 %pending, 20/);
  assert.match(ir, /ashr i32 %\w+, 2/);
  assert.match(ir, /and i32 %\w+, 3/);
  assert.match(ir, /call void @lithrt_gc_release\(ptr %iso, i32 /);
  assert.doesNotMatch(ir, /inttoptr i64|double|icmp uge i64/);
});

test("Val32 number and string unions share a target-width heap guard", () => {
  for (const count of [1, 4]) {
    const cg = new CodeGen(new UnitBuilder("union", loadAbiManifest(checkoutAbi, 32)));
    cg.startLabel("entry");
    const literals = ["red", "green", "blue", "black"].slice(0, count).map(value => ({ kind: LIT_STRING, value }));
    atomsPredicate(cg, "%v", { ...emptyAtoms(), num: true, literals });
    const ir = cg.lines.join("\n");
    assert.equal(ir.match(/inttoptr i32 %v to ptr/g)?.length, 1);
    assert.doesNotMatch(ir, /i64 %v/);
    if (count === 1) assert.match(ir, /@lithrt_value_strict_equals\(ptr %heap, i32 %v, i32 /);
    else {
      assert.match(ir, /switch i32/);
      assert.match(ir, /@lithrt_string_equals/);
      assert.doesNotMatch(ir, /@lithrt_value_strict_equals/);
    }
  }
});

test("number constants, direct calls, arithmetic and arrays share the target precision", async () => {
  const fe = await compileSource(`
    function scale(x: number): number { return (x + 0.1) * x / 2; }
    export function read(x: number): number {
      const a = [scale(x), x];
      return x < 0 ? -x : a[0]!;
    }
  `);
  const view = programViewOf(fe.program, fe.std?.index.lang, fe.hirModules);
  const { mir1, instances } = lowerProgramDev(view, fe.hirModules).find(m => m.mir1.moduleKey === "demo:main.ts");
  for (const width of [32, 64]) {
    const rt = loadAbiManifest(checkoutAbi, width);
    const ir = emitModuleUnit(view, mir1, instances, rt, undefined, { demand: new Set() }).llText;
    const type = width === 32 ? "float" : "double";
    for (const op of ["fadd", "fmul", "fdiv", "fneg", "store"]) assert.ok(ir.includes(op + " " + type), ir);
    assert.ok(ir.includes("call { " + type + ", i1 }"), ir);
    assert.ok(ir.includes(width === 32 ? "0x3FB99999A0000000" : "0x3FB999999999999A"));
    const cg = new CodeGen(new UnitBuilder("numbers", rt));
    assert.equal(cg.codec.exceptionResult(REP_F64), "{ " + type + " zeroinitializer, i1 true }");
    cg.returnDirect(REP_F64, "%x");
    assert.ok(cg.lines.join("\n").includes("zeroinitializer, " + type + " %x, 0"));
  }
});

test("inherited wide fields reserve untraced continuation words before visible slots", () => {
  const fields = ["a", "b", "tail"].map((name, i) => ({
    name, type: 1, slot: i + 1, hidden: i < 2, mixed: false, mayBeUninitialized: false,
    ownerDef: i === 0 ? "Base" : "Derived",
  }));
  const cls = { defKey: "Derived", fields, methods: [], accessors: [] };
  const view = {
    types: { getType: () => ({ tag: TY_MACHINE, machine: MACH_I64 }) },
    canonical: d => d, allClasses: () => [cls], globals: () => [],
  };
  for (const width of [32, 64]) {
    const codec = valueCodec(width);
    const { cls: row, words } = classLayout(view, cls, codec);
    const tail = width === 32 ? 5 : 3;
    assert.deepEqual(row.fields.map(f => f.slot), [1, (tail + 1) / 2, tail]);
    assert.deepEqual(words.map(repSlotKind), [SLOT_KIND_VALUE, ...Array(tail - 1).fill(SLOT_KIND_NONE), SLOT_KIND_VALUE]);
    const numbering = new ReleaseNumbering(view, undefined, codec);
    assert.equal(numbering.value({ kind: NUM_SLOT, defKey: "Derived", field: "tail" }), tail);
    assert.equal(fields[2].slot, 3);
  }
});

test("ARM member tables and closure metadata pass LLVM verification", async () => {
  const fe = await compileSource(`
    class Sample { n = 2; text = "ok"; method() { return this.n; } }
    export function make() { return new Sample(); }
    export const use = make;
  `, { stdClosure: true });
  const rt = loadAbiManifest(checkoutAbi, 32);
  const manifest = { abi: checkoutAbi, pointerWidth: 32, layoutHash: 1n, layoutSymbol: "lith_layout_v0000000000000001" };
  const units = emitDevUnits(fe, manifest);
  const root = units.find(u => u.name === "prog_root").llText;
  assert.ok(root.includes(ABI32.LL_MEMBER_INFO));
  assert.ok(root.includes("{ i32, i32, ptr, i32 }"));
  const llvm = openLlvm(findLibLlvm());
  try {
    for (const unit of [...units, ...emitDevUnits(fe, manifest, releaseLowering(), undefined, true), emitSupportUnit(rt)]) {
      const m = llvm.parse(new TextEncoder().encode(unit.llText), unit.name);
      try { m.verify(); } finally { m.dispose(); }
    }
  } finally { llvm.close(); }
});

test("Val32 release keeps boundary comparisons in float and reserves two words for header 14", async () => {
  const fe = await compileSource(`
    export function equal(): boolean {
      const x: number = 16777216, y: number = 16777217;
      return x === y;
    }
    export function make(x: number) { return () => ++x; }
  `);
  const view = { ...programViewOf(fe.program, fe.std?.index.lang, fe.hirModules), target: targetFacts(32) };
  const rt = loadAbiManifest(checkoutAbi, 32);
  const release = releaseLowering({}, ({ stats }) => {
    for (const pass of ["m3-narrow-int", "m3-gvn-fold", "m3-licm-bce"]) {
      assert.equal(stats.get(pass).applied, 0, pass);
      assert.ok(stats.get(pass).skipped > 0, pass);
    }
  });
  for (const lower of [lowerProgramDev, release]) {
    const { mir1, instances } = lower(view, fe.hirModules).find(m => m.mir1.moduleKey === "demo:main.ts");
    const ir = emitModuleUnit(view, mir1, instances, rt, undefined, { demand: new Set() }).llText;
    assert.match(ir, /fcmp oeq float/);
    assert.match(ir, /gc_alloc\(ptr %iso, i32 14, i32 2,/);
    assert.doesNotMatch(ir, /gc_alloc\(ptr %iso, i32 14, i32 1,/);
  }
});

test("boxed Val32 uses a smaller exact integer interval than binary32 registers", async () => {
  const { exactRangeFor, SAFE_INT32_REG } = await import("../src/mir/optimization/opt-rules.gen.ts");
  assert.equal(SAFE_INT32_REG, 2 ** 24 - 1);
  for (const width of [32, 64]) {
    const edge = 2 ** (width === 32 ? 23 : 53);
    assert.equal(exactRangeFor(width, 1 - edge, edge - 1), true);
    assert.equal(exactRangeFor(width, -edge, 0), false);
    assert.equal(exactRangeFor(width, 0, edge), false);
    assert.equal(exactRangeFor(width, 1, 0), false);
  }
});

test("a numeric switch has its case keys as the target holds the discriminant", async () => {
  const fe = await compileSource(`
    export function pick(x: number): string {
      switch (x) { case 16777217: return "first"; case 16777216: return "second"; default: return "none"; }
    }
    export function top(x: number): string { switch (x) { case 2147483647: return "hit"; default: return "none"; } }
    export function boxed(a: [number]): number {
      switch (a[0]) { case 8388609.1: return 1; default: return 0; }
    }
    export function local(a: [number]): number {
      const label = 8388611.1;
      switch (a[0]) { case label: return 1; default: return 0; }
    }
  `);
  const base = programViewOf(fe.program, fe.std?.index.lang, fe.hirModules);
  for (const [bits, keys] of [[32, ["i32 16777216,"]], [64, ["i32 16777217,", "i32 16777216,"]]]) {
    const view = { ...base, target: targetFacts(bits) };
    const { mir1, instances } = lowerProgramDev(view, fe.hirModules).find(m => m.mir1.moduleKey === "demo:main.ts");
    const ir = emitModuleUnit(view, mir1, instances, loadAbiManifest(checkoutAbi, bits), undefined, { demand: new Set() }).llText;
    assert.deepEqual(ir.match(/i32 1677721[67],(?= label)/g), keys, `${bits} bits`);
    assert.equal(/i32 2147483647, label/.test(ir), bits === 64, "2147483647 rounds out of the i32 range on a 32-bit target");
    assert.doesNotMatch(ir, /i32 (?:8388609|8388611), label/);
    if (bits === 32) assert.equal(ir.match(/call zeroext i1 @lithrt_value_strict_equals\(/g)?.length, 2);
  }
});

test("Embedded32 f32 exponentiation returns NaN when abs(base) == 1.0 and exponent is non-finite", async () => {
  const fe = await compileSource(`export function power(x: number, y: number): number { return x ** y; }`);
  const view = { ...programViewOf(fe.program, fe.std?.index.lang, fe.hirModules), target: targetFacts(32) };
  const { mir1, instances } = lowerProgramDev(view, fe.hirModules).find((m) => m.mir1.moduleKey === "demo:main.ts");
  const ir = emitModuleUnit(view, mir1, instances, loadAbiManifest(checkoutAbi, 32), undefined, { demand: new Set() }).llText;
  assert.match(ir, /@"llvm\.pow\.f32"/);
  assert.match(ir, /@"llvm\.fabs\.f32"/);
  assert.match(ir, /fcmp oeq float %\w+, 1\.0/);
  assert.match(ir, /select i1 %\w+, float %\w+, float %\w+/);
});

test("REP_U32 boxes and unboxes unsigned 32-bit integers losslessly on 32-bit and 64-bit targets", () => {
  assert.equal(repSlotKind(REP_U32), SLOT_KIND_NONE);
  for (const width of [32, 64]) {
    const table = loadAbiManifest(checkoutAbi, width);
    const unit = new UnitBuilder("u32_codec", table);
    const cg = new CodeGen(unit);
    assert.equal(cg.codec.llType(REP_U32), "i32");
    const boxed = cg.box("%u", REP_U32);
    const unboxed = unboxTo(cg, boxed, REP_VALUE, boxed, REP_U32);
    cg.returnDirect(REP_U32, unboxed);
    const ir = cg.lines.join("\n");
    if (width === 64) {
      assert.match(ir, /uitofp i32 %u to double/);
      assert.match(ir, /call i32 @"llvm\.fptoui\.sat\.i32\.f64"\(double /);
    } else {
      assert.match(ir, /call ptr @lithrt_gc_alloc\(ptr %iso, i32 6, i32 1, i32 0\)/);
      assert.match(ir, /call i32 @"llvm\.fptoui\.sat\.i32\.f32"\(float /);
    }
    assert.doesNotMatch(ir, /sitofp i32 %u/);
  }
});

/** `ffi.callback` with the literal signature `sig`, as a function body would emit it. */
function emitCallback(cg, emitFfiCallback, sig) {
  const body = { listOperands: () => [0], resolve: () => 0, valueKind: () => VK_INST, valueDef: () => 0, op: () => OP_CONST_STR, a: () => 0 };
  emitFfiCallback({ cg, ice: (m) => new Error(m), body, inst: { module: { string: () => sig } } }, 0, ["0", "%cb_fn"], cg.tmp());
}

test("ARM32 lith:ffi emits 32-bit Value words, AAPCS32 struct lowering, and narrow callback trampolines", async () => {
  const { callThrough, emitFfiCallback, ffiCallAbi } = await import("../src/emit/runtime/m5-ffi.ts");
  const pair = { fields: ["uint32", "uint32"] };
  const sig = { ret: pair, args: [pair, "pointer"], fixedArgs: 2 };
  const abi = ffiCallAbi(sig, "armv7-unknown-linux-gnueabihf");
  assert.equal(abi.ret, "void");
  assert.equal(abi.result.attr, " sret({ i32, i32 }) align 4");
  assert.deepEqual(abi.args[0].parts, ["[2 x i32]"]);

  const table = { ...loadAbiManifest(checkoutAbi, 32), triple: "armv7-unknown-linux-gnueabihf" };
  const unit = new UnitBuilder("ffi32", table);
  const cg = new CodeGen(unit);
  cg.curLabel = "entry";
  const res = cg.tmp();
  callThrough(cg, sig, "@c_pair", "%args", res);
  emitCallback(cg, emitFfiCallback, "uint32(uint32)");
  cg.returnDirect(REP_U32, "0");
  const ir = [...cg.lines, unit.finish().llText].join("\n");
  assert.match(ir, /call i32 @"lith_cg_array_get"\(ptr %heap, ptr %args, double 0\.0\)/);
  assert.match(ir, /call void @c_pair\(ptr sret\(\{ i32, i32 \}\) align 4 %t\d+, \[2 x i32\] %t\d+, ptr %t\d+\)/);
  assert.match(ir, /call i32 @lithrt_array_set_value\(.*, i32 %t\d+\)/);
  assert.match(ir, /call ptr @"lith_ffi_callback_enter"\(ptr @"lith_ffi_cbpool\.uint32\.uint32", i32 0, ptr %clo\.slot\)/);
  assert.doesNotMatch(ir, /i64 %cb_fn/);
});

test("the callback trampolines of every C type are valid at both widths, and an argument that cannot be boxed throws", async () => {
  const { emitFfiCallback } = await import("../src/emit/runtime/m5-ffi.ts");
  const llvm = openLlvm(findLibLlvm());
  try {
    for (const [width, triple] of [[32, "armv7-unknown-linux-gnueabihf"], [64, "aarch64-unknown-linux-gnu"]]) {
      for (const type of ["bool", "char", "int8", "uint8", "int16", "uint16", "int32", "uint32", "int64", "uint64", "float", "double", "pointer"]) {
        const where = `${type} at ${width} bits`;
        const unit = new UnitBuilder("ffi", { ...loadAbiManifest(checkoutAbi, width), triple });
        emitCallback(new CodeGen(unit), emitFfiCallback, `${type}(${type})`);
        const ir = unit.finish().llText;
        const m = llvm.parse(new TextEncoder().encode(ir), where);
        try { m.verify(); } finally { m.dispose(); }
        const trampoline = /define [^\n]*@"lith_ffi_cb\.[^\n]*\n(.*?)\n\}/s.exec(ir)[1];
        assert.doesNotMatch(trampoline, /lithrt_trap/, where);
        // Every integer of at most 32 bits has the same conversion; LLVM removes the box of those that always fit.
        const boxed = width === 32 && /^(?:bool|char|u?int(?:8|16|32))$/.test(type);
        // Out of memory is a RangeError that the caller of the C function catches: set before the closure is given back, never the zero alone.
        assert.equal(/lithrt_gc_alloc/.test(trampoline), boxed, where);
        if (boxed) assert.match(trampoline, /call void @"?lith_cg_status_error"?\(ptr %iso, i32 7,[^\n]*\n\s*br label %exc\n/, where);
        const fails = boxed || type === "int64" || type === "uint64" || type === "pointer";
        assert.equal(/\nexc:\n\s*call void @lithrt_gc_release\(ptr %iso, i\d+ %clo\)\n\s*br label %catch\n/.test(trampoline), fails, where);
      }
    }
  } finally { llvm.close(); }
});
