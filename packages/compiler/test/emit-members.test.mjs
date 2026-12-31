// Member tables of the program root (m5-members.ts): checks emission of the property tables, reflection table and instanceof value table.
// End-to-end behavior is in test/fixtures/dev/meta-members.ts (compared with Node); this checks the branches end to end cannot reach.

import { checkoutAbi, checkoutRtBindings } from "./support/rt-table.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { FUNCTION_OWN_PROTOTYPE, HF_READ_ONLY, HF_STATIC, IMMORTAL_COUNT, TYPE_ASCII_STRING, TYPE_UTF8_STRING, TYPE_UTF16_STRING, TYPE_BIGINT, TYPE_BOXED_I64, TYPE_ID_MASK } from "../src/emit/ir/m5-abi.gen.ts";
import { emitDevUnits } from "../src/driver/pipeline.ts";
import { ownRows, typeMembers } from "../src/emit/objects/m5-members.ts";
import { propFn } from "../src/emit/objects/m5-tables.ts";
import { NUM_PRE, NUM_PRE_END, NUM_TYID, UnitBuilder } from "../src/emit/ir/m5-unit.ts";
import { emitModuleUnit, emitProgRoot } from "../src/emit/runtime/m5-program-units.ts";
import { hash16, llGlobal, sym } from "../src/emit/ir/m5-mangle.ts";
import { bindNativeApps } from "../src/emit/runtime/m5-native-app.ts";
import { classIndexOf, programViewOf } from "../src/mir/ir/program-view.ts";
import { lowerProgramDev } from "../src/mir/pipeline/dev-pipeline.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { PLATFORM_MODULE_TABLE } from "../src/fe/spec/module-keys.ts";
import { compileSource } from "./support/front-end.mjs";

const FAKE_LAYOUT = { layoutHash: 0x0123456789abcdefn, layoutSymbol: "lith_layout_v0123456789abcdef", abi: checkoutAbi };

/** Text of one function definition in the program root. */
function defineOf(llText, symbol) {
  const start = llText.indexOf(`define hidden i64 @"${symbol}"(`);
  assert.ok(start >= 0, `${symbol} is not in the program root`);
  return llText.slice(start, llText.indexOf("\n}", start));
}

it("the shape symbol table carries physical field slots; an empty shape also reserves a slot for ext", () => {
  const unit = new UnitBuilder("layout");
  const shape = unit.useShape("xy", ["x", "y"]);
  assert.equal(shape.slotCount, 3);
  assert.deepEqual(shape.fields, [
    { name: "x", slot: 1 },
    { name: "y", slot: 2 },
  ]);
  assert.equal(unit.useShape("", []).slotCount, 1);
});

const rootText = (units) => units.filter((u) => u.root).map((u) => u.llText).join("\n");

describe("m5-members: member table of the program root", () => {
  it("this level orders physical slots by references then scalars; inherited offsets and member declaration order stay stable", async () => {
    const src = [
      "class Parent { n = 1; s = 's'; }",
      "class Child extends Parent { b = true; t = 't'; }",
      "const c = new Child(); console.log(c.n, c.s, c.b, c.t);",
    ].join("\n");
    const fe = await compileSource(src, ({ stdClosure: true }));
    const view = programViewOf(fe.program, fe.std?.index.lang, fe.hirModules);
    const fields = (name) => view.allClasses().find((c) => c.name === name).fields.map((f) => [f.name, f.slot]);
    assert.deepEqual(fields("Parent"), [["n", 2], ["s", 1]]);
    assert.deepEqual(fields("Child"), [["n", 2], ["s", 1], ["b", 4], ["t", 3]]);
    const child = view.allClasses().find((c) => c.name === "Child");
    assert.deepEqual(child.fields.map((f) => [f.name, f.mayBeUninitialized]),
      [["n", false], ["s", false], ["b", false], ["t", false]],
      "clean base ctor + definite init gives derived scalar fields raw storage");
    const root = rootText(emitDevUnits(fe, FAKE_LAYOUT));
    for (const [name, slot] of fields("Child")) {
      assert.match(root, new RegExp('lith_slot\\.[0-9a-f]{16}\\.' + hash16(name) + '" = hidden constant i32 ' + slot + '\\b'));
    }
  });

  it("indexes built-in Error identities once per program view", async () => {
    const fe = await compileSource(
      "class Child extends TypeError {} class Grandchild extends Child {} console.log(new Grandchild().name);",
      ({ stdClosure: true }),
    );
    const lib = fe.std.index.lib;
    const reads = [];
    const view = programViewOf(fe.program, fe.std.index.lang, fe.hirModules, Object.assign(new Map(lib), {
      // the table of the library's objects reads their names from the same index
      get(name) { if (name.endsWith("Error")) reads.push(name); return lib.get(name); },
    }));
    const classes = view.allClasses();
    for (const name of ["Child", "Grandchild"]) {
      const cls = classes.find((c) => c.name === name);
      assert.equal(cls.fields.find((f) => f.name === "name").inherited.value, "TypeError");
      assert.equal(view.classInfo(cls.defKey), cls);
    }
    assert.equal(reads.length, 9);
    assert.equal(new Set(reads).size, 9);
  });

  it("named in-operator tables route all heap primitive encodings to the TypeError exit", async () => {
    const fe = await compileSource("export function has(o: object) { return 'size' in o; }", ({ stdClosure: true }));
    const view = programViewOf(fe.program, fe.std.index.lang, fe.hirModules);
    const input = { view, classes: [], shapes: [], closures: [], classValueClosures: [], classValues: new Map(), globalSlot: new Map(), nativeClasses: new Map() };
    const fn = propFn(new UnitBuilder("prog_root", checkoutRtBindings()), input, "test_has", "has", "size");
    for (const tid of [TYPE_ASCII_STRING, TYPE_UTF8_STRING, TYPE_UTF16_STRING, TYPE_BIGINT, TYPE_BOXED_I64]) {
      assert.ok(fn.includes(`i32 ${tid}, label %nonobj`));
    }
    assert.match(fn, /nonobj:\n\s+call void @"lith_cg_type_error"/);
  });

  it("instanceof value table: when the right side is not a class value a function gets false, others throw TypeError as V8 does", async () => {
    // the right operand's static type is a class, so a non-callable value can only come through a type lie (checked at the read); only checked at the emission level
    const src = "class D {}\nfunction isA(x: unknown, k: typeof D): boolean { return x instanceof k; }\nconsole.log(isA(new D(), D));\n";
    const units = emitDevUnits(await compileSource(src, ({ stdClosure: true })), FAKE_LAYOUT);
    const fn = defineOf(rootText(units), "lith_instanceof_value");
    const miss = fn.slice(fn.indexOf("\nmiss:"));
    assert.match(miss, /call zeroext i1 @lithrt_value_is_function\(ptr %heap, i64 %self\)/);
    assert.match(miss, /\nfn:\n {2}ret i64 2\n/, "a function (non-class function without prototype) gives false");
    assert.match(miss, /@lithrt_value_is_string\(i64 %self\)/, "a string is a primitive");
    assert.match(miss, /@lithrt_value_is_bigint\(i64 %self\)/, "a BigInt is a primitive");
    const raised = [...fn.matchAll(/call void @"lith_cg_raise"\(ptr %iso, i32 0, ptr (@"[^"]+")\)/g)].map((m) => m[1]);
    assert.equal(raised.length, 2, "non-callable objects and primitives each throw their own TypeError");
    const root = rootText(units);
    for (const msg of ["Right-hand side of 'instanceof' is not callable", "Right-hand side of 'instanceof' is not an object"]) {
      assert.ok(root.includes(msg), `the program root has the message ${msg}`);
    }
  });

  it("TypeInfo.members and the property read table read the same member: a method using this in a literal class is one @lith_sclo everywhere", async () => {
    const src = "const o = { a: 1, m(): number { return this.a; } };\nconsole.log(Object.values(o).length, typeof o.m);\nconst f = o.m;\nconsole.log(f.call(o));\n";
    const units = emitDevUnits(await compileSource(src, ({ stdClosure: true })), FAKE_LAYOUT);
    const root = rootText(units);
    // member rows of the literal class: a (data), m (method: MEMBER_METHOD = 2, without MEMBER_HIDDEN, value is the static closure)
    const row = [...root.matchAll(/@class\.members\.\d+ = private constant \[2 x [^\]]+\] \[([^\n]*)\]/g)].map((m) => m[1]).find((r) => /i32 0, i32 2, ptr null, ptr null, i64 ptrtoint/.test(r));
    assert.ok(row, "the literal class member table carries the static closure of method m");
    const sclos = new Set([...row.matchAll(/ptrtoint \(ptr (@"?lith_sclo\.[0-9a-f]{16}"?) to i64\)/g)].map((m) => m[1]));
    assert.equal(sclos.size, 1, "the member table yields the static closure of method m");
    assert.ok(!root.includes("lith_meta_get") && !root.includes("lith_object_keys"), "the program root has no reflection table dispatched by type number");
    const [sclo] = sclos;
    assert.match(root, new RegExp(`${sclo.replace(/[.$"]/g, "\\$&")} = hidden constant`), "the static closure is defined in the program root");
  });

  it("member table: class rows list visible fields (with slots), accessors and methods (MEMBER_HIDDEN), shape rows list properties, closure rows have FunctionInfo", async () => {
    const src = "class P { x = 1; #h = 2; get g(): number { return this.x + this.#h; } m(): number { return this.x; } }\nconst o = { a: 1, b: 2 };\nfunction add(a: number, b: number): number { return a + b; }\nconst f: unknown = add;\nconst arrow: unknown = (a: number, b: number, c: number): number => a + b + c;\nconsole.log(new P().g, o.a, typeof f, typeof arrow);\n";
    const root = rootText(emitDevUnits(await compileSource(src, ({ stdClosure: true })), FAKE_LAYOUT));
    const rows = [...root.matchAll(/@class\.members\.\d+ = private constant \[(\d+) x \{ ptr, i32, i32, ptr, ptr, i64, ptr, ptr \}\] \[([^\n]*)\]/g)];
    // P: x (slot 1, data), g (getter 4 | MEMBER_HIDDEN 256, the getter is its selector adapter entry), m (method 2 | 256); `#h` is not in the table
    const p = rows.find((r) => r[1] === "3" && /i32 260, ptr null, ptr null, i64 0, ptr @"?lith_mthunk\./.test(r[2]) && /i32 258, ptr null/.test(r[2]));
    assert.ok(p, "member table of P");
    // x: number cannot be deleted (type without undefined, MEMBER_NON_CONFIGURABLE = 128)
    assert.match(p[2], /ptr @member\.name\.\d+, i32 1, i32 128, ptr null/);
    assert.match(root, /@shape\.members\.\d+ = private constant \[2 x /);
    assert.match(root, new RegExp(String.raw`@closure\.fn\.\d+ = private constant \{ ptr, i32, i32 \} \{ ptr @member\.name\.\d+, i32 2, i32 ${FUNCTION_OWN_PROTOTYPE} \}`), "add has length 2 and the FUNCTION_OWN_PROTOTYPE flag");
    assert.match(root, /@closure\.fn\.\d+ = private constant \{ ptr, i32, i32 \} \{ ptr @member\.name\.\d+, i32 3, i32 0 \}/, "the arrow function has length 3 and no own prototype");
  });

  it("@reflect members have trampolines: field writes go through the property write table (by declared type), getters / methods call the existing adapter entries, methods have one more value row, static members are in the class value row (m5-reflect.ts)", async () => {
    const src = [
      'import { reflect } from "lith:reflect";',
      "class B { b = 1; }",
      "class Q { @reflect item: B = new B(); @reflect readonly r = 5; @reflect get g(): number { return 1; } @reflect m(a: number): number { return a; } plain = 2;",
      "  @reflect static count = 0; @reflect static make(): Q { return new Q(); } }",
      "const C: unknown = Q;",
      "console.log(new Q().m(1), new Q().plain, typeof C);",
    ].join("\n");
    const root = rootText(emitDevUnits(await compileSource(src, ({ stdClosure: true }), {}, undefined, ["esnext", "lith.web", "lith"]), FAKE_LAYOUT));
    const nameOf = (at) => root.match(new RegExp(`${at.replace(/\./g, "\\.")} = private unnamed_addr constant [^\n]*c"([^"]*)"`))?.[1];
    // field item: MEMBER_REFLECT (16) with write trampoline; readonly r: 16 | MEMBER_READONLY (1); getter g: 4 | 16; method m: 2 | 16 and 4 | 16
    // MEMBER_NON_CONFIGURABLE (128, the field cannot be deleted) is unrelated to trampolines and removed before comparing
    const rows = [...root.matchAll(/ptr (@member\.name\.\d+), i32 \d+, i32 (\d+), ptr (@"lith_rmeth\.[^"]+")/g)].map((r) => [nameOf(r[1]), Number(r[2]) & ~128]);
    for (const want of [["item", 16], ["r", 17], ["g", 20], ["m", 18], ["m", 20], ["count", 16], ["count", 20], ["make", 18], ["make", 20]]) {
      assert.ok(rows.some((r) => r[0] === want[0] && r[1] === want[1]), `member row ${want[0]} flags ${want[1]}: ${JSON.stringify(rows)}`);
    }
    assert.ok(!rows.some((r) => r[0] === "plain"), "a field without @reflect has no trampoline");
    // the field write trampoline calls the property write table, which type-checks reference fields (no longer stores an object of another class into the slot)
    const pset = root.slice(root.indexOf(`define hidden i32 @"${sym.prop("set", "item")}"(`));
    assert.ok(pset.length > 0 && root.includes(`call i32 @"${sym.prop("set", "item")}"(ptr %iso, i64 %recv, i64 %v)`));
    assert.match(pset.slice(0, pset.indexOf("\n}")), /lith_pre\./, "the write of item is checked against the preorder range of class B");
    // the read table for taking a method value lands on the static closure; static field reads and writes use the property table of the class value row
    assert.ok(root.includes(`call i64 @"${sym.prop("get", "m")}"(ptr %iso, i64 %recv)`));
    assert.ok(root.includes(`call i64 @"${sym.prop("get", "count")}"(ptr %iso, i64 %recv)`));
  });

  it("fields of a native class (ObjectKind::Native) are read only at manifest offsets and every write is a TypeError, never at SlotObject slot offsets", () => {
    // unreachable end to end (classes of lith:internal:system do not enter the class table today), checked at emission level with a minimal class view
    const field = (name, slot) => ({ name, ownerDef: "lith:internal:system#FileStat", slot, type: 0, mixed: false, hidden: false });
    const fields = [field("size", 0), field("dev", 1)];
    const cls = { defKey: "lith:internal:system#FileStat", moduleKey: "lith:internal:system", name: "FileStat", superDef: undefined, fields, ctorDefKey: undefined, methods: [], accessors: [], literalKeys: undefined, index: classIndexOf(fields, [], []) };
    const view = { canonical: (d) => d, langItem: () => undefined, stdPrototypeMethod: () => undefined };
    const nf = (name, repr, offset) => ({ name, kind: "number", repr, offset, readonly: true });
    const input = {
      view, classes: [{ cls, typeId: 21, pre: 1, preEnd: 2 }], shapes: [], closures: [], classValueClosures: [], classValues: new Map(), globalSlot: new Map(),
      nativeClasses: new Map([["lith:internal:system#FileStat", { fields: new Map([["size", nf("size", "f64", 16)], ["dev", nf("dev", "u64", 24)]]), builtinTypeId: undefined, typeName: "lith:internal:system.FileStat" }]]),
    };
    const unit = new UnitBuilder("prog_root", checkoutRtBindings());
    const get = propFn(unit, input, "lith_pg.size", "get", "size");
    assert.match(get, /getelementptr inbounds i8, ptr %p, i64 16\n\s+%\S+ = load double/, "size is read as f64 at manifest offset 16");
    const dev = propFn(unit, input, "lith_pg.dev", "get", "dev");
    assert.doesNotMatch(dev, /load i64, ptr/, "a u64 field cannot be read and is not read as a slot");
    assert.match(dev, /call void @"lith_cg_raise"\(ptr %iso, i32 0, ptr @/, "reading dev throws TypeError");
    const set = propFn(unit, input, "lith_ps.size", "set", "size");
    assert.doesNotMatch(set, /i32 21, label/, "the native class is not in the write table (a write throws TypeError)");
    assert.doesNotMatch(set, /store i64/);
    // `in` and TypeInfo.members (Object.keys) are the same set: a native field that cannot be read is not an own key; member rows are read at manifest offsets
    const members = typeMembers(input, cls);
    assert.deepEqual(members.map((m) => [m.kind, m.name, m.kind === "native" ? m.field.offset : -1]), [["native", "size", 16]], "the member table only has size, read at manifest offset 16");
    assert.deepEqual(ownRows(input, "size").map((r) => r.typeId), [21], "size is readable: in is true");
    assert.deepEqual(ownRows(input, "dev"), [], "dev (u64) is unreadable: in is false");
  });

  it("Opaque of lith:internal:system binds to the runtime's TYPE_OPAQUE (16): no generated type row, type number / preorder range land on the built-in row, toString dispatch has this row", async () => {
    // unreachable end to end (classes of lith:internal:system do not enter m4's class table today): take the ProgramView of a real program and emit the program root directly
    const src = 'import { watch } from "lith:fs";\nconsole.log(typeof watch);\n';
    const fe = await compileSource(src, ({ stdClosure: true }), {}, undefined, ["esnext", "lith.web", "lith"]);
    const view = programViewOf(fe.program, fe.std?.index.lang, fe.hirModules);
    const opaque = view.allClasses().find((c) => c.moduleKey === PLATFORM_MODULE_TABLE.get("lith:internal:system")?.moduleKey && c.name === "Opaque");
    assert.ok(opaque, "the program has the Opaque class of lith:internal:system");
    // the manifest binds the type of an `opaque` parameter to TYPE_OPAQUE (bindNativeApps matches the declared parameter type structurally); today those type references carry a `$local.`
    // path that does not match the class table, so the binding result is given directly here to check how the program root uses it
    const native = { entries: new Map(), classes: new Map([[opaque.defKey, { fields: new Map(), builtinTypeId: 16, typeName: undefined }]]) };
    const d = opaque.defKey;
    const symbols = {
      unit: "t", definedFunctions: [], referencedExternals: [], propTables: [], closureTypes: [], shapes: [], staticClosures: [], classValues: [], requiredRtEntries: [],
      referencedNumberSymbols: [[NUM_TYID, sym.tyid(d)], [NUM_PRE, sym.pre(d)], [NUM_PRE_END, sym.preEnd(d)]].map(([kind, symbol]) => ({ kind, defKey: d, field: "", symbol })),
      dispatchTables: [{ symbol: sym.dispatch("toString", 0), selector: "toString", argc: 0 }],
    };
    const root = rootText(emitProgRoot({ view, layoutHash: 1n, layoutSymbol: "lith_layout_v1", modules: [], units: [symbols], nativeClasses: native.classes, rt: checkoutRtBindings() }));
    assert.match(root, new RegExp(`@"?${sym.tyid(d).replace(/\./g, "\\.")}"? = hidden global i32 16\\b`), "the type number of Opaque is 16");
    const pre = Number(root.match(new RegExp(`@"?${sym.pre(d).replace(/\./g, "\\.")}"? = hidden global i32 (\\d+)`))[1]);
    const end = Number(root.match(new RegExp(`@"?${sym.preEnd(d).replace(/\./g, "\\.")}"? = hidden global i32 (\\d+)`))[1]);
    assert.ok(pre >= 1 && end === pre + 1, "Opaque has its own preorder range");
    const infos = root.slice(root.search(/@"?lith_type_infos"? = hidden constant/));
    const row16 = infos.split("\n")[1 + 16];
    assert.match(row16, new RegExp(`\\{ i32 0, i32 0, i32 0, ptr null, ptr null, i32 ${pre}, i32 ${end},`), "builtin row 16 carries this preorder range");
    assert.doesNotMatch(root, /@class\.name\.\d+ = .*c"Opaque/, "no generated type row is emitted for Opaque");
    assert.match(defineOf(root, sym.dispatch("toString", 0)), /\bi32 16, label %d16\b/, "the toString dispatch table has a TYPE_OPAQUE row (dev is a switch too)");

    // two native modules each with an opaque handle class share row 16 (no repeated `i32 16` branch, same preorder range); the runtime gives the class name
    const other = view.allClasses().find((c) => c.moduleKey === opaque.moduleKey && c.name === "DirectoryWatcher");
    assert.ok(other, "the DirectoryWatcher class of lith:internal:system");
    const two = new Map([[opaque.defKey, { fields: new Map(), builtinTypeId: 16, typeName: undefined }], [other.defKey, { fields: new Map(), builtinTypeId: 16, typeName: undefined }]]);
    const sym2 = { ...symbols, referencedNumberSymbols: [...symbols.referencedNumberSymbols, ...[[NUM_PRE, sym.pre(other.defKey)], [NUM_PRE_END, sym.preEnd(other.defKey)]].map(([kind, symbol]) => ({ kind, defKey: other.defKey, field: "", symbol }))] };
    const root2 = rootText(emitProgRoot({ view, layoutHash: 1n, layoutSymbol: "lith_layout_v1", modules: [], units: [sym2], nativeClasses: two, rt: checkoutRtBindings() }));
    const ds = defineOf(root2, sym.dispatch("toString", 0));
    assert.ok((ds.match(/\bi32 16, label %d16\b/g) ?? []).length <= 1, "at most one TYPE_OPAQUE row in the dispatch table");
    const preOf = (d) => Number(root2.match(new RegExp(`@"?${sym.pre(d).replace(/\./g, "\\.")}"? = hidden global i32 (\\d+)`))[1]);
    assert.equal(preOf(opaque.defKey), preOf(other.defKey), "the two classes share one preorder range");
    // the class name of TYPE_OPAQUE comes from the runtime (class_name in object/ext.rs via the vtable's type name): the program root has no class name table
    assert.ok(!root2.includes("lith_meta_class_name"), "no class name table");
  });

  it("emits the default closure entry for a bodiless lith:internal:system function", async () => {
    const fe = await compileSource('console.log(new Intl.NumberFormat("en", { style: "currency", currency: "EUR" }).format(1));', ({ stdClosure: true }), {}, undefined, ["esnext", "lith.web", "lith"]);
    const view = programViewOf(fe.program, fe.std?.index.lang, fe.hirModules);
    const moduleKey = PLATFORM_MODULE_TABLE.get("lith:internal:system").moduleKey;
    const target = { module: "lith:internal:system", name: "intlNumberCurrencyDigits", symbol: "lithapp_lith_intl_number_currency_digits", paramKinds: ["string"], resultKind: "number", className: undefined, isStatic: false, isCtor: false };
    const native = bindNativeApps(view, [target], [], () => moduleKey);
    const [[def]] = native.entries;
    const unit = emitModuleUnit(view, { moduleKey }, [], checkoutRtBindings(), native);
    const thunk = unit.llText.split(`define weak_odr hidden i64 @"${sym.cthunk(view.canonical(def), "default")}"`)[1];
    assert.ok(thunk, "the static closure has a linker-visible entry");
    assert.ok(thunk.split("\n}")[0].includes(`call { double, i1 } @"${sym.fn(def)}"`));
  });

  it("the type row of a native class carries the lith-macros qualified name lith:native:<name>.<Class> (native_name: lithrt_native_type finds the row by it, else allocation reports native class is missing) and the JS class name", async () => {
    const src = 'import { open } from "lith:fs";\nconsole.log(typeof open);\n';
    const fe = await compileSource(src, ({ stdClosure: true }), {}, undefined, ["esnext", "lith.web", "lith"]);
    const view = programViewOf(fe.program, fe.std?.index.lang, fe.hirModules);
    const classes = [{ module: "lith:internal:system", name: "FileDescriptor", fields: [] }];
    const native = bindNativeApps(view, [], classes, (s) => PLATFORM_MODULE_TABLE.get(s)?.moduleKey);
    const def = [...native.classes.keys()][0];
    assert.equal(native.classes.get(def)?.typeName, "lith:internal:system.FileDescriptor");
    const symbols = { unit: "t", definedFunctions: [], referencedExternals: [], referencedNumberSymbols: [], dispatchTables: [], propTables: [], closureTypes: [], shapes: [], staticClosures: [], classValues: [], requiredRtEntries: [] };
    const root = rootText(emitProgRoot({ view, layoutHash: 1n, layoutSymbol: "lith_layout_v1", modules: [], units: [symbols], nativeClasses: native.classes, rt: checkoutRtBindings() }));
    // TypeInfo.native_name is the qualified name (lithrt_native_type finds the row by it), name is the JS class name (the runtime's className reads it)
    const row = root.match(/\{ i32 5, i32 0, i32 0, ptr null, ptr (@class\.name\.\d+),.* ptr (@class\.native\.\d+) \}/);
    assert.ok(row, "there is an ObjectKind::Native row");
    assert.match(root, new RegExp(`${row[2].replace(/\./g, "\\.")} = .*c"lith:internal:system\\.FileDescriptor"`));
    assert.match(root, new RegExp(`${row[1].replace(/\./g, "\\.")} = .*c"FileDescriptor"`));
    // A native row has no TS slots, so the root builds no slot-kind array for it (slot_count 0, slot_kinds null)
    const k = row[1].match(/\d+$/)[0];
    assert.doesNotMatch(root, new RegExp(`@class\\.kinds\\.${k} =`), "no slot kind table is emitted for native classes");
  });
});

// Object.freeze sets HF_READ_ONLY, the flag that data in constant storage has too. A #private field is written without
// looking at it, which is only right while no instance of a class is ever put into constant storage.
const CELLS = `
class Cell { #n = 1; open = 1; hide(v: number): void { this.#n = v; } show(v: number): void { this.open = v; } get n(): number { return this.#n; } }
class Unit { static #count = 0; static readonly one = new Unit(); #tag = "t"; retag(t: string): void { this.#tag = t; Unit.#count++; } get tag(): string { return this.#tag + Unit.#count; } }
const cells = [new Cell(), new Cell()] as const;
const literal = { a: 1, big: 123456789012345678901234567890n, f: Cell };
export const five = (x: unknown): 5n => x as 5n;
export function run(c: Cell, u: Unit): void { c.hide(2); c.show(3); u.retag("é"); console.log(c.n, u.tag, literal, cells); }
run(cells[0], Unit.one);`;

describe("frozen objects and constant storage", () => {
  let compiled;
  const cells = () => compiled ??= compileSource(CELLS, { stdClosure: true });

  it("only strings, bigints and closures are read-only from birth", async () => {
    const fe = await cells();
    for (const lower of [lowerProgramDev, releaseLowering()]) {
      const seen = { string: 0, bigint: 0, closure: 0 };
      for (const unit of emitDevUnits(fe, FAKE_LAYOUT, lower)) {
        for (const [line, name, flags] of unit.llText.matchAll(new RegExp(`^(@\\S+) = [^\\n]*\\{ i32 ${IMMORTAL_COUNT}, i32 (\\d+)[,} ][^\\n]*`, "gm"))) {
          assert.equal(Number(flags) & HF_STATIC, HF_STATIC, line.slice(0, 200));
          assert.equal(Number(flags) & HF_READ_ONLY, HF_READ_ONLY, line.slice(0, 200));
          const type = Number(flags) & TYPE_ID_MASK;
          if (type === TYPE_ASCII_STRING || type === TYPE_UTF16_STRING) seen.string++;
          else if (type === TYPE_BIGINT) seen.bigint++;
          else {
            assert.match(name, /^@"?lith_sclo\./, line.slice(0, 200));
            seen.closure++;
          }
        }
      }
      assert.ok(seen.string > 0 && seen.bigint > 0 && seen.closure > 0, JSON.stringify(seen));
    }
  });

  it("a write of a #private field does not test the flag, a write of a public one does", async () => {
    const fe = await cells();
    for (const [lower, hot] of [[lowerProgramDev, false], [lowerProgramDev, true], [releaseLowering(), false]]) {
      const ll = emitDevUnits(fe, { ...FAKE_LAYOUT, hot }, lower).find((u) => u.llText.includes('source_filename = "demo:main.ts"')).llText;
      const body = (method) => {
        const def = [...ll.matchAll(/^define [^\n]*\n[^]*?^}/gm)].map((m) => m[0]).find((d) => {
          const head = d.slice(0, d.indexOf("\n"));
          return [sym.fnImpl(`demo:main.ts#${method}`, 0), sym.fn(`demo:main.ts#${method}`)].some((s) => head.includes(`${llGlobal(s)}(`)) && !d.includes("musttail");
        });
        assert.ok(def, method);
        return def;
      };
      const tested = new RegExp(`and i32 %\\w+, ${HF_READ_ONLY | HF_STATIC}\\b`);
      assert.doesNotMatch(body("Cell.hide"), tested);
      assert.doesNotMatch(body("Unit.retag"), tested);
      assert.match(body("Cell.show"), tested);
    }
  });
});
