import { valueCodec, type ValueCodec } from "./m5-value-codec.ts";
import { joinReceivers, OPEN_RECEIVERS, type ProvenReceiverDemand } from "../../hir/types/receiver-demand.ts";
// @typelith/compiler/emit unit builder: collects the declarations a .ll unit needs (lithrt_* entries, functions of other units, whole-program number symbols, static strings)
// and the structured UnitSymbolTable (the driver schedules by the table, without scanning .ll text).

import type { ReleaseNumbering } from "./m5-numbering.ts";
import { objectFieldSlot } from "../../mir/ir/object-layout.ts";
import { IMMORTAL_COUNT, HF_READ_ONLY, HF_STATIC, TYPE_ASCII_STRING, TYPE_UTF16_STRING } from "./m5-abi.gen.ts";
import { rtDecl, type RtBindingTable } from "../runtime/rt-signature.ts";
import { DebugInfo } from "../debug/m5-debug.ts";
import { hash16, llBytes, llGlobal, llStr, patchSymbols, sym } from "./m5-mangle.ts";
import { ErrorSites } from "../functions/m5-error-sites.ts";
import { MirIce } from "../../mir/verification/ice.ts";
import { stringHash } from "../../mir/lowering/switch-dispatch.ts";
import { compareLex } from "../../hir/ids.ts";
import { encodeWtf8 } from "../../hir/wire/wtf8.ts";
import { objectTarget } from "../../driver/toolchain/toolchain.ts";

export { llBytes };

export const NUM_TYID = "tyid";
export const NUM_PRE = "pre";
export const NUM_PRE_END = "pre_end";
export const NUM_SLOT = "slot";
export const NUM_GOFF = "goff";
/** The "initialized" flag slot of a TDZ-tracked global (a Boolean slot in Globals). */
export const NUM_GOFF_TDZ = "goff_tdz";

/** A whole-program number symbol referenced by the unit. */
export interface NumberSymbolRef {
  readonly kind: string;
  readonly defKey: string;
  /** Field name for NUM_SLOT. */
  readonly field: string;
  readonly symbol: string;
}

export interface DispatchRef {
  readonly receivers?: ProvenReceiverDemand;
  readonly selector: string;
  readonly argc: number;
  readonly symbol: string;
  /** The last argument is an array to spread (SEND_SPREAD). */
  readonly spread: boolean;
}

/** A dispatch table by property name (get / set / has). */
export interface PropTableRef {
  readonly receivers?: ProvenReceiverDemand;
  readonly kind: "get" | "set" | "has";
  readonly name: string;
  readonly symbol: string;
}

/** A closure type appearing in the unit (one TypeInfo row per closure target function: slot 0 is the code, then `captures` Value slots). */
export interface ClosureTypeRef {
  readonly defKey: string;
  readonly captures: number;
}

/** A shape appearing in the unit (the keys an object literal writes; fields are stored in JS key order, each with its physical slot number). Other keys are in the object's ext table. */
export interface ShapeRef {
  readonly key: string;
  readonly fields: readonly { readonly name: string; readonly slot: number }[];
  readonly slotCount: number;
}

/** A class value: one static closure per class (modules may synthesize several `@new` factories, same value for the same class). */
export interface ClassValueRef {
  readonly key: string;
  readonly cls: string;
  /** Empty only for the root's reflection-only closures. */
  readonly factory: string;
}

export interface UnitSymbolTable {
  readonly unit: string;
  readonly hotSlots?: readonly string[] | undefined;
  readonly definedFunctions: readonly string[];
  readonly referencedExternals: readonly string[];
  readonly referencedNumberSymbols: readonly NumberSymbolRef[];
  readonly dispatchTables: readonly DispatchRef[];
  readonly propTables: readonly PropTableRef[];
  readonly closureTypes: readonly ClosureTypeRef[];
  readonly shapes: readonly ShapeRef[];
  /** Target function DefKeys of the referenced dev static closures (`@lith_sclo.*`, defined in prog_root); class values are `ctor:<class>` keys, see classValues. */
  readonly staticClosures: readonly string[];
  /** Class values (`typeof C`): static closure key `ctor:<class>` -> class and its `@new` factory (the closure entry uses the factory's). */
  readonly classValues: readonly ClassValueRef[];
  readonly requiredRtEntries: readonly string[];
}

export interface EmittedUnit {
  readonly name: string;
  readonly llText: string;
  /** A part of the program root (PROG_ROOT_UNITS): made from the whole program, not from one module. */
  readonly root: boolean;
  readonly symbols: UnitSymbolTable;
}

/**
 * Metadata every unit carries (one definition; the code generator refers to it by number): !0 the branch weights of cold
 * edges (failIf, checkedResult), !1–!7 the TBAA root and the three tags of m5-codegen.ts (TBAA_SLOT !4, TBAA_BYTES !5,
 * TBAA_ELEMS !7).
 */
const UNIT_METADATA = [
  '!0 = !{!"branch_weights", i32 1, i32 2000}',
  '!1 = !{!"lith tbaa"}', '!2 = !{!"slot", !1, i64 0}', '!3 = !{!"bytes", !1, i64 0}',
  '!4 = !{!2, !2, i64 0}', '!5 = !{!3, !3, i64 0}', '!6 = !{!"elems", !1, i64 0}', '!7 = !{!6, !6, i64 0}',
].join("\n");

/**
 * Attribute group of every function a frame-pointer unit defines. dev keeps a frame in every function;
 * release ("non-leaf") lets leaf functions skip it: a function that throws calls the runtime, so it is never a
 * leaf, and every frame of a throw's stack still links to its caller.
 */
export function framePointerAttrs(release: boolean): string {
  return `attributes #0 = { "frame-pointer"="${release ? "non-leaf" : "all"}" }`;
}

export interface UnitOptions {
  readonly generations?: ReadonlyMap<string, number> | undefined;
  readonly numbering?: ReleaseNumbering | undefined;
  readonly dev?: boolean | undefined;
  readonly remote?: boolean | undefined;
  readonly hot?: boolean | undefined;
  readonly framePointers?: boolean | undefined;
}

export interface LlFunctionHeader {
  readonly discardable?: boolean;
  readonly ret: string;
  readonly params: readonly string[];
  readonly linkage?: string;
  readonly attrs?: string;
  /** The function's DISubprogram. */
  readonly scope?: number | undefined;
  readonly bare?: boolean;
}

export class UnitBuilder {
  readonly sym: typeof sym;
  readonly name: string;
  /** Dev units (no release numbering) reach globals, type numbers and statics through symbols. */
  readonly dev: boolean;
  readonly numbering: ReleaseNumbering | undefined;
  private readonly remote: boolean;
  private readonly framePointers: boolean;
  /** Line-table metadata of a module unit that has it (m5-debug.ts); undefined = no debug info. */
  debug: DebugInfo | undefined;
  // LLVM needs declarations even in dead sections. Only live references may
  // request rows, dispatchers or static closures from the program root.
  includeInRoot = true;
  private readonly rootSymbols = new Set<string>();
  private readonly rt = new Set<string>();
  private readonly rtAddresses = new Set<string>();
  /** Declarations of symbols other units define, keyed by symbol; `use` is the reference's full shape. */
  private readonly externs = new Map<string, ExternRef>();
  /** `ret (params)` of every function this unit defines, read from its `define` header. */
  private readonly definedSigs = new Map<string, string>();
  private readonly numbers = new Map<string, NumberSymbolRef>();
  private readonly dispatch = new Map<string, DispatchRef>();
  private readonly props = new Map<string, PropTableRef>();
  private readonly closureTypes = new Map<string, ClosureTypeRef>();
  private readonly shapes = new Map<string, ShapeRef>();
  private readonly staticClosures = new Set<string>();
  private readonly classValues = new Map<string, ClassValueRef>();
  private readonly strings = new Map<string, string>();
  readonly errors: ErrorSites;
  private readonly stringDefs: string[] = [];
  private readonly defined: string[] = [];
  private readonly definedSet = new Set<string>();
  private readonly bodies: string[] = [];
  private readonly globals: string[] = [];
  private readonly hotSlots = new Set<string>();

  defineHotSlot(symbol: string, text: string): void {
    if (this.remote) text = text.replace(" = hidden global ", " = global ");
    if (this.includeInRoot) this.rootSymbols.add(symbol);
    this.hotSlots.add(symbol);
    this.defineGlobal(symbol, text);
  }

  /** The `lithrt_*` entry table (the only parse of the AbiManifestV1 shipped with the liblith.a manifest): declarations and `lith:internal:runtime` calls read it; unit tests may omit it. */
  readonly rtTable: RtBindingTable | undefined;
  private readonly elfGroups: boolean;
  readonly codec: ValueCodec;

  /**
   * Code in this unit may meet types registered at run time (the archive declares hot, or this is a hot patch): checks against
   * the program's TypeInfo table then fall back to the runtime for ids outside it. Never for release.
   */
  readonly hot: boolean;

  /**
   * `numbering`: closed-world release ids as immediates; `dev`: hot-extensible dev image;
   * `remote`: a hot patch linked into another process (externals and exported definitions without `hidden`).
   */
  constructor(name: string, rtTable?: RtBindingTable, options: UnitOptions = {}) {
    this.sym = options.generations === undefined ? sym : patchSymbols(options.generations);
    this.numbering = options.numbering;
    this.name = name;
    this.errors = new ErrorSites(name);
    this.dev = options.dev === true;
    this.remote = options.remote === true;
    this.hot = (options.hot ?? options.remote ?? false) && options.numbering === undefined;
    this.framePointers = options.framePointers === true;
    this.rtTable = rtTable;
    this.elfGroups = this.numbering !== undefined && rtTable?.triple !== undefined && objectTarget(rtTable.triple).format === "elf";
    this.codec = options.numbering?.codec ?? valueCodec(rtTable?.pointerWidth);
  }

  /** References a `lithrt_*` entry: the declaration is written once at finish, decided by the rtTable entry (all reference paths go through here). */
  useRt(name: string): string {
    if (this.includeInRoot) this.rootSymbols.add(name);
    this.rt.add(name);
    return `@${name}`;
  }

  /** Address-only relocations have no call ABI; actual calls retain their exact declarations. */
  useRtAddress(name: string): string {
    if (!this.rtTable?.bySymbol.has(name)) throw new Error(`unknown runtime symbol ${name}`);
    this.rtAddresses.add(name);
    return llGlobal(name);
  }

  /**
   * A function defined by another unit (or this one): `declare`d once. Every reference of one symbol must agree on `ret (params)`, with each
   * other and with this unit's own `define` of it; a disagreement is a compile-time MirIce, never a silently kept first
   * declaration (a call through a mismatched declaration is undefined behaviour at run time).
   */
  useExternFn(symbol: string, ret: string, params: readonly string[]): string {
    if (this.rtTable?.bySymbol.has(symbol)) throw new Error(`${symbol} is a lithrt_* entry: reference it with useRt, not useExternFn`);
    const use = fnSignature(ret, params);
    const defined = this.definedSigs.get(symbol);
    if (defined !== undefined && defined !== use) this.mismatch(symbol, `defined as ${defined}`, `called as ${use}`);
    this.useExtern(symbol, { use, decl: `declare ${ret} ${llGlobal(symbol)}(${params.join(", ")})` });
    return llGlobal(symbol);
  }

  /**
   * Only the address of a function defined elsewhere (a hot symbol table entry): no call ABI, so it never conflicts with a
   * call signature, and a real `useExternFn` of the same symbol supplies the declaration.
   */
  useExternAddress(symbol: string): string {
    if (this.includeInRoot) this.rootSymbols.add(symbol);
    if (!this.externs.has(symbol)) this.externs.set(symbol, { use: undefined, decl: `declare void ${llGlobal(symbol)}(...)` });
    return llGlobal(symbol);
  }

  /** Data defined by another unit (`external hidden constant`; the remote patch drops `hidden`). */
  useExternData(symbol: string, type: string, mutable = false): string {
    const kind = mutable ? "global" : "constant";
    this.useExtern(symbol, { use: `${kind} ${type}`, decl: `${llGlobal(symbol)} = external ${this.remote ? "" : "hidden "}${kind} ${type}` });
    return llGlobal(symbol);
  }

  private useExtern(symbol: string, ref: ExternRef): void {
    if (this.includeInRoot) this.rootSymbols.add(symbol);
    const old = this.externs.get(symbol);
    if (old?.use === undefined) this.externs.set(symbol, ref);
    else if (old.use !== ref.use) this.mismatch(symbol, `referenced as ${old.use}`, `as ${ref.use}`);
  }

  private mismatch(symbol: string, before: string, after: string): never {
    throw new MirIce(this.name, -1, `conflicting signatures for ${llGlobal(symbol)}: ${before} and ${after}`);
  }

  numberReferences(): readonly NumberSymbolRef[] { return [...this.numbers.values()]; }

  useNumber(kind: string, defKey: string, field: string, symbol: string): string {
    if (this.includeInRoot && (!this.numbers.has(symbol))) this.numbers.set(symbol, { kind, defKey, field, symbol });
    if (this.numbering !== undefined) return String(this.numbering.value({ kind, defKey, field, symbol }));
    const type = this.dev && (kind === NUM_GOFF || kind === NUM_GOFF_TDZ) ? "{ i32, i32 }" : "i32";
    const mutable = this.dev && (kind === NUM_TYID || kind === NUM_PRE || kind === NUM_PRE_END);
    return this.useExternData(symbol, type, mutable);
  }

  useDispatch(selector: string, argc: number, symbol: string, spread = false, demand = OPEN_RECEIVERS): string {
    if (this.includeInRoot) this.dispatch.set(symbol, { selector, argc, symbol, spread, receivers: joinReceivers(this.dispatch.get(symbol)?.receivers, demand) });
    const params = ["ptr", this.codec.word];
    for (let i = 0; i < argc; i++) params.push(this.codec.word);
    return this.useExternFn(symbol, this.codec.word, params);
  }

  useProp(kind: "get" | "set" | "has", name: string, symbol: string, demand = OPEN_RECEIVERS): string {
    if (this.includeInRoot) this.props.set(symbol, { kind, name, symbol, receivers: joinReceivers(this.props.get(symbol)?.receivers, demand) });
    return kind === "set" ? this.useExternFn(symbol, "i32", ["ptr", this.codec.word, this.codec.word]) : this.useExternFn(symbol, this.codec.word, ["ptr", this.codec.word]);
  }

  useClosureType(defKey: string, captures: number): void {
    const old = this.closureTypes.get(defKey);
    if (old !== undefined && old.captures !== captures) throw new Error(`closure ${defKey} made with ${old.captures} and ${captures} captures`);
    if (this.includeInRoot) this.closureTypes.set(defKey, { defKey, captures });
  }

  readonly scalarLeaves = new Set<string>(); // detour-ok: unit-local direct ABI selected from legalized instructions
  readonly shapeReads = new Map<string, { slot: number; keys: string[] }>(); // detour-ok: index over already emitted shape rows in this unit

  useShape(key: string, names: readonly string[]): ShapeRef {
    const old = this.shapes.get(key);
    if (old !== undefined) return old;
    const fields = names.map((name, i) => ({ name, slot: objectFieldSlot(i) }));
    const shape = { key, fields, slotCount: objectFieldSlot(fields.length) };
    if (this.includeInRoot) {
      this.shapes.set(key, shape);
      if (this.numbering) for (const { name, slot } of fields) {
        const group = this.shapeReads.get(name);
        if (!group) this.shapeReads.set(name, { slot, keys: [key] });
        else if (group.slot === slot && group.keys.length < 16) group.keys.push(key);
      }
    }
    return shape;
  }

  useStaticClosure(defKey: string, symbol: string): string {
    if (this.includeInRoot) this.staticClosures.add(defKey);
    this.useClosureType(defKey, 0);
    return this.useExternData(symbol, "i8");
  }

  /** The static closure of class value `cls` (key `key`, code is the closure entry of factory `factory`). */
  useClassValue(key: string, cls: string, factory: string, symbol: string): string {
    const old = this.classValues.get(key);
    if (this.includeInRoot && (old === undefined || factory < old.factory)) this.classValues.set(key, { key, cls, factory });
    return this.useStaticClosure(key, symbol);
  }

  /** Equal compiler messages share a linker identity. A replacement image owns its literals. */
  errorText(text: string): string {
    if (this.remote) return this.strConst(text);
    const symbol = `lith_error.${hash16(text)}`;
    const ref = llGlobal(symbol);
    if (!this.isDefined(symbol)) this.defineGlobal(symbol, staticStringDef(ref, text, "linkonce_odr hidden"));
    return ref;
  }

  /** A static string (IMMORTAL_COUNT, HF_STATIC | HF_READ_ONLY; AsciiString when ASCII, else Utf16String). */
  strConst(s: string): string {
    const hit = this.strings.get(s);
    if (hit !== undefined) return hit;
    // Short identifier literals are frequent cross-unit property keys. Give
    // equal spellings one linker identity in a closed release image. Keep
    // independently unloadable dev and patch units private.
    const pooled = this.numbering !== undefined && !this.remote && /^[a-zA-Z0-9_]{1,64}$/.test(s);
    const symbol = pooled ? `lith_key.${s}` : `lith_str.${this.name}.${this.strings.size}`;
    const g = llGlobal(symbol);
    this.strings.set(s, g);
    this.stringDefs.push(staticStringDef(g, s, pooled ? "linkonce_odr hidden" : "private unnamed_addr"));
    return g;
  }

  numberTemplate(values: readonly string[]): string {
    const name = `lith_f64.${this.globals.length}`;
    const global = llGlobal(name);
    this.defineGlobal(name, `${global} = private unnamed_addr constant [${values.length} x ${this.codec.numberType}] [${values.join(", ")}], align 8`);
    return global;
  }

  /** Keep a release table's relocations (including machine jump tables) in its
   * own ELF group. Mach-O already has atoms and COFF gets COMDATs in the driver. */
  elfComdat(symbol: string): string {
    if (!this.elfGroups) return "";
    const group = "$" + llStr(symbol);
    this.defineGlobal("", group + " = comdat any");
    return " comdat(" + group + ")";
  }

  define(symbol: string, header: LlFunctionHeader, body: string): string {
    if (this.definedSet.has(symbol)) throw new Error(`duplicate definition of ${symbol} in ${this.name}`);
    if (!header.params || body.startsWith("define ")) throw new MirIce(this.name, -1, `definition text of ${llGlobal(symbol)} does not start with its define header`);
    const { ret, params, attrs = "", linkage = "", scope } = header;
    const prefix = linkage && !(this.remote && linkage === "hidden") ? linkage + " " : "";
    const name = header.bare ? "@" + symbol : llGlobal(symbol);
    const group = header.discardable ? this.elfComdat(symbol) : "";
    const text = `define ${prefix}${ret} ${name}(${params.join(", ")})${attrs}${this.framePointers ? " #0" : ""}${group}${scope === undefined ? "" : ` !dbg !${scope}`} {\n${body}`;
    const sig = fnSignature(ret, params);
    const used = this.externs.get(symbol)?.use;
    if (used !== undefined && used !== sig) this.mismatch(symbol, `called as ${used}`, `defined as ${sig}`);
    this.definedSigs.set(symbol, sig);
    // A private definition has no address another unit (including the hot root) can publish.
    if (linkage !== "private") {
      if (this.includeInRoot) this.rootSymbols.add(symbol);
      this.defined.push(symbol);
    }
    this.definedSet.add(symbol);
    this.bodies.push(text);
    return text;
  }

  defineGlobal(symbol: string, text: string): void {
    if (symbol !== "") this.definedSet.add(symbol);
    this.globals.push(text);
  }

  isDefined(symbol: string): boolean { return this.definedSet.has(symbol); }

  /** A NUL-terminated C string for `lithrt_trap` (encoded once per unit under `symbol` via `llBytes`). */
  cText(symbol: string, text: string): string {
    if (!this.isDefined(symbol)) {
      const raw = encodeWtf8(text);
      const nulTerminated = new Uint8Array(raw.length + 1);
      nulTerminated.set(raw);
      this.defineGlobal(symbol, `${llGlobal(symbol)} = linkonce_odr hidden unnamed_addr constant [${nulTerminated.length} x i8] ${llBytes(nulTerminated)}, align 1`);
    }
    return llGlobal(symbol);
  }
  /** Symbols this unit references but does not define (sorted; LLVM intrinsics need no definition). */
  unresolvedExternals(): string[] {
    return [...this.externs.keys()].filter(s => !this.definedSet.has(s) && !s.startsWith("llvm.")).sort();
  }

  /** Non-private functions defined so far, in definition order. */
  definedFunctions(): readonly string[] { return this.defined; }

  finish(header: string, root = false): EmittedUnit {
    const decls: string[] = [];
    for (const name of [...this.rtAddresses].sort()) if (!this.rt.has(name)) decls.push(`declare void ${llGlobal(name)}(...)`);
    // Rust's extern "C" entries contain panics on their side of the ABI.
    // Let LLVM omit unwind edges even when it has no inline body for the entry.
    for (const name of [...this.rt].sort()) {
      const noUnwind = this.numbering && name !== "lithprog_init" && name !== "lithprog_checkpoint" && name !== "lithprog_report";
      decls.push(rtDecl(this.rtTable, name) + (noUnwind ? " nounwind" : ""));
    }
    for (const [symbol, ref] of [...this.externs].sort((a, b) => compareLex(a[0], b[0]))) {
      if (!this.definedSet.has(symbol)) decls.push(ref.decl);
    }
    const text = [
      header,
      ...this.stringDefs,
      ...this.errors.definitions(),
      ...this.globals,
      ...decls,
      "",
      ...this.bodies,
      UNIT_METADATA,
      ...(this.framePointers ? [framePointerAttrs(this.numbering !== undefined)] : []),
      ...(this.debug === undefined ? [] : [this.debug.text()]),
      "",
    ].join("\n");
    return {
      name: this.name,
      llText: text,
      root,
      symbols: this.symbolTable(),
    };
  }

  /** What the unit defines and references so far, without assembling its text (hot patches read it mid-build). */
  symbolTable(): UnitSymbolTable {
    return {
      unit: this.name,
      hotSlots: [...this.hotSlots].filter(s => this.rootSymbols.has(s)).sort(),
      definedFunctions: [...this.defined].filter(s => this.rootSymbols.has(s)),
      referencedExternals: [...this.externs.keys()].filter(s => this.rootSymbols.has(s)).sort(),
      referencedNumberSymbols: [...this.numbers.values()],
      dispatchTables: [...this.dispatch.values()],
      propTables: [...this.props.values()],
      closureTypes: [...this.closureTypes.values()],
      shapes: [...this.shapes.values()],
      staticClosures: [...this.staticClosures].sort(),
      classValues: [...this.classValues.values()],
      requiredRtEntries: [...this.rt].filter(s => this.rootSymbols.has(s)).sort(),
    };
  }
}

interface ExternRef {
  /** `ret (params)` of a function, `constant T` / `global T` of data; undefined = address only (no ABI to agree on). */
  readonly use: string | undefined;
  readonly decl: string;
}

/** Compare individual ABI types, excluding per-operand attributes and names. */
function fnSignature(ret: string, params: readonly string[]): string {
  const result = ret.startsWith("zeroext ") || ret.startsWith("signext ") ? ret.slice(8) : ret;
  return `${result} (${params.map(p => {
    const end = p[0] === "{" ? "}" : p[0] === "[" ? "]" : p[0] === "<" ? ">" : undefined;
    return end ? p.slice(0, p.lastIndexOf(end) + 1) : p.split(" ", 1)[0]!;
  }).join(", ")})`;
}

function isAscii(s: string): boolean {
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0x7f) return false;
  return true;
}

export function staticStringDef(global: string, s: string, linkage: string): string {
  const flags = HF_STATIC | HF_READ_ONLY;
  const hash = stringHash(s);
  if (isAscii(s)) {
    return `${global} = ${linkage} constant { i32, i32, i32, i32, [${s.length} x i8] } { i32 ${IMMORTAL_COUNT}, i32 ${TYPE_ASCII_STRING | flags}, i32 ${s.length}, i32 ${hash}, [${s.length} x i8] c${llStr(s)} }, align 8`;
  }
  const units: string[] = [];
  for (let i = 0; i < s.length; i++) units.push(`i16 ${s.charCodeAt(i)}`);
  return `${global} = ${linkage} constant { i32, i32, i32, i32, [${s.length} x i16] } { i32 ${IMMORTAL_COUNT}, i32 ${TYPE_UTF16_STRING | flags}, i32 ${s.length}, i32 ${hash}, [${s.length} x i16] [${units.join(", ")}] }, align 8`;
}
