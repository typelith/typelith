// @typelith/compiler/emit: binding emission for native app modules (`lith:internal:system` etc., Rust `#[lith::export]` / `#[lith::methods]`).
// The program only has declarations of these modules (`internal-system.d.ts`, taken in by std); functions and class methods are `lithapp_*` entries in liblith.a. The source of truth is
// the manifest rows shipped with liblith.a (written into the archive by lith-macros native.rs, read by the driver's prefix.ts):
//   `{k:"fn", m:"lith:native:<name>", rt:1, abi:"status-out", sym, name, params:[{name,type}], result, class?, static?, constructor?}`
//   `{k:"class", m, rt:1, name, size, align, dataOffset, fields:[{name, type, offset, readonly}]}`
// Declarations match entries structurally, never by guessing symbol names: a function is the top-level declaration `name` in the native module; a method is the same-named method of the class
// `class` (ClassView.name) in that module (ClassView.methods; the manifest `static` agrees with the declaration's isStatic; static methods have no receiver).
// Calling convention ("status-out", native_entry! in lith-core kernel/entry.rs):
//   `Status lithapp_X(iso: *mut Isolate, args: *const Value, argc: u32, out: *mut Value)`;
// all arguments are managed Values of the current isolate (args[0] of an instance method is the receiver) in an array on the caller's stack (conservative stack scanning roots them); out is read only on success.
// For every bound declaration the back end defines a direct entry `lithfn_<DefKeyHash>` in the unit of its module (signature as ordinary direct entries, calleeSig)
// that boxes the arguments, calls the entry and checked-unboxes by the declared return type (R1 / R1'); a non-zero status means an exception is pending on the isolate (else TypeError).
// Classes with a manifest class row are native classes: the program root emits an `ObjectKind::Native` type row (named after the class; lithrt_native_type finds it by name).
// `"abi": "scalar"` (lith-macros #[lith::fast]): `R lithapp_X(ptr data, <C scalar>…)`. The first argument of an instance method is the
// receiver's data area (object pointer + dataOffset of the manifest class row, as native field reads); the rest are i32 / u32 / i64 / f64 / bool or a one-register byte window Value;
// no boxing, argument array or out slot. The first argument is a failure flag (i8): on Err or panic the entry sets the exception on the isolate (as status-out) and sets it to 1,
// and the direct entry checks it and takes the exception exit. Integer arguments are checked by the decoding rules of status-out (finite, integral, in range), else the same TypeError.
// Applies to any app module; no package names are recognized.

import { readOnlyDataSection } from "../../driver/toolchain/toolchain.ts";
import { compareLex, makeDefKey, type ModuleKey } from "../../hir/ids.ts";
import { calleeSig, type DirectSig } from "../../mir/legalization/m4-legalize-rep.ts";
import { MTY_STRING, REP_BOOL, REP_F64, REP_I32, REP_REF, REP_U32, REP_VALUE, REP_VOID } from "../../mir/ir/ops.ts";
import type { ProgramView } from "../../mir/ir/program-view.ts";
import { classDefOf, funcSigOf } from "../../mir/ir/type-class.ts";
import { emitTypeCheckAndUnbox } from "../functions/m5-type-check.ts";
import { outSlotLl } from "./m5-rt-bindings.ts";
import { INT_TYPES, projectionName, type AbiRecord } from "./rt-signature.ts";
import { callStdDef, callLangItem, langValue } from "../objects/m5-members.ts";
import { DECL_FUNC, DECL_METHOD } from "../../hir/tree/segment.ts";
import { LL_RUNTIME_SYMBOL, LL_RUNTIME_SYMBOLS, TYPE_OPAQUE } from "../ir/m5-abi.gen.ts";
import { i64Lit, CodeGen } from "../functions/m5-codegen.ts";
import { llGlobal, llStr, sym } from "../ir/m5-mangle.ts";
import { nativeCtorEntry } from "../../mir/ir/program-view.ts";
import { RAISE_TYPE_ERROR } from "../ir/m5-support.ts";
import { llBytes, type UnitBuilder, type UnitSymbolTable } from "../ir/m5-unit.ts";

const UTF8_ENCODER = new TextEncoder();

/** C types of `"abi": "scalar"` (the result may also be void). */
export type ScalarType = "i32" | "u32" | "i64" | "f64" | "bool" | "void";

/** A manifest fn row (only `rt:1` with `abi:"status-out"` or `"scalar"`). */
export interface NativeAppFn {
  /** Specifier of the app module (`lith:internal:system`). */
  readonly module: string;
  readonly symbol: string;
  readonly name: string;
  /** The `kind` of each manifest parameter (without the receiver of instance methods). */
  readonly paramKinds: readonly string[];
  /** The `kind` of the manifest result (the class of an opaque handle may appear only in results). */
  readonly resultKind: string;
  /** Result after unwrapping completion and optionality. */
  readonly payloadKind?: string;
  readonly abiFingerprint?: string;
  readonly record?: AbiRecord | undefined;
  readonly completion?: boolean;
  readonly recordPort?: boolean;
  readonly requiresProjection?: boolean;
  readonly paramWidths?: readonly number[];
  readonly className: string | undefined;
  readonly isStatic: boolean;
  readonly isCtor: boolean;
  /** The Intl data feature group the entry reads (`intl` of the manifest row, `#[lith::export(intl = "…")]`); undefined for entries reading no Intl data. */
  readonly intlGroup?: string | undefined;
  /** `"abi": "scalar"` entries: C types of the parameters (without receiver) and the result; status-out entries have none. */
  readonly scalar?: { readonly params: readonly (ScalarType | "bytes")[]; readonly result: ScalarType } | undefined;
}

/** A manifest class row. */
export interface NativeAppClass {
  readonly nativeModule?: string | undefined;
  readonly module: string;
  readonly name: string;
  /** Offset of the data area in the object (lith-core `data_offset`): the receiver argument of scalar entries. */
  readonly dataOffset: number;
  readonly fields: readonly NativeField[];
}

/** A scalar field of a native class (manifest fields: offset from the object header, `kind` is bool / number, numbers carry the Rust `repr`). */
export interface NativeField {
  readonly name: string;
  readonly kind: string;
  readonly repr: string | undefined;
  readonly offset: number;
  readonly readonly: boolean;
}

/**
 * `Opaque.toString()`: an opaque handle (manifest `opaque`, runtime TYPE_OPAQUE; String(o) / o.toString() is the Rust type name)
 * is declared as class `Opaque` in the app module; its `toString` has no manifest row and is implemented by the runtime entry `lithrt_opaque_class_name`.
 */
export const OPAQUE_TO_STRING = { opaqueToString: true } as const;
function streamWrapper(kind: string): string | undefined {
  switch (kind) {
    case "stream": return "nativeStream";
    case "reader": return "nativeReader";
    case "sink": return "nativeSink";
    case "writer": return "nativeWriter";
    default: return undefined;
  }
}

export type NativeTarget = (NativeAppFn & { readonly resultWrapper: string | undefined; readonly projection?: string | undefined; readonly dataOffset?: number | undefined }) | typeof OPAQUE_TO_STRING;

/**
 * A native class (objects allocated by Rust, not SlotObject): `fields` are the manifest fields (read by offset and width, loadNativeField); `builtinTypeId`
 * is the fixed built-in type number it is bound to: a class of an opaque handle (the type of a parameter the manifest marks `opaque`) is the runtime's TYPE_OPAQUE and gets no generated type row.
 */
export interface NativeClassInfo {
  readonly fields: ReadonlyMap<string, NativeField>;
  readonly builtinTypeId: number | undefined;
  /**
   * Name of the native type row (TypeInfo.name): lith-core finds the row with `lithrt_native_type` when allocating a native object; lith-macros writes
   * `lith:native:<name>.<class>` (`qualified` in class.rs), i.e. the manifest class row's `m` + `.` + `name`. Not the TS class name.
   */
  readonly typeName: string | undefined;
}

/** Native classes: DefKey -> NativeClassInfo. */
export type NativeClasses = ReadonlyMap<string, NativeClassInfo>;

/** The binding result: DefKey -> entry; native classes (ObjectKind::Native, objects are not SlotObject). */
export interface NativeBindings {
  readonly entries: ReadonlyMap<string, NativeTarget>;
  readonly classes: NativeClasses;
}

/**
 * Matches manifest rows to the program's declarations by structure. `moduleKeyOf` turns an app module specifier into a ModuleKey (platform module table, fe/spec/module-keys.ts);
 * modules / classes / members absent from the program are not bound (the program did not take them in).
 */
export function bindNativeApps(
  view: ProgramView, fns: readonly NativeAppFn[], classes: readonly NativeAppClass[], moduleKeyOf: (specifier: string) => string | undefined,
): NativeBindings {
  const entries = new Map<string, NativeTarget>();
  const opaque = new Set<string>();
  const native = new Map<string, NativeClassInfo>();
  // Classes of app modules, keyed by (module, class name)
  const classByName = new Map<string, Map<string, string>>();
  const modules = new Set<string>();
  for (const c of classes) {
    const key = moduleKeyOf(c.module);
    if (key !== undefined) modules.add(key);
  }
  for (const f of fns) {
    if (f.className === undefined) continue;
    const key = moduleKeyOf(f.module);
    if (key !== undefined) modules.add(key);
  }
  for (const cls of view.allClasses(modules)) {
    let m = classByName.get(cls.moduleKey);
    if (m === undefined) classByName.set(cls.moduleKey, (m = new Map()));
    m.set(cls.name, cls.defKey);
  }
  for (const c of classes) {
    const mk = moduleKeyOf(c.module);
    const def = mk === undefined ? undefined : classByName.get(mk)?.get(c.name);
    if (def === undefined) continue;
    native.set(def, { fields: new Map(c.fields.map((f) => [f.name, f])), builtinTypeId: undefined, typeName: `${c.nativeModule ?? c.module}.${c.name}` });
  }
  // Classes of opaque handles: the declared types of the parameters and results the manifest marks `opaque` (matched structurally, not by class name; functions and methods alike,
  // e.g. `setVfs(vfs: Opaque)` is a method). Declared parameters exclude the receiver, aligned with the manifest paramKinds
  const dataOffsets = new Map(classes.map((c) => [`${c.module}\n${c.name}`, c.dataOffset]));
  const bindFunction = (def: string, f: NativeAppFn): void => {
    // Receiver offset of scalar instance methods (emission errors without a class row; reachability-only bindings pass no classes)
    const dataOffset = f.scalar !== undefined && f.className !== undefined && !f.isStatic ? dataOffsets.get(`${f.module}\n${f.className}`) : undefined;
    const projection = f.record === undefined ? undefined : makeDefKey(view.decl(def)!.moduleKey as ModuleKey, projectionName(f.record));
    entries.set(def, { ...f, projection, resultWrapper: streamWrapper(f.payloadKind ?? f.resultKind), dataOffset });
    const sig = funcSigOf(view.types, view.decl(def)!.type);
    const kinds: [string, number][] = [...f.paramKinds.map((k, i): [string, number] => [k, sig?.params[i]?.type ?? 0]), [f.resultKind, sig?.ret ?? 0]];
    for (const [k, t] of kinds) {
      const c = k === "opaque" ? classDefOf(view.types, t) : undefined;
      if (c !== undefined) opaque.add(view.canonical(c));
    }
  };
  const staticMethodsByClass = new Map<string, ReadonlyMap<string, string>>(); // detour-ok: lazy O(1) static method name -> defKey index per native class
  const staticMethodOf = (clsDef: string, methodName: string): string | undefined => {
    let byName = staticMethodsByClass.get(clsDef);
    if (byName === undefined) {
      const map = new Map<string, string>(); // detour-ok: populate per-class static method index once
      for (const x of view.staticMembers(clsDef)) {
        if (x.decl.kind === DECL_METHOD && !map.has(x.name)) map.set(x.name, x.decl.defKey);
      }
      staticMethodsByClass.set(clsDef, map);
      byName = map;
    }
    return byName.get(methodName);
  };
  for (const f of fns) {
    const mk = moduleKeyOf(f.module);
    if (mk === undefined) continue;
    if (f.className === undefined) {
      // Top-level function: the declaration path of the DefKey is its name
      const def = makeDefKey(mk as ModuleKey, f.name) as string;
      const d = view.decl(def);
      if (d === undefined || d.moduleKey !== mk || d.kind !== DECL_FUNC) continue;
      bindFunction(def, f);
      continue;
    }
    const clsDef = classByName.get(mk)?.get(f.className);
    if (clsDef === undefined) continue;
    if (f.isCtor) {
      // Constructor entry: Rust allocates and returns the object, a static entry without receiver (ambient DECL_CTOR without a body); `new C(…)` calls it directly (lowerCtorCall)
      const entry = nativeCtorEntry(view, clsDef);
      if (entry !== undefined && view.decl(entry)?.moduleKey === mk) bindFunction(view.canonical(entry), { ...f, isStatic: true });
      continue;
    }
    // Instance methods are looked up in the class table; static methods among the static members the class declares (ProgramView.staticMembers)
    const def = f.isStatic ? staticMethodOf(clsDef, f.name) : view.classInfo(clsDef)?.index.method.get(f.name)?.defKey;
    if (def === undefined || view.decl(def)?.moduleKey !== mk) continue;
    bindFunction(view.canonical(def), f);
  }
  for (const c of opaque) {
    if (!native.has(c)) native.set(c, { fields: new Map(), builtinTypeId: TYPE_OPAQUE, typeName: undefined }); // detour-ok: opaque class info has empty fields map
    const clsInfo = view.classInfo(c);
    const m = clsInfo?.index !== undefined ? clsInfo.index.method.get("toString") : clsInfo?.methods.find((x) => x.name === "toString" && !x.isStatic);
    if (m !== undefined && !entries.has(view.canonical(m.defKey))) entries.set(view.canonical(m.defKey), OPAQUE_TO_STRING);
  }
  return { entries, classes: native };
}

const nativeEntriesByModuleCache = new WeakMap<NativeBindings, WeakMap<ProgramView, ReadonlyMap<string, readonly [string, NativeTarget][]>>>(); // detour-ok: pure derived moduleKey -> sorted native entries index

/** Declarations bound in this module (sorted by DefKey, deterministic). */
export function nativeEntriesOf(view: ProgramView, b: NativeBindings | undefined, moduleKey: string): [string, NativeTarget][] {
  if (b === undefined) return [];
  let byView = nativeEntriesByModuleCache.get(b);
  if (byView === undefined) {
    byView = new WeakMap<ProgramView, ReadonlyMap<string, readonly [string, NativeTarget][]>>(); // detour-ok: per-ProgramView native entries index
    nativeEntriesByModuleCache.set(b, byView);
  }
  let byMod = byView.get(view);
  if (byMod === undefined) {
    const grouped = new Map<string, [string, NativeTarget][]>(); // detour-ok: group b.entries once by decl.moduleKey
    for (const pair of b.entries) {
      const modKey = view.decl(pair[0])?.moduleKey;
      if (modKey === undefined) continue;
      let list = grouped.get(modKey);
      if (list === undefined) grouped.set(modKey, (list = []));
      list.push(pair);
    }
    for (const list of grouped.values()) list.sort((x, y) => compareLex(x[0], y[0]));
    byView.set(view, grouped);
    byMod = grouped;
  }
  const hit = byMod.get(moduleKey);
  return hit === undefined ? [] : [...hit];
}

/** The Intl data pack to link into the program (given by driver/project/intl-data.ts): file (absolute path) and size in bytes. */
export interface IntlDataFile {
  readonly path: string;
  readonly size: number;
}

/**
 * `lith_intl_data` / `lith_intl_data_len` read by lith-core in the program root (kernel/intl_data.rs): a placeholder symbol (length 0) when the program uses no Intl (missing data in a program using Intl is reported at build time
 * and never gets here); with data it is linked into a read-only section through module-level `.incbin` assembly, and the length is an IR constant.
 */
export function intlDataDefs(data: IntlDataFile | undefined, triple: string | undefined): string[] {
  if (data === undefined) return ["@lith_intl_data = constant [1 x i8] zeroinitializer, align 8", "@lith_intl_data_len = constant i64 0, align 8"];
  if (!triple) throw new Error("intl data: target triple required");
  const section = readOnlyDataSection(triple, "intl");
  const asmPath = section.format === "coff" ? data.path.replaceAll("\\", "/") : data.path;
  if (/["\\\n]/.test(asmPath)) throw new Error(`intl data: the path ${data.path} cannot be named in assembly`);
  const name = section.prefix + "lith_intl_data";
  const asm = [
    section.start,
    `.globl ${name}`,
    section.align,
    `${name}:`,
    `.incbin "${asmPath}"`,
    ".byte 0",
    section.end,
  ];
  return [...asm.map((line) => `module asm ${llStr(line)}`), `@lith_intl_data_len = constant i64 ${data.size}, align 8`];
}

/** `lith_platform_symbols`: the program root's half of the JIT symbol table (`ProgramInfo.platform_symbols`). */
export const PLATFORM_SYMBOLS = "lith_platform_symbols";
/** The runtime entry returning that table (lith-abi jit.rs): a program referencing it hosts a JIT. */
export const RUNTIME_SYMBOLS_ENTRY = "lithrt_runtime_symbols";

/**
 * JIT host: the `lith-abi` `RuntimeSymbols` table `{ count, rows, platform = null }` of the archive's platform entries
 * (`lithapp_*`, every manifest fn row the program links against) that the runtime's generated table points at, so a
 * closed-world program linked into a JIT in this process (a MacroWorker) binds the same C-ABI entries an AOT program
 * links. `symbols` is empty for a program that does not host a JIT: the program descriptor then carries a null pointer.
 */
export function platformSymbolDefs(unit: UnitBuilder, symbols: readonly string[]): string[] {
  const row = LL_RUNTIME_SYMBOL;
  if (symbols.length === 0) return [];
  const names = symbols.map((s) => UTF8_ENCODER.encode(s));
  const blob = new Uint8Array(names.reduce((n, b) => n + b.length, 0));
  const rows: string[] = [];
  let at = 0;
  symbols.forEach((s, i) => {
    blob.set(names[i]!, at);
    rows.push(`${row} { ptr getelementptr inbounds (i8, ptr @platform.names, i64 ${at}), i64 ${names[i]!.length}, ptr ${unit.useExternFn(s, "void", [])} }`);
    at += names[i]!.length;
  });
  return [
    `@platform.names = private unnamed_addr constant [${blob.length} x i8] ${llBytes(blob)}, align 1`,
    `@platform.rows = private constant [${rows.length} x ${row}] [\n  ${rows.join(",\n  ")}\n], align 8`,
    `${llGlobal(PLATFORM_SYMBOLS)} = private constant ${LL_RUNTIME_SYMBOLS} { i64 ${rows.length}, ptr @platform.rows, ptr null }, align 8`,
  ];
}

/**
 * Intl data feature groups the program uses (`intl` of manifest rows, `#[lith::export(intl = "…")]`): some unit calls a native entry with a group (references its direct entry
 * `lithfn_*`; the app module unit defining it does not count) or takes it as a function value (static closure / closure type row). Sorted by name; empty if none (an empty data pack is linked).
 */
export function intlGroupsOf(b: NativeBindings, units: readonly UnitSymbolTable[]): string[] {
  const called = new Set<string>();
  const valued = new Set<string>();
  for (const u of units) {
    for (const s of u.referencedExternals) called.add(s);
    for (const d of u.staticClosures) valued.add(d);
    for (const c of u.closureTypes) valued.add(c.defKey);
  }
  const groups = new Set<string>();
  for (const [def, target] of b.entries) {
    if ("opaqueToString" in target || target.intlGroup === undefined) continue;
    if (called.has(sym.fn(def)) || valued.has(def)) groups.add(target.intlGroup);
  }
  return [...groups].sort();
}

// Only read a successful out buffer. Keep owned fields as managed Values
// through the direct call. The typed MIR body owns allocation and DRC.
function projectRecord(cg: CodeGen, view: ProgramView, record: AbiRecord, def: string): string {
  const load = (offset: number, ty: string, align: number): string => {
    const ptr = cg.assign(`getelementptr inbounds i8, ptr %out, ${cg.codec.word} ${offset}`);
    return cg.assign(`load ${ty}, ptr ${ptr}, align ${align}`);
  };
  let end = 0;
  const args = record.fields.map(field => {
    const from = cg.curLabel;
    const join = cg.newLabel("optional");
    if (field.optional) {
      const tag = load(end, "i8", 1), present = cg.tmp(), some = cg.newLabel("some");
      cg.line(`${present} = icmp ne i8 ${tag}, 0`);
      cg.enterIf(present, some, join);
    }
    end = field.offset + field.size;
    const kind = field.kind;
    const managed = kind === "LithString" || kind === "OwnedBytes";
    const ty = outSlotLl(managed ? "Value" : kind, cg.codec.word)!;
    let text = load(field.offset, ty, field.align);
    if (!managed) text = nativeValue(cg, text, kind, REP_VALUE);
    if (field.optional) {
      const prev = cg.curLabel, phi = cg.tmp();
      cg.continueAt(join);
      cg.line(`${phi} = phi ${cg.codec.word} [ ${cg.codec.undef}, %${from} ], [ ${text}, %${prev} ]`);
      text = phi;
    }
    return { text, rep: REP_VALUE };
  });
  return langValue(cg, callStdDef(cg, view, def, record.name, args));
}

function loadResult(cg: CodeGen, view: ProgramView, wrapper: string | undefined): string {
  const text = cg.assign(`load ${cg.codec.word}, ptr %out, align ${cg.codec.align}`);
  return wrapper === undefined ? text : langValue(cg, callLangItem(cg, view, wrapper, [{ text, rep: REP_VALUE }]));
}

function receiveResult(unit: UnitBuilder, view: ProgramView, caller: string, f: NativeEntry): string {
  const symbol = sym.fn(caller) + ".receive";
  const cg = new CodeGen(unit);
  cg.startLabel("body");
  const result = f.record ? projectRecord(cg, view, f.record, f.projection!) : loadResult(cg, view, f.resultWrapper);
  cg.returnDirect(REP_VALUE, result);
  defineStub(cg, symbol, REP_VALUE, ["ptr %iso", "ptr %out"]);
  return llGlobal(symbol);
}

function defineStub(cg: CodeGen, symbol: string, rep: number, params: string[]): void {
  const ret = cg.codec.llRetType(rep);
  cg.unit.define(symbol, { ret, params }, [ "entry:", ...cg.prologueText(), "  br label %body", ...cg.lines,
    ...(cg.excUsed ? ["exc:", `  ret ${ret} ${cg.codec.exceptionResult(rep)}`] : []), "}",
  ].join("\n"));
}

type NativeEntry = Exclude<NativeTarget, typeof OPAQUE_TO_STRING>;

/** One direct ABI for status-out, scalar and opaque entries. Only the C call differs. */
export function emitNativeStub(unit: UnitBuilder, view: ProgramView, defKey: string, f: NativeTarget): void {
  // Validate the manifest before accessing the unit. A RecordOut can exceed one Value.
  if (!("opaqueToString" in f) && f.requiresProjection && (!f.projection || !f.record || (f.resultKind === "async" && !f.completion))) {
    throw new Error(`native ${defKey}: record projection required`);
  }
  const cg = new CodeGen(unit);
  cg.startLabel("body");
  const sig = calleeSig(view, defKey);
  const first = !("opaqueToString" in f) && f.className !== undefined && !f.isStatic ? 1 : 0;
  if ("opaqueToString" in f) {
    if (sig.params.length !== 1 || sig.ret !== REP_REF) throw new Error(`native ${defKey}: expected toString(): string`);
    const self = cg.box("%a0", sig.params[0]!);
    const v = cg.tmp(), { word } = cg.codec;
    cg.line(`${v} = call ${word} ${unit.useRt("lithrt_opaque_class_name")}(ptr %iso, ${word} ${self})`);
    cg.returnDirect(REP_REF, emitTypeCheckAndUnbox(cg, view.types, v, REP_VALUE, MTY_STRING, REP_REF));
  } else {
    const expected = (f.scalar?.params ?? f.paramKinds).length + first;
    if (sig.params.length !== expected) throw new Error(`native ${defKey}: the declaration takes ${sig.params.length} arguments, ${f.symbol} takes ${expected}`);
    if (f.scalar) emitScalarStub(cg, view, defKey, sig, f, first, f.scalar);
    else emitStatusStub(cg, view, defKey, sig, f, first);
  }
  const params = sig.params.map((rep, k) => `${cg.codec.llType(rep)}${k < first ? " nonnull" : ""} %a${k}`);
  defineStub(cg, sym.fn(defKey), sig.ret, ["ptr noalias nonnull %iso", ...params]);
}

function emitStatusStub(cg: CodeGen, view: ProgramView, defKey: string, sig: DirectSig, f: NativeEntry, first: number): void {
  const { unit, codec: { word, align, undef } } = cg;
  // The runtime reads branded slots directly. Status-out entries receive the backing
  // Bytes, byte offset and element count. The call site checks the declared type.
  const widths = sig.params.map((_, k) => {
    const kind = f.paramKinds[k - first];
    return kind === "bytes" || kind === "view" ? 3 : 1;
  });
  const values = widths.reduce<number>((n, w) => n + w, 0);
  if (values) cg.prologue.push(`  %args = alloca [${values} x ${word}], align ${align}`);
  const syncRecord = f.completion || f.recordPort ? undefined : f.record;
  if (syncRecord) cg.prologue.push(`  %out = alloca [${syncRecord.size} x i8], align ${syncRecord.align}`);
  else cg.prologue.push(`  %out = alloca ${word}, align ${align}`, `  store ${word} ${undef}, ptr %out, align ${align}`);
  let slot = 0;
  sig.params.forEach((rep, k) => {
    const boxed = rep === REP_VALUE ? `%a${k}` : cg.box(`%a${k}`, rep);
    const p = cg.assign(`getelementptr inbounds ${word}, ptr %args, ${word} ${slot}`);
    if (widths[k] === 3) {
      const valid = cg.tmp(), width = f.paramWidths?.[k - first] ?? 1;
      cg.line(`${valid} = call zeroext i1 ${unit.useRt("lithrt_bytes_window")}(ptr ${cg.heap()}, ${word} ${boxed}, i32 ${width}, ptr ${p})`);
      cg.guard(valid, RAISE_TYPE_ERROR, "TypeError: Invalid or detached byte window");
    } else cg.line(`store ${word} ${boxed}, ptr ${p}, align ${align}`);
    slot += widths[k]!;
  });
  const abiArgs = ["ptr", "ptr", "i32", "ptr"];
  let callbacks = "";
  if (f.recordPort) {
    callbacks = `, ptr ${receiveResult(unit, view, defKey, f)}`;
    abiArgs.push("ptr");
  } else if (f.completion) {
    const settle = view.langItem("nativeCompletion");
    if (settle === undefined) throw new Error("missing nativeCompletion");
    const sig = cg.codec.directDecl(calleeSig(view, settle));
    if (sig.ret !== word || sig.params.join(",") !== `ptr,${word},${word},${word}`) throw new Error("invalid nativeCompletion signature");
    const callback = unit.useExternFn(sym.fn(settle), sig.ret, sig.params);
    const project = f.record || f.resultWrapper ? receiveResult(unit, view, defKey, f) : "null";
    callbacks = `, ptr ${callback}, ptr ${project}`;
    abiArgs.push("ptr", "ptr");
  }
  const entry = unit.useExternFn(f.symbol, "i32", abiArgs);
  const st = cg.assign(`call i32 ${entry}(ptr %iso, ptr ${values > 0 ? "%args" : "null"}, i32 ${values}, ptr %out${callbacks})`);
  const failed = cg.assign(`icmp ne i32 ${st}, 0`);
  cg.failIf(failed, f.symbol);
  let result = "";
  if (sig.ret !== REP_VOID) {
    result = syncRecord ? projectRecord(cg, view, syncRecord, f.projection!)
      : loadResult(cg, view, f.completion || f.recordPort ? undefined : f.resultWrapper);
    if (sig.ret !== REP_VALUE) {
      const retType = funcSigOf(view.types, view.decl(defKey)!.type)?.ret ?? 0;
      result = emitTypeCheckAndUnbox(cg, view.types, result, REP_VALUE, retType, sig.ret);
    }
  }
  cg.returnDirect(sig.ret, result);
}

const SCALAR_LL: Readonly<Record<ScalarType, string>> = { i32: "i32", u32: "i32", i64: "i64", f64: "double", bool: "i1 zeroext", void: "void" };
/** 2^53 − 1: the safe range between i64 and double (bound of lith-core integer_codec). */
const MAX_SAFE_I64 = 9007199254740991n;
const SAFE_INTEGER = "0x433FFFFFFFFFFFFF";

/**
 * Direct entry of an `"abi": "scalar"` entry: failure flag + receiver -> data area pointer, scalar arguments as C types, the result converted to the declared representation. No Values, argument array or
 * out slot; entry failure (Err / panic, exception set), a bad integer argument (decoding as status-out) and an i64 result beyond the safe integers take the exception exit.
 */
function emitScalarStub(cg: CodeGen, view: ProgramView, defKey: string, sig: DirectSig, f: NativeEntry, first: number, scalar: NonNullable<NativeAppFn["scalar"]>): void {
  const { unit } = cg;
  const declared = funcSigOf(view.types, view.decl(defKey)!.type);
  const failed = `TypeError: ${f.symbol} failed`;
  // the entry's failure flag (lith-core native_fast_entry!): set with the isolate's pending exception on Err / panic
  cg.prologue.push("  %failed = alloca i8, align 1", "  store i8 0, ptr %failed, align 1");
  const args: string[] = ["ptr nonnull %failed"];
  const cparams: string[] = ["ptr"];
  sig.params.forEach((rep, k) => {
    if (k < first) {
      if (rep !== REP_REF || f.dataOffset === undefined) throw new Error(`native ${defKey}: the receiver of ${f.symbol} is not a native object with a class row`);
      const data = cg.assign(`getelementptr inbounds i8, ptr %a0, ${cg.codec.word} ${f.dataOffset}`);
      args.push(`ptr nonnull ${data}`);
      cparams.push("ptr");
      return;
    }
    const type = scalar.params[k - first]!;
    if (type === "bytes") {
      // One rooted JS Value in a register. FastBytes validates the window in the kernel.
      cparams.push(cg.codec.word);
      args.push(cg.codec.word + " " + (rep === REP_VALUE ? "%a" + k : cg.box("%a" + k, rep)));
      return;
    }
    const ll = SCALAR_LL[type];
    cparams.push(ll);
    args.push(`${ll} ${scalarArg(cg, view, `%a${k}`, rep, type, declared?.params[k - first]?.type ?? 0, failed)}`);
  });
  const cret = SCALAR_LL[scalar.result];
  const ret = cret === "i1 zeroext" ? "zeroext i1" : cret;
  const entry = unit.useExternFn(f.symbol, ret, cparams);
  const raw = scalar.result === "void" ? "" : cg.tmp();
  cg.line(`${raw ? raw + " = " : ""}call ${ret} ${entry}(${args.join(", ")})`);
  const flag = cg.assign(`load i8, ptr %failed, align 1`);
  const bad = cg.assign(`icmp ne i8 ${flag}, 0`);
  cg.failIf(bad, f.symbol);
  if (scalar.result === "i64") {
    const hi = cg.assign(`icmp sle i64 ${raw}, ${i64Lit(MAX_SAFE_I64)}`);
    const lo = cg.assign(`icmp sge i64 ${raw}, ${i64Lit(-MAX_SAFE_I64)}`);
    const safe = cg.assign(`and i1 ${hi}, ${lo}`);
    cg.guard(safe, RAISE_TYPE_ERROR, failed);
  }
  const from = scalar.result === "void" ? REP_VOID : scalar.result === "bool" ? REP_BOOL : REP_F64;
  if (sig.ret !== from && sig.ret !== REP_VALUE) throw new Error(`native ${defKey}: ${f.symbol} returns ${scalar.result}, the declaration ${cg.codec.llType(sig.ret)}`);
  const value = from === REP_VOID ? cg.codec.undef : from === REP_BOOL
    ? (sig.ret === REP_VALUE ? cg.box(raw, REP_BOOL) : raw) : nativeValue(cg, raw, scalar.result, sig.ret);
  cg.returnDirect(sig.ret, value);
}

/** One scalar argument: declared representation `rep` (a Value is first checked-unboxed by the declared type) -> C type `type`; integers are checked finite, integral and in range. */
function scalarArg(cg: CodeGen, view: ProgramView, text: string, rep: number, type: ScalarType, declaredType: number, failed: string): string {
  if (type === "bool") {
    if (rep === REP_BOOL) return text;
    if (rep === REP_VALUE) return emitTypeCheckAndUnbox(cg, view.types, text, REP_VALUE, declaredType, REP_BOOL);
    throw new Error(`native argument ${text}: a bool passed as ${cg.codec.llType(rep)}`);
  }
  let d = text;
  if (rep === REP_VALUE) d = emitTypeCheckAndUnbox(cg, view.types, text, REP_VALUE, declaredType, REP_F64);
  else if (rep === REP_I32 || rep === REP_U32) {
    d = cg.tmp();
    cg.line(`${d} = ${rep === REP_U32 ? "uitofp" : "sitofp"} i32 ${text} to double`);
  } else if (rep !== REP_F64) throw new Error(`native argument ${text}: a number passed as ${cg.codec.llType(rep)}`);
  if (rep !== REP_I32 && rep !== REP_U32) d = cg.floatCast(d, cg.codec.numberType, "double");
  if (type === "f64") return d;
  const int = INT_TYPES.get(type)!;
  const sat = `llvm.${int.signed ? "fptosi" : "fptoui"}.sat.${int.ll}.f64`;
  const n = cg.tmp();
  const back = cg.tmp();
  let ok = cg.tmp();
  cg.line(`${n} = call ${int.ll} ${cg.unit.useExternFn(sat, int.ll, ["double"])}(double ${d})`);
  cg.line(`${back} = ${int.signed ? "sitofp" : "uitofp"} ${int.ll} ${n} to double`);
  cg.line(`${ok} = fcmp oeq double ${back}, ${d}`);
  if (type === "i64") {
    const abs = cg.tmp();
    const safe = cg.tmp();
    const both = cg.tmp();
    cg.line(`${abs} = call double ${cg.unit.useExternFn("llvm.fabs.f64", "double", ["double"])}(double ${d})`);
    cg.line(`${safe} = fcmp ole double ${abs}, ${SAFE_INTEGER}`);
    cg.line(`${both} = and i1 ${ok}, ${safe}`);
    ok = both;
  }
  cg.guard(ok, RAISE_TYPE_ERROR, failed);
  return n;
}

/** Convert fixed C storage to the target number representation before boxing. */
function nativeValue(cg: CodeGen, raw: string, kind: string, rep: number): string {
  const { numberType } = cg.codec;
  let value: string;
  if (kind === "bool") {
    value = cg.tmp();
    cg.line(`${value} = icmp ne i8 ${raw}, 0`);
  } else if (kind === "f64" || kind === "f32") {
    value = cg.floatCast(raw, kind === "f64" ? "double" : "float", numberType);
  } else {
    const int = INT_TYPES.get(kind)!;
    value = cg.tmp();
    cg.line(`${value} = ${int.signed ? "sitofp" : "uitofp"} ${int.ll} ${raw} to ${numberType}`);
  }
  return rep === REP_VALUE ? cg.box(value, kind === "bool" ? REP_BOOL : REP_F64) : value;
}

/** Whether native class field `f` can be read at the manifest offset (bool, f64 / f32, integers up to 32 bits, and i64 / u64 bigint). */
export function nativeFieldReadable(f: NativeField): boolean {
  return f.kind === "bool"
    || (f.kind === "bigint" && (f.repr === "i64" || f.repr === "u64"))
    || (f.kind === "number" && f.repr !== undefined && (f.repr === "f64" || f.repr === "f32" || ["i8", "u8", "i16", "u16", "i32", "u32"].includes(f.repr)));
}

/**
 * Reads field `f` of a native class (object pointer `obj`): by the manifest offset and width, converted to `rep` (f64 / bool; boxed afterwards for Value). Other kinds (reference fields
 * are pinned Values and go through the runtime) throw, which the caller turns into an ICE.
 */
export function loadNativeField(cg: CodeGen, obj: string, f: NativeField, rep: number): string {
  if (!nativeFieldReadable(f)) throw new Error(`native field ${f.name}: kind ${f.kind}${f.repr !== undefined ? ` (${f.repr})` : ""} is not supported in dev`);
  if (f.kind === "bigint") {
    if (rep !== REP_VALUE) throw new Error(`native field ${f.name} read as ${cg.codec.llType(rep)}`);
    const p = cg.assign(`getelementptr inbounds i8, ptr ${obj}, ${cg.codec.word} ${f.offset}`);
    const lo = cg.assign(`load i64, ptr ${p}, align 8`);
    const hi = f.repr === "i64" ? cg.assign(`ashr i64 ${lo}, 63`) : "0";
    return cg.boxBigInt(lo, hi);
  }
  const kind = f.kind === "bool" ? "bool" : f.repr!;
  if (rep !== REP_VALUE && rep !== (kind === "bool" ? REP_BOOL : REP_F64)) throw new Error(`native field ${f.name} read as ${cg.codec.llType(rep)}`);
  const ll = outSlotLl(kind, cg.codec.word)!;
  const p = cg.assign(`getelementptr inbounds i8, ptr ${obj}, ${cg.codec.word} ${f.offset}`);
  const raw = cg.assign(`load ${ll}, ptr ${p}, align ${kind === "f64" ? 8 : kind === "f32" ? 4 : 1}`);
  return nativeValue(cg, raw, kind, rep);
}
