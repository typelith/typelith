// emit/functions/m5-type-check.ts: the only run-time type guards and unboxing. Expansion of atom checks (nullable / multi-class / mixed unions; `{}` accepts any non-null value,
// bodies of structural objects and user interfaces accept only non-primitive heap values, ambient interfaces check primitives by an admission mask),
// unboxing of machine types declares only legal LLVM intrinsics (there is no `llvm.fptosi.sat.float.f64`), and every generated function passes LLVMVerifyModule.
import { loadAbiManifest } from "../src/emit/runtime/rt-signature.ts";
import { checkoutAbi, checkoutRtBindings } from "./support/rt-table.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { ADMITS_NUMBER, LIT_BIGINT, TY_BIGINT, TY_LIT, MACH_I64, TY_ARRAY, TY_DELAYED, TY_TUPLE, TY_CLASS, TY_IFACE, TY_INTERSECTION, TY_MACHINE, TY_NULL, TY_NUMBER, TY_OBJECT, TY_OBJECT_KW, TY_STRING, TY_UNDEFINED, TY_UNION } from "../src/hir/types/types.ts";
import { REP_F32, REP_F64, REP_I32, REP_I64, REP_REF, REP_VALUE } from "../src/mir/ir/ops.ts";
import { admitsNullish, isArrayLike, repOfType } from "../src/mir/ir/type-class.ts";
import { propFn } from "../src/emit/objects/m5-tables.ts";
import { CodeGen } from "../src/emit/functions/m5-codegen.ts";
import { UnitBuilder } from "../src/emit/ir/m5-unit.ts";
import { atomsOf, emitTypeCheckAndUnbox } from "../src/emit/functions/m5-type-check.ts";
import { TYPE_BIGINT, TYPE_BOXED_I32, TYPE_BOXED_I64, TYPE_BYTES, TYPE_MAP, TYPE_SET, TYPE_RECORD } from "../src/emit/ir/m5-abi.gen.ts";
import { findLibLlvm, openLlvm } from "../../host-node/src/libllvm.mjs";

// hand-written type pool: 1 number, 2 string, 3 null, 4 undefined, 5 class A, 6 class B, 7 A | null, 8 A | B | null, 9 number | string, 10 {},
// 11 machine type i64, 12 { x: number }, 13 { x: number } | null | undefined, 14 interface P (body 12), 15 interface without body, 16 callable interface F
const OBJ = (members, calls = []) => ({ tag: TY_OBJECT, members, callSignatures: calls, constructSignatures: [], stringIndex: undefined, numberIndex: undefined, flags: 0 });
const POOL = new Map([
  [21, { tag: TY_OBJECT_KW }], [1, { tag: TY_NUMBER }], [2, { tag: TY_STRING }], [3, { tag: TY_NULL }], [4, { tag: TY_UNDEFINED }],
  [5, { tag: TY_CLASS, def: "m#A", typeArgs: [] }], [6, { tag: TY_CLASS, def: "m#B", typeArgs: [] }],
  [7, { tag: TY_UNION, members: [5, 3] }], [8, { tag: TY_UNION, members: [5, 6, 3] }], [9, { tag: TY_UNION, members: [1, 2] }],
  [10, { tag: TY_OBJECT, members: [], callSignatures: [], constructSignatures: [], stringIndex: undefined, numberIndex: undefined, flags: 0 }],
  [11, { tag: TY_MACHINE, machine: MACH_I64 }],
  [12, OBJ([{ name: "x", type: 1, flags: 0, sym: 0 }])], [13, { tag: TY_UNION, members: [12, 3, 4] }],
  [14, { tag: TY_IFACE, def: "m#P", typeArgs: [] }], [15, { tag: TY_IFACE, def: "lib#Iterable", typeArgs: [] }],
  [19, { tag: TY_INTERSECTION, members: [5, 12] }], [20, { tag: TY_UNION, members: [19, 6] }],
  [16, { tag: TY_IFACE, def: "m#F", typeArgs: [] }], [17, OBJ([], [{ typeParams: [], params: [], returnType: 1 }])],
]);
const BODIES = new Map([["m#P", 12], ["m#F", 17], ["m#Empty", 10]]);
const types = { getType: (id) => POOL.get(id), ifaceBody: (def) => BODIES.get(def), ifaceInProgram: (def) => def.startsWith("m#") };

describe("type-class: array storage check", () => {
  // A union of tuples (`[["ann", 3], ["bob", 5]] as const` elements) shares the array representation, so element
  // reads on it are array reads in m4-lower-open-poly; a tag-only check broke release (own/object-record-unified ICE).
  it("isArrayLike recognizes tuple / array unions and resolved delayed types, not mixed unions", () => {
    const tup = (n) => ({ tag: TY_TUPLE, elements: Array.from({ length: n }, () => ({ type: 1, flags: 0 })), readonly: true });
    const pool = new Map([[1, { tag: TY_NUMBER }], [2, tup(2)], [3, tup(2)], [4, { tag: TY_UNION, members: [2, 3] }],
      [5, { tag: TY_ARRAY, elem: 1, readonly: false, iface: undefined }], [6, { tag: TY_UNION, members: [4, 5] }],
      [7, { tag: TY_UNION, members: [2, 12] }], [8, { tag: TY_DELAYED, resolved: 4 }], [12, POOL.get(12)]]);
    const lookup = { getType: (id) => pool.get(id) };
    for (const id of [2, 4, 5, 6, 8]) assert.equal(isArrayLike(lookup, id), true, `t${id}`);
    for (const id of [0, 1, 7, 12]) assert.equal(isArrayLike(lookup, id), false, `t${id}`);
  });
});

describe("m5-type-check: atom check", () => {
  it("requires the bigint heap tag for bigint, 5n and bigint | null", () => {
    const entries = [undefined, { tag: TY_BIGINT }, { tag: TY_LIT, lit: { kind: LIT_BIGINT, value: "5" } },
      { tag: TY_NULL }, { tag: TY_UNION, members: [1, 3] }];
    assert.deepEqual(atomsOf({ getType: (i) => entries[i] }, 2).literals, [entries[2].lit]);
    for (const id of [1, 4]) {
      const atoms = atomsOf({ getType: (i) => entries[i] }, id);
      assert.deepEqual([atoms.any, atoms.typeIds, atoms.nul], [false, [TYPE_BIGINT], id === 4]);
    }
  });
  it("nullable class, multi-class union, mixed union and structural object", () => {
    assert.equal(repOfType(types, 21), REP_REF);
    assert.equal(admitsNullish(types, 21), false);
    assert.equal(atomsOf(types, 21).nonPrimitive, true);
    for (const [name, ids] of [["Bytes", [TYPE_BYTES]], ["Table", [TYPE_MAP, TYPE_SET, TYPE_RECORD]]]) {
      const pool = { getType: () => ({ tag: TY_IFACE, def: "lith:internal:runtime#" + name }) };
      assert.equal(repOfType(pool, 1), REP_REF);
      assert.deepEqual(atomsOf(pool, 1).typeIds, ids);
    }
    const a7 = atomsOf(types, 7);
    assert.deepEqual([a7.nul, a7.undef, a7.classes, a7.any], [true, false, ["m#A"], false]);
    assert.deepEqual(atomsOf(types, 8).classes, ["m#A", "m#B"]);
    const a9 = atomsOf(types, 9);
    assert.deepEqual([a9.num, a9.str, a9.nul], [true, true, false]);
    assert.equal(repOfType(types, 10), REP_VALUE);
    assert.equal(repOfType(types, 17), REP_REF);
    // an empty interface, like `{}`, is a non-null top type: the guard accepts numbers and booleans and the representation must hold them (REP_VALUE); an interface with members is still a heap reference
    POOL.set(22, { tag: TY_IFACE, def: "m#Empty", typeArgs: [] });
    assert.equal(repOfType(types, 22), REP_VALUE);
    assert.equal(admitsNullish(types, 22), false);
    const a22 = atomsOf(types, 22);
    assert.deepEqual([a22.obj, a22.heap, a22.num, a22.bool, a22.nul, a22.undef, a22.any], [false, true, true, true, false, false, false]);
    assert.equal(repOfType(types, 14), REP_REF);
    const a10 = atomsOf(types, 10);
    assert.deepEqual([a10.obj, a10.heap, a10.num, a10.bool, a10.nul, a10.undef], [false, true, true, true, false, false], "{} accepts any non-null value");
    const a13 = atomsOf(types, 13);
    assert.deepEqual([a13.obj, a13.heap, a13.num, a13.nul, a13.undef, a13.any], [true, false, false, true, true, false], "nullable structural object does not accept null or undefined");
    const a14 = atomsOf(types, 14);
    assert.deepEqual([a14.obj, a14.any], [true, false], "the interface expands to its body");
    const iterable = atomsOf(types, 15);
    assert.deepEqual([iterable.any, iterable.heap, iterable.nonPrimitive, iterable.typeIds], [false, false, true, []]);
    const number = atomsOf({ getType: () => ({ tag: TY_IFACE, def: "lib#Number", admits: ADMITS_NUMBER }) }, 1);
    assert.deepEqual([number.nonPrimitive, number.num, number.str, number.bool, number.nul, number.undef, number.any],
      [true, true, false, false, false, false, false]);
    // a source-module interface whose body cannot be found is an upstream gap and reports an ICE, not a skipped check
    POOL.set(18, { tag: TY_IFACE, def: "m#NoBody", typeArgs: [] });
    assert.throws(() => atomsOf(types, 18), /has no structural body/);
    assert.deepEqual([atomsOf(types, 16).fn, atomsOf(types, 16).obj], [true, false], "a callable interface needs a function");
    assert.equal(atomsOf(types, 0).any, true);
    // i64 is not a number; it is an 8-byte scalar box
    const a11 = atomsOf(types, 11);
    assert.deepEqual([a11.num, a11.typeIds], [false, [TYPE_BOXED_I64]]);
  });
});

describe("m5-type-check: emission", () => {
  it("every target representation produces valid IR (f32 declares no fptosi.sat with a float result)", () => {
    const arm = new UnitBuilder("objects", loadAbiManifest(checkoutAbi, 32));
    const cg = new CodeGen(arm);
    cg.startLabel("body");
    emitTypeCheckAndUnbox(cg, types, "%v", REP_VALUE, 21, REP_REF);
    const has = propFn(arm, { view: { stdPrototypeMethod: () => undefined }, classes: [], shapes: [], classValueClosures: [], closures: [] }, "has.x", "has", "x");
    assert.match(cg.lines.join("\n"), new RegExp(`icmp eq i32 %\\w+, ${TYPE_BOXED_I32}$`, "m"));
    assert.ok(has.includes(`i32 ${TYPE_BOXED_I32}, label %nonobj`), "in rejects boxed i32");
    const libllvm = findLibLlvm();
    const unit = new UnitBuilder("tc_test", checkoutRtBindings());
    const cases = [[21, REP_REF], [1, REP_F64], [1, REP_F32], [1, REP_I32], [11, REP_I64], [7, REP_VALUE], [8, REP_VALUE], [9, REP_VALUE], [2, REP_REF], [10, REP_VALUE], [13, REP_VALUE], [14, REP_REF], [16, REP_VALUE], [20, REP_REF]];
    cases.forEach(([ty, rep], k) => {
      const cg = new CodeGen(unit);
      cg.startLabel("body");
      const out = emitTypeCheckAndUnbox(cg, types, "%v", REP_VALUE, ty, rep);
      if (ty === 20) {
        const ir = cg.lines.join("\n");
        // (A & structural object) | B must retain both preorder tests and the object predicate.
        assert.equal((ir.match(/load i32, ptr .*pre_end/g) ?? []).length, 2);
        assert.match(ir, /and i1 true, %/);
        assert.match(ir, /xor i1 %[^,]+, true/);
      }
      const llt = rep === REP_F64 ? "double" : rep === REP_F32 ? "float" : rep === REP_I32 ? "i32" : rep === REP_REF ? "ptr" : "i64";
      cg.line(`ret ${llt} ${out}`);
      const zero = llt === "double" || llt === "float" ? "0.0" : llt === "ptr" ? "null" : "0";
      unit.define(`f${k}`, { ret: llt, params: ["ptr %iso", "i64 %v"], bare: true }, [ "entry:", ...cg.prologueText(), "  br label %body", ...cg.lines,
        ...(cg.excUsed ? ["exc:", `  ret ${llt} ${zero}`] : []), "}"].join("\n"));
    });
    // boxing i64 is a 1-slot scalar box (not via double); unboxing checks the type number and reads the slot (not via fptosi)
    {
      const cg = new CodeGen(unit);
      cg.startLabel("body");
      const boxed = cg.box("%x", REP_I64);
      const back = emitTypeCheckAndUnbox(cg, types, boxed, REP_VALUE, 11, REP_I64);
      cg.line(`ret i64 ${back}`);
      const body = cg.lines.join("\n");
      assert.match(body, new RegExp(`@"?lithrt_gc_alloc"?\\(ptr %iso, i32 ${TYPE_BOXED_I64}, i32 1, `));
      assert.match(body, /store i64 %x, ptr/);
      assert.match(body, new RegExp(`icmp eq i32 %[\\w.]+, ${TYPE_BOXED_I64}`));
      assert.doesNotMatch(body, /sitofp|fptosi|bitcast i64/);
      unit.define("boxi64", { ret: "i64", params: ["ptr %iso", "i64 %x"], bare: true }, [ "entry:", ...cg.prologueText(), "  br label %body", ...cg.lines,
        ...(cg.excUsed ? ["exc:", "  ret i64 0"] : []), "}"].join("\n"));
    }
    const text = unit.finish("; tc_test\n").llText;
    assert.doesNotMatch(text, /fptosi\.sat\.float/);
    // class preorder ranges and type number tables are program root data; define them here so the module verifies on its own
    const defs = [...text.matchAll(/^(@"lith_[^"]+") = external hidden constant (.*)$/gm)].map((m) => `${m[1]} = hidden constant ${m[2]} zeroinitializer`);
    // branch weight and TBAA metadata are written by UnitBuilder.finish at the end of each unit
    const full = text.replace(/^@"lith_[^"]+" = external hidden constant .*$/gm, "") + defs.join("\n") + "\n";
    const llvm = openLlvm(libllvm);
    try {
      const m = llvm.parse(new TextEncoder().encode(full), "tc_test.ll");
      try { m.verify(); } finally { m.dispose(); }
    } finally {
      llvm.close();
    }
  });
});

// In units with std in the program: trap takes a C string, buffer / string writes check start and range first, concatenation checks null, str.view
// still reads its keep after copying.
describe("m5-registry: bounds checks and keep-alive in std units", () => {
  it("a program without the toString language item: the uncaught exception fallback text is a constant string", async () => {
    const { emitProgRoot } = await import("../src/emit/runtime/m5-program-units.ts");
    const raiseLang = new Map([
      ["throwTypeError", "std:src/values/errors.ts#throwTypeError"],
      ["throwReferenceError", "std:src/values/errors.ts#throwReferenceError"],
      ["throwRangeError", "std:src/values/errors.ts#throwRangeError"],
    ]);
    const view = {
      canonical: (d) => d,
      allClasses: () => [],
      globals: () => [],
      stdGlobalClasses: () => new Map(),
      stdPrototypeMethod: () => undefined,
      langItem: (name) => raiseLang.get(name),
    };
    const root = emitProgRoot({
      view,
      layoutHash: 0x0123456789abcdefn,
      layoutSymbol: "lith_layout_v0123456789abcdef",
      modules: [],
      units: [],
      rt: checkoutRtBindings(),
    }).find((u) => u.name === "prog_root").llText;
    const report = root.slice(root.indexOf("define void @lithprog_report("), root.indexOf("\n}\n", root.indexOf("define void @lithprog_report(")) + 3);
    assert.doesNotMatch(report, /%text = select/);
    assert.match(report, /%line = call ptr @lithrt_string_concat\(ptr %heap, ptr @"lith_str\.[^"]+", ptr @"lith_str\.[^"]+",/);
    assert.match(report, /%complete = icmp ne ptr %line, null/);
    assert.match(report, /%message = select i1 %complete, ptr %line, ptr @"lith_str\.[^"]+"/);
    assert.match(report, /@lithrt_console_log\(ptr %iso, i32 1, ptr %message\)/);
  });
  it("unit compiled from hello.ts with std", async (t) => {
    const { compileSource, FIXTURES } = await import("./support/front-end.mjs");
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { emitDevUnits } = await import("../src/driver/pipeline.ts");
    const layout = { layoutHash: 0x0123456789abcdefn, layoutSymbol: "lith_layout_v0123456789abcdef", abi: checkoutAbi };
    const out = await compileSource(readFileSync(join(FIXTURES, "hello.ts"), "utf8"), ({ stdClosure: true }));
    const all = emitDevUnits(out, layout).map((u) => u.llText).join("\n");
    assert.doesNotMatch(all, /@lithrt_trap\(ptr @"lith_str\./);
    // when the "Uncaught " prefix cannot be allocated the original text is logged, not a fixed fallback.
    assert.match(all, /%complete = icmp ne ptr %line, null/);
    assert.match(all, /%message = select i1 %complete, ptr %line, ptr /);
    assert.match(all, /@lithrt_console_log\(ptr %iso, i32 1, ptr %message\)/);
    const fns = all.split(/^define /m);
    const copy = fns.filter((f) => /call i32 @lithrt_string_copy_(units|ascii)\(/.test(f));
    assert.ok(copy.length > 0, "std has no str.copyUnits / copyAscii");
    for (const f of copy) assert.ok(f.indexOf("icmp ule i32") >= 0 && f.indexOf("icmp ule i32") < f.search(/call i32 @lithrt_string_copy_(units|ascii)\(/), "the start check comes before the copy");
    for (const f of fns.filter((x) => /= call ptr @lithrt_string_concat(_n)?\(/.test(x))) {
      if (f.startsWith('void @lithprog_report(')) {
        // The reporter substitutes a static string for a null conversion result.
        assert.match(f, /%bad = icmp eq ptr %s, null/);
        assert.match(f, /%text = select i1 %bad, ptr @"lith_str\.[^"]+", ptr %s/);
        assert.match(f, /call ptr @lithrt_string_concat\([^\n]*ptr %text,/);
      } else assert.match(f, /icmp ne ptr %[\w.]+, null/);
    }
    // str.alloc* checks the length bound before the saturating conversion; the copy of str.write* takes no Heap* (no allocation before the destination is fully written)
    const allocs = fns.filter((f) => /= call ptr @lithrt_string_alloc_(ascii|units)\(/.test(f));
    assert.ok(allocs.length > 0, "std has no str.allocAscii / allocUnits (join)");
    for (const f of allocs) {
      const check = f.search(/fcmp ole double %[\w.]+, 4294967295\.0/);
      assert.ok(check >= 0 && check < f.search(/= call ptr @lithrt_string_alloc_(ascii|units)\(/), "the length bound check comes before the allocation");
      assert.match(f, /call i32 @lithrt_string_copy_(ascii|units)\(ptr null, /);
    }
  });
});

// The 64-bit tokens of std's lith:internal:runtime go through 8-byte scalar boxes (not double); linear handles are checked non-zero before consumption and the slot is zeroed on consumption.
describe("m5-rt-bindings: 64-bit tokens and linear handles", () => {
  it("units of timers.ts and worker.ts", async (t) => {
    const { compileSource } = await import("./support/front-end.mjs");
    const layout = { layoutHash: 0x0123456789abcdefn, layoutSymbol: "lith_layout_v0123456789abcdef", abi: checkoutAbi };
    const out = await compileSource("import { Worker } from \"lith:worker\";\nexport const W = Worker;\nconst h = setTimeout(() => {}, 1);\nclearTimeout(h);\n", { stdClosure: true }, {}, undefined, ["esnext", "lith.web", "lith"]);
    // Test the complete timers and worker modules, including their exported FFI helpers, independently of application reachability.
    const { devEmitContext } = await import("../src/driver/pipeline.ts");
    const { lowerProgramDev } = await import("../src/mir/pipeline/dev-pipeline.ts");
    const { emitModuleUnit } = await import("../src/emit/runtime/m5-program-units.ts");
    const ctx = devEmitContext(out, layout);
    const modules = lowerProgramDev(ctx.view, out.hirModules);
    const fns = ["std:src/async/timers.ts", "lith:worker"].flatMap(key => {
      const mod = modules.find(m => m.mir1.moduleKey === key);
      assert.ok(mod, key);
      const unit = emitModuleUnit({ ...ctx.view, reachableDefs: undefined }, mod.mir1, mod.instances, ctx.rt, ctx.native);
      return unit.llText.split(/^define /m).slice(1).map(f => f.slice(0, f.indexOf("\n}\n")));
    });
    const calling = (sym) => {
      const hit = fns.filter((f) => f.includes(`@${sym}(`));
      assert.ok(hit.length > 0, `no function calls ${sym}`);
      return hit;
    };
    const box = new RegExp(`@"?lithrt_gc_alloc"?\\(ptr %iso, i32 ${TYPE_BOXED_I64}, i32 1, `);
    for (const f of calling("lithrt_timer_start")) {
      assert.match(f, box);
      assert.doesNotMatch(f, /uitofp i64/);
    }
    for (const f of calling("lithrt_timer_cancel")) assert.doesNotMatch(f, /fptoui\.sat\.i64/);
    for (const f of calling("lithrt_port_open")) assert.match(f, box);
    // linear handles: Detached (payload of workerPost) and OwnedIsolateReference (isolateReferenceRelease)
    for (const sym of ["lithrt_worker_post", "lithrt_isolate_reference_release"]) {
      for (const f of calling(sym)) {
        assert.match(f, /store i64 0, ptr/);
        assert.ok(f.indexOf("store i64 0, ptr") < f.indexOf(`@${sym}(`), `${sym}: write 0 before consuming`);
      }
    }
  });
});

// The selected result type survives until the raw call return is checked.
it("M4 guards boxed closure returns even when the result remains boxed or unused", async () => {
  const { TypeTable } = await import("../src/hir/types/types.ts");
  const { MirBody, MirModule, FK_INIT } = await import("../src/mir/ir/body.ts");
  const { MirBuilder } = await import("../src/mir/ir/build.ts");
  const { legalizeRep } = await import("../src/mir/legalization/m4-legalize-rep.ts");
  const { OP_CALL_CLOSURE, OP_CALL, OP_CLOSURE_STATIC, OP_CONVERT_CHECK, VK_PARAM, MTY_VOID } = await import("../src/mir/ir/ops.ts");
  const t = new TypeTable();
  for (const resultType of [t.internNumber(), t.internLitNumber(1), t.internUnion([t.internNumber(), t.internString()]), t.internUnknown(), t.internVoid()]) {
    for (const mode of ["dynamic", "direct", "proven", "unproven"]) {
      const direct = mode === "direct";
      const body = new MirBody(), mod = new MirModule("test", t), b = new MirBuilder(body, MTY_VOID);
      b.newEntryBlock();
      const returnType = mode === "unproven" ? t.internBoolean() : resultType;
      const callee = mode === "proven" || mode === "unproven"
        ? b.emit(OP_CLOSURE_STATIC, t.internFunc([{params: [], returnType}]), mod.internDef("test#callee"), 0)
        : body.newValue(VK_PARAM, t.internUnknown(), 0);
      body.setValueRep(callee, REP_REF);
      const result = b.emit(direct ? OP_CALL : OP_CALL_CLOSURE, resultType, direct ? mod.internDef("test#callee") : callee, body.allocExtra([0]));
      b.ret(-1);
      const func = { kind: FK_INIT, params: [], env: -1, localSlots: [], body };
      const view = { types: t, canonical: d => d, decl: () => ({ type: t.internFunc([{ params: [], returnType }]) }) };
      legalizeRep(view, { module: mod, func, defKey: "test#init" });
      const checks = body.blockOrder().flatMap(block => body.instsOf(block)).filter(i => body.op(i) === OP_CONVERT_CHECK);
      const needed = !direct && mode !== "proven" && resultType !== t.internUnknown() && resultType !== t.internVoid();
      assert.equal(checks.length, needed ? 1 : 0);
      if (needed) {
        const check = checks[0];
        assert.equal(body.result(check), result);
        assert.equal(body.valueRep(body.a(check)), REP_VALUE);
        assert.equal(body.valueType(body.result(check)), resultType);
        assert.equal(body.op(body.valueDef(body.a(check))), OP_CALL_CLOSURE);
      }
    }
  }
});

it("admitsNullish is false for array/func/never and plain number/boolean emit a single guard", async () => {
  const { TypeTable } = await import("../src/hir/types/types.ts");
  const { REP_BOOL, REP_F64, REP_VALUE } = await import("../src/mir/ir/ops.ts");
  const { admitsNullish } = await import("../src/mir/ir/type-class.ts");
  const { CodeGen } = await import("../src/emit/functions/m5-codegen.ts");
  const { UnitBuilder } = await import("../src/emit/ir/m5-unit.ts");
  const { emitTypeCheck } = await import("../src/emit/functions/m5-type-check.ts");
  const { loadAbiManifest } = await import("../src/emit/runtime/rt-signature.ts");
  const t = new TypeTable();
  const numTy = t.internNumber();
  const boolTy = t.internBoolean();
  const arrTy = t.internArray(numTy);
  const fnTy = t.internFunc([{ params: [], returnType: numTy }]);
  const neverTy = t.internNever();
  const unionNonNull = t.internUnion([arrTy, fnTy]);
  const unionNull = t.internUnion([arrTy, t.internNull()]);

  assert.equal(admitsNullish(t, arrTy), false);
  assert.equal(admitsNullish(t, fnTy), false);
  assert.equal(admitsNullish(t, neverTy), false);
  assert.equal(admitsNullish(t, unionNonNull), false);
  assert.equal(admitsNullish(t, unionNull), true);

  const unit = new UnitBuilder("guard_dedup", loadAbiManifest(checkoutAbi), checkoutRtBindings);
  const cgNum = new CodeGen(unit);
  emitTypeCheck(cgNum, t, "%v", REP_VALUE, numTy, REP_F64);
  const numGuards = cgNum.lines.filter((l) => l.includes("br i1")).length;
  assert.equal(numGuards, 1, "plain number -> REP_F64 should emit one guard branch, not duplicate");

  const cgBool = new CodeGen(unit);
  emitTypeCheck(cgBool, t, "%v", REP_VALUE, boolTy, REP_BOOL);
  const boolGuards = cgBool.lines.filter((l) => l.includes("br i1")).length;
  assert.equal(boolGuards, 1, "plain boolean -> REP_BOOL should emit one guard branch, not duplicate");
});
