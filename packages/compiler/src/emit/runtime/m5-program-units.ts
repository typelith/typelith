import { isUnreachableByName } from "../../mir/ir/object-layout.ts";
import { OPEN_RECEIVERS, SelectorDemands, type AccessKind } from "../../hir/types/receiver-demand.ts";
import { emitLayoutError } from "../hot-reload/m5-hot-layout.ts";
import { inspectEntry, inspectEntries, layoutEntry, layoutEntries } from "../hot-reload/m5-hot-entries.ts";
import { planPatchSteps } from "../hot-reload/hot-commit-plan.gen.ts";
import { CLOSURE_PREFIX_SLOTS } from "../ir/m5-abi.gen.ts";
import { classNumbering, type ReleaseNumbering } from "../ir/m5-numbering.ts";
import { i64Lit, CodeGen } from "../functions/m5-codegen.ts";
import { atomsOf, atomsPredicate } from "../functions/m5-type-check.ts";
// Unit assembly of pass 19 `m5-emit-ll`:
//   - module unit `mod_<ModuleKeyHash>.ll`: direct entries of this module's default instances, `<module_init>`, selector adapter entries of the method / accessor
//     implementations this module defines (one per implementation; inherited, non-overridden ones are not repeated in the subclass module), static strings;
//     whole-program numbers are always read through symbols (the dev rule);
//   - program root `prog_root.ll`: the four program-side symbols (lithprog_info / init / checkpoint / report) and main, the TypeInfo table (built-in rows 0..20,
//     the Globals row, class rows with preorder intervals, shape rows, closure rows), the EntryInfo table, definitions of all referenced number symbols, dev static closures (`@lith_sclo.*`),
//     and the layout guard symbol reference.
// The selector and property dispatch tables (m5-tables.ts) are part of the root but go into their own units (PROG_ROOT_UNITS).

import { classLayout } from "../objects/m5-slot-layout.ts";
import { DECL_FLAG_STATIC, DECL_FLAG_TOPLEVEL, DECL_FUNC, DECL_METHOD } from "../../hir/tree/segment.ts";
import type { MirFunc, MirModule } from "../../mir/ir/body.ts";
import { INIT_DECL_PATH } from "../../mir/lowering/m1-lower-hir.ts";
import { REPKEY_DEFAULT_OPEN, type MirInstance } from "../../mir/optimization/m3-instantiate.ts";
import { referencesOf } from "../../mir/legalization/m4-references.ts";
import { FK_INIT, FK_METHOD, FK_NORMAL } from "../../mir/ir/body.ts";
import { calleeSig } from "../../mir/legalization/m4-legalize-rep.ts";
import { BIRTH_REGISTER_ZCT, REP_BOOL, REP_F64, REP_I32, REP_I64, REP_NONE, REP_U32, REP_VALUE } from "../../mir/ir/ops.ts";
import { instanceMember } from "../../mir/ir/own-name.ts";
import { fieldNamed, jsName, overrideProgramView, type ClassView, type MethodView, type ProgramView } from "../../mir/ir/program-view.ts";
import { MirIce } from "../../mir/verification/ice.ts";
import {
  FUNCTION_CLASS, FUNCTION_OWN_PROTOTYPE, HF_READ_ONLY, HOT_ABORTED_IMAGE, HOT_ABORTED_INIT, HOT_ABORTED_TYPES, HOT_APPLIED,
  LL_ENTRY_INFO, LL_FUNCTION_INFO, LL_HOT_SYMBOL, LL_HOT_TABLE, LL_PROGRAM_INFO, LL_TYPE_INFO,
  MEMBER_INFO_VALUE_FIELD, MEMBER_INFO_GETTER_FIELD, MEMBER_INFO_SETTER_FIELD,
  MEMBER_GETTER, MEMBER_GLOBAL, MEMBER_HIDDEN, MEMBER_INHERITED, MEMBER_METHOD, MEMBER_NON_ENUMERABLE, MEMBER_REFLECT,
  MEMBER_SETTER, HF_STATIC, IMMORTAL_COUNT, OFF_TYPE_AND_FLAGS, OBJECT_KIND_BUILTIN, OBJECT_KIND_CLOSURE, OBJECT_KIND_GLOBALS,
  OBJECT_KIND_NATIVE, OBJECT_KIND_OBJECT, SLOT_KIND_BOOLEAN, SLOT_KIND_FLOAT64,
  SLOT_KIND_INT32, SLOT_KIND_NONE, SLOT_KIND_VALUE, STD_BRAND_GROUPS, STD_BRAND_STD_STATE, TYPE_FIRST_GENERATED,
  TYPE_FLAG_ANONYMOUS, TYPE_FLAG_INHERITED_SLOTS, TYPE_STD_BRAND_SHIFT,
} from "../ir/m5-abi.gen.ts";
import { DebugInfo, type SourceBytes } from "../debug/m5-debug.ts";
import { FuncEmitter, scalarLeaf } from "../functions/m5-function.ts";
import type { RtBindingTable } from "./rt-signature.ts";
import { METHOD_OWNER_TYPES, TO_PRIMITIVE_METHODS, closureProp, defaultValueText, libraryFunctions, reflectMembers, rowlessStaticMethods, staticThunkCall, staticTypeMembers, typeMembers, type StaticTypeMember, type ClassRow, type ReflectMember, type ShapeRow, type TableInput, type TypeMember } from "../objects/m5-members.ts";
import { emitNativeStub, intlDataDefs, PLATFORM_SYMBOLS, platformSymbolDefs, loadNativeField, nativeEntriesOf, type IntlDataFile, type NativeBindings, type NativeClasses } from "./m5-native-app.ts";
import { closureCallFn, dispatchFn, emitHotAdapters, emitPatchSelectors, HOT_CONSTRUCTORS, instanceofValueFn, patchConstructors, propFn } from "../objects/m5-tables.ts";
import { emitClosureThunk, emitMethodClosureThunk, emitMethodThunk } from "../functions/m5-thunks.ts";
import { constructorClasses, emitNoCtorThunk, NO_CTOR_THUNK, reflectGlobalRows, reflectGlobals, reflectInstanceMembers, reflectReadNames, reflectStaticRows, type ReflectRow } from "../objects/m5-reflect.ts";
import { CG_CALL, CG_RAISE, HOT_PATCHED, INSTANCEOF_VALUE_FN, TYPE_COUNT, TYPE_INFOS, llGlobal, llStr, patchSymbols, sym } from "../ir/m5-mangle.ts";
import {
  NUM_GOFF, NUM_GOFF_TDZ, NUM_PRE, NUM_PRE_END, NUM_SLOT, NUM_TYID, UnitBuilder, staticStringDef, llBytes,
  type ClosureTypeRef, type ClassValueRef, type EmittedUnit, type ShapeRef, type UnitSymbolTable,
} from "../ir/m5-unit.ts";
import { pushAll, pushTo } from "../../hir/tree/arrays.ts";
import { METHOD_OWNERS } from "../../hir/shared/method-owners.ts";
import { compareLex, splitModuleKey, type ModuleKey } from "../../hir/ids.ts";
import { reportPending } from "../ir/m5-support.ts";

const UTF8_ENCODER = new TextEncoder();

const classesByModuleCache = new WeakMap<ProgramView, ReadonlyMap<string, readonly ClassView[]>>(); // detour-ok: pure derived moduleKey -> ClassView[] index per ProgramView

function classesOfModule(view: ProgramView, modKey: string): readonly ClassView[] {
  let byMod = classesByModuleCache.get(view);
  if (byMod === undefined) {
    const grouped = new Map<string, ClassView[]>(); // detour-ok: group view.allClasses() once by moduleKey
    for (const cls of view.allClasses()) {
      pushTo(grouped, cls.moduleKey, cls);
    }
    classesByModuleCache.set(view, grouped);
    byMod = grouped;
  }
  return byMod.get(modKey) ?? [];
}

export function initDefKey(moduleKey: string): string {
  return `${moduleKey}#${INIT_DECL_PATH}`;
}

/** The classes the root gives a class value although no code names them: std's `@reflect` globals, and what a read of `constructor`
 *  may find. The root and `thunkDemand` share this list and the next, so whatever a class value's row refers to is demanded. */
function unnamedClassValues(view: ProgramView, classes: readonly ClassView[], selectors: SelectorDemands): string[] {
  const constructors = selectors.get("constructor", "Get") === undefined ? []
    : constructorClasses(view, classes).filter(cls => selectors.selects("constructor", "Get", cls));
  return [...reflectGlobals(view).map(g => g.cls), ...constructors];
}

/** The static methods of a class value that need a static closure: those its row carries, and what else the property tables read of it. */
function staticMethodClosures(view: ProgramView, cls: string, rows: readonly StaticTypeMember[], selectors: SelectorDemands, live: (def: string) => boolean): string[] {
  const read = rowlessStaticMethods(view, cls).filter(m => selectors.get(m.name, "Get") !== undefined);
  return [...rows.filter(m => m.kind === "method"), ...read].flatMap(m => live(m.defKey) ? [m.defKey] : []);
}

/** Both the adapter and its address in TypeInfo.members require the same reader. */
function needsMethodClosure(selectors: SelectorDemands, cls: ClassView, m: MethodView, literals: ReadonlySet<string> | undefined): boolean {
  const member = instanceMember(cls, m.name, true);
  // A call finds the method behind a deleted field by reading it.
  const read = selectors.selects(m.name, "Get", cls.defKey) || (cls.index.field.has(m.name) && selectors.selects(m.name, "Call", cls.defKey));
  return (read || TO_PRIMITIVE_METHODS.includes(m.name) || literals?.has(m.name) === true)
    && member?.kind === "method" && member.method === m;
}

/** Closure demand comes from MIR; reflective descriptors contribute only their own entries. */
export function thunkDemand(view: ProgramView, instances: readonly MirInstance[]): ReadonlySet<string> {
  const demand = new Set<string>();
  const live = (d: string): boolean => view.reachableDefs === undefined || view.reachableDefs.has(view.canonical(d));
  const classes = view.allClasses().filter(c => live(c.defKey));
  const selectors = new SelectorDemands();
  for (const n of reflectReadNames(view, classes)) selectors.add(n, "Get");
  const classValues = new Set<string>(); // detour-ok: function-local deduplication set
  for (const inst of instances) {
    const refs = referencesOf(view, inst);
    for (const d of refs.closures) demand.add(sym.cthunk(d, REPKEY_DEFAULT_OPEN));
    for (const [n, receivers] of refs.reads) selectors.add(n, "Get", receivers);
    for (const [n, receivers] of refs.sends) selectors.add(n, "Call", receivers);
    for (const d of refs.classes) classValues.add(d);
  }
  for (const cls of unnamedClassValues(view, classes, selectors)) if (live(cls)) classValues.add(cls);
  // The constructors of arrays and primitives are functions; the member tables refer to their closures as the program's own code does.
  for (const m of view.stdOwnerMembers?.() ?? []) {
    if (!m.takesSelf && selectors.get(m.name, "Get") !== undefined && live(m.defKey)) demand.add(sym.cthunk(m.defKey, REPKEY_DEFAULT_OPEN));
  }
  for (const cls of classes) {
    const litSet = cls.literalKeys !== undefined ? new Set(cls.literalKeys) : undefined; // detour-ok: O(1) literalKeys membership for object-literal class
    for (const m of cls.methods) {
      if (m.isStatic || m.isAbstract || !live(m.defKey)) continue;
      const key = view.canonical(m.defKey);
      if (selectors.selects(m.name, "Call", cls.defKey)) demand.add(sym.mthunk(key));
      if (needsMethodClosure(selectors, cls, m, litSet)) {
        demand.add(sym.cthunk(key, REPKEY_DEFAULT_OPEN));
      }
    }
    for (const a of cls.accessors) if (live(a.defKey)) demand.add(sym.mthunk(view.canonical(a.defKey)));
    for (const [name, def] of libraryFunctions(cls)) {
      if (live(def) && (selectors.selects(name, "Get", cls.defKey) || selectors.selects(name, "Call", cls.defKey))) demand.add(sym.cthunk(view.canonical(def), REPKEY_DEFAULT_OPEN));
    }
  }
  for (const cls of classValues) {
    const rows = staticTypeMembers(view, cls);
    for (const d of staticMethodClosures(view, cls, rows, selectors, live)) demand.add(sym.cthunk(d, REPKEY_DEFAULT_OPEN));
    for (const m of rows) if (m.kind === "accessor") {
      for (const d of [m.getter, m.setter]) if (d !== undefined && live(d)) demand.add(sym.cthunk(d, REPKEY_DEFAULT_OPEN));
    }
  }
  return demand;
}

export interface ThunkOptions {
  readonly rootInstances?: ReadonlySet<MirInstance> | undefined;
  /** Skip unreachable definitions and thunks in dev mode (for COFF linkers that check undefined symbols before /opt:ref). */
  readonly pruneDead?: boolean | undefined;
  readonly demand?: ReadonlySet<string> | undefined;
  readonly numbering?: ReleaseNumbering | undefined;
  readonly exported?: ReadonlySet<string> | undefined;
  /** The archive declares the hot capability: only then do dev functions get `@lith_fslot.*` and `musttail` entries.
   *  Part of the unit text, so of its L6 key. Ignored with `numbering` (release has no replaceable functions). */
  readonly hot?: boolean | undefined;
  readonly framePointers?: boolean | undefined;
  /** Emit DWARF line tables with compile-time 1-based UTF-16 columns (m5-debug.ts). Implies framePointers. */
  readonly lineTables?: boolean | undefined;
  /** Original UTF-8 source bytes for compile-time UTF-16 column conversion in DWARF `!DILocation`. */
  readonly sourceBytes?: Uint8Array | undefined;
  /** The same for the other modules, whose functions a release build copies into this one. */
  readonly sources?: SourceBytes | undefined;
}

/** A patch object and what it adds to the running image. `unresolved` lists references that neither the patch nor
 * the running image defines (only checked with `known`): linking such a patch would fail, so the caller restarts. */
export interface ReplacementUnit extends EmittedUnit {
  readonly added: readonly string[];
  /** The patch registers a globals image (`lithrt_image_register`) for module globals the running image lacks. */
  readonly registersImage: boolean;
  readonly addedGlobals: readonly string[];
  /** Owners of new static closures. Their own properties live in the patch image, so it can serve one isolate only. */
  readonly addedClosures: readonly string[];
  readonly memberOwners: readonly string[];
  readonly unresolved: readonly { readonly symbol: string }[];
  readonly classIssue: { readonly code: string; readonly symbol: string } | undefined;
}

/** Assemble one batch. Only Engine-HotReload decides the order of effects and which abort paths exist. */
export function emitReplacementUnit(
  view: ProgramView,
  changed: readonly MirInstance[],
  epoch: number,
  rt?: RtBindingTable,
  native?: NativeBindings,
  newSlots?: ReadonlySet<string>,
  known?: (symbol: string) => boolean,
  generations?: ReadonlyMap<string, number>,
  previous?: ReadonlyMap<string, number>,
  layouts?: ReadonlySet<string>,
  constants?: ReadonlySet<string>,
  sourceBytes?: ReadonlyMap<string, Uint8Array>,
  // A watched resource change needs the normal refresh step even when
  // all function bodies and layouts are unchanged.
  refresh = false,
  // Of a program with line tables: the patched functions get theirs, and keep frame pointers.
  lineTables = false,
  root?: ProgramView,
): ReplacementUnit {
  if (!Number.isSafeInteger(epoch) || epoch <= 0 || (!refresh && changed.length === 0 && !layouts?.size)) throw new Error("invalid replacement batch");
  const unit = new UnitBuilder(`patch$v${epoch}`, rt, { dev: true, remote: true, hot: true, generations, framePointers: lineTables });
  const apply = `lith_patch_apply$v${epoch}`;
  const lines = ["entry:"];
  // Before anything is published: from here on a receiver may differ from what its static type says, for good
  lines.push(`  store i32 1, ptr ${unit.useExternData(HOT_PATCHED, "i32", true)}, align 4`);
  const added: string[] = [];
  const initializers: string[] = [];
  const publish: { slot: string; replacement: string }[] = [];

  for (const def of layouts ?? []) {
    if (view.classInfo(def)?.literalKeys || !known?.(sym.allocation(def))) continue;
    const replacement = unit.useNumber(NUM_TYID, def, "", unit.sym.tyid(def));
    publish.push({ slot: unit.useExternData(sym.allocation(def), "ptr", true), replacement });
  }
  for (const inst of changed) {
    const newSlot = newSlots?.has(inst.defKey) === true;
    if (lineTables) {
      const bytes = sourceBytes?.get(inst.module.moduleKey);
      unit.debug ??= new DebugInfo(inst.module.moduleKey, inst.module.lineStarts, bytes);
      unit.debug.from(inst.module.moduleKey, inst.module.lineStarts, bytes);
    }
    const emitter = new FuncEmitter(unit, view, inst, native, sourceBytes?.get(inst.module.moduleKey));
    if (inst.func.coroStep) {
      emitter.emit(true, 0, false, epoch);
      emitClosureThunk(unit, view, inst.defKey, inst.repKey, inst.func);
      added.push(unit.sym.fn(inst.defKey), unit.sym.cthunk(inst.defKey, inst.repKey));
      continue;
    }
    const init = inst.func.kind === FK_INIT;
    // The emitter itself places the body at `@lithfn_<h>$v<epoch>` and writes slot + trampoline only for a new slot.
    emitter.emit(true, init ? 0 : epoch, newSlot, epoch);
    if (init) {
      initializers.push(inst.defKey);
      added.push(unit.sym.fn(inst.defKey));
      continue;
    }
    if (newSlot) {
      added.push(unit.sym.fn(inst.defKey), unit.sym.fslot(inst.defKey));
      if (inst.func.kind === FK_NORMAL) {
        emitClosureThunk(unit, view, inst.defKey, inst.repKey, inst.func);
        added.push(unit.sym.cthunk(inst.defKey, inst.repKey));
      }
      continue;
    }
    const slot = unit.useExternData(unit.sym.fslot(inst.defKey), "ptr", true);
    publish.push({ slot, replacement: llGlobal(unit.sym.fnImpl(inst.defKey, epoch)) });
  }
  // Dormant methods have no body or closure in the original reachable graph.
  // Fill their pre-existing MemberInfo pointer cells with the same rollback as function slots.
  const memberOwners: string[] = [];
  const freshMethods = new Map(changed.filter(i => i.func.kind === FK_METHOD && newSlots?.has(i.defKey)).map(i => [i.defKey, i.func]));
  if (known && freshMethods.size) for (const cls of view.allClasses()) {
    const symbol = unit.sym.members(cls.defKey);
    if (!known(symbol)) continue;
    const members = typeMembers({ view, nativeClasses: native?.classes ?? new Map() }, cls);
    const bind = (index: number, field: number, replacement: string): void => {
      const table = unit.useExternData(symbol, unit.codec.layout.LL_MEMBER_INFO, true);
      const slot = `getelementptr (${unit.codec.layout.LL_MEMBER_INFO}, ptr ${table}, i32 ${index}, i32 ${field})`;
      publish.push({ slot, replacement });
      memberOwners.push(cls.defKey);
    };
    for (const [k, member] of members.entries()) {
      if (member.kind === "method") {
        const d = view.canonical(member.method.defKey);
        const fn = freshMethods.get(d);
        if (!fn) continue;
        const thunk = unit.sym.cthunk(d, REPKEY_DEFAULT_OPEN);
        if (!known(thunk) && !unit.isDefined(thunk)) added.push(emitMethodClosureThunk(unit, view, d, member.method.ownerDef, fn.usesThis ?? true));
        bind(k, MEMBER_INFO_VALUE_FIELD, unit.useStaticClosure(d, unit.sym.sclo(d)));
      } else if (member.kind === "accessor") {
        for (const a of [member.getter, member.setter]) {
          if (!a) continue;
          const d = view.canonical(a.defKey);
          if (!freshMethods.has(d)) continue;
          const thunk = unit.sym.mthunk(d);
          if (!known(thunk) && !unit.isDefined(thunk)) added.push(emitMethodThunk(unit, view, d));
          bind(k, a === member.getter ? MEMBER_INFO_GETTER_FIELD : MEMBER_INFO_SETTER_FIELD, llGlobal(thunk));
        }
      }
    }
  }
  // Scalar values are immediate or immortal. Save the exact Value word
  // across all initializer calls, including throws in later new modules.
  const cg = new CodeGen(unit);
  const saved = Array.from(constants ?? [], def =>
    cg.imageSlot(unit.useNumber(NUM_GOFF, def, "", sym.goff(def))));
  const data = known === undefined ? { types: [], image: [], headers: [], addedGlobals: [], addedClosures: [], classes: [], issue: undefined }
    : patchData(unit, view, known, added, freshMethods, previous ? patchSymbols(previous) : sym, publish, root);
  const registersImage = data.image.length > 0;
  const slots: readonly { readonly slot: string; readonly replacement: string }[] = publish;
  if (new Set(slots.map(s => s.slot)).size !== slots.length) throw new Error("duplicate patch slot");
  const steps = planPatchSteps(data.types.length > 0, registersImage, initializers.map((_, i) => i));
  for (const [i, step] of steps.entries()) {
    switch (step.tag) {
      case "regTypes": pushAll(lines, data.types); break;
      case "regImage": pushAll(lines, data.image); break;
      case "saveSlots":
        pushAll(lines, cg.lines);
        saved.forEach((p, n) => lines.push(`  %scalar.${n} = load ${unit.codec.word}, ptr ${p}, align ${unit.codec.align}`));
        slots.forEach(({ slot }, n) => lines.push(`  %old.${n} = load ptr, ptr ${slot}, align ${unit.codec.align}`)); break;
      case "publish":
        pushAll(lines, data.headers);
        for (const { slot, replacement } of slots) lines.push(`  store ptr ${replacement}, ptr ${slot}, align ${unit.codec.align}`);
        break;
      case "callModuleInit":
        emitInitCall(lines, llGlobal(unit.sym.fn(initializers[step.index]!)), `init${i}`, `abort.${HOT_ABORTED_INIT}`, `init${i}.done`);
        break;
      case "refresh": lines.push(`  call void ${unit.useRt("lithrt_fire_hot_reload")}(ptr %iso)`); break;
      case "applied": lines.push(`  ret i32 ${HOT_APPLIED}`); break;
      case "abortInit": lines.push(`abort.${HOT_ABORTED_INIT}:`); break;
      case "restoreSavedSlots":
        saved.forEach((p, n) => lines.push(`  store ${unit.codec.word} %scalar.${n}, ptr ${p}, align ${unit.codec.align}`));
        slots.forEach(({ slot }, n) => lines.push(`  store ptr %old.${n}, ptr ${slot}, align ${unit.codec.align}`)); break;
      case "releaseException": lines.push(...reportPending(unit)); break;
      case "abortedInit": lines.push(`  ret i32 ${HOT_ABORTED_INIT}`); break;
      case "abortTypes": lines.push(`abort.${HOT_ABORTED_TYPES}:`); break;
      case "abortedTypes": lines.push(`  ret i32 ${HOT_ABORTED_TYPES}`); break;
      case "abortImage": lines.push(`abort.${HOT_ABORTED_IMAGE}:`); break;
      case "abortedImage": lines.push(`  ret i32 ${HOT_ABORTED_IMAGE}`); break;
      default: { const unknown: never = step.tag; throw new Error(`unknown patch step ${unknown}`); }
    }
  }
  lines.push("}");
  unit.define(apply, { ret: "i32", params: ["ptr %iso"] }, lines.join("\n"));

  const emitted = unit.finish(`source_filename = ${llStr(unit.name)}\n`, false);
  const unresolved = known === undefined ? [] : unit.unresolvedExternals().filter(s => !known(s)).map(symbol => ({ symbol }));
  const constructorRead = sym.prop("get", "constructor");
  const readsConstructor = known !== undefined && emitted.symbols.propTables.some(p => p.symbol === constructorRead) && !known(constructorRead);
  // Only the root can add constructor rows or replace a read-only closure's throwing thunk with a factory.
  const needsFactory = emitted.symbols.classValues.find(c => known?.(sym.noCtorThunk(c.key)));
  const constructorIssue = readsConstructor ? "constructor" : needsFactory?.cls ?? (known?.(constructorRead) ? data.classes[0] : undefined);
  const classIssue = constructorIssue === undefined ? data.issue : { code: "constructor_read", symbol: constructorIssue };
  return { ...emitted, added, unresolved, registersImage, memberOwners, addedGlobals: data.addedGlobals, addedClosures: data.addedClosures, classIssue };
}

/** Calls the parameterless function `def`: `%failed` is whether it threw. */
function failedCall(unit: UnitBuilder, view: ProgramView, def: string): string {
  const { ret, params } = unit.codec.directDecl(calleeSig(view, def));
  const call = `call ${ret} ${unit.useExternFn(unit.sym.fn(def), ret, params)}(ptr %iso)`;
  return ret === "i1" ? `  %failed = ${call}` : `  %result = ${call}\n  %failed = icmp eq ${ret} %result, ${unit.codec.exception}`;
}

function emitInitCall(lines: string[], ref: string, result: string, fail: string, next: string): void {
  lines.push(`  %${result} = call i1 ${ref}(ptr %iso)`, `  br i1 %${result}, label %${fail}, label %${next}`, `${next}:`);
}

export const repSlotKind = (rep: number): number =>
    (rep === REP_NONE || rep === REP_I64 || rep === REP_U32 ? SLOT_KIND_NONE : rep === REP_F64 ? SLOT_KIND_FLOAT64 : rep === REP_BOOL ? SLOT_KIND_BOOLEAN : rep === REP_I32 ? SLOT_KIND_INT32 : SLOT_KIND_VALUE);

/** One row of a member table; what a row leaves out is null. */
function memberInfo(unit: UnitBuilder, name: string, slot: number, flags: number, row: {
  readonly info?: string | undefined; readonly accepts?: string; readonly value?: string; readonly getter?: string; readonly setter?: string;
} = {}): string {
  const { info = "null", accepts = "null", value = "0", getter = "null", setter = "null" } = row;
  return `${unit.codec.layout.LL_MEMBER_INFO} { ptr ${name}, i32 ${slot}, i32 ${flags}, ptr ${info}, ptr ${accepts}, ${unit.codec.word} ${value}, ptr ${getter}, ptr ${setter} }`;
}

function memberEmitter(unit: UnitBuilder, view: ProgramView, live: (d: string) => boolean,
    memberName: (name: string) => string, staticClosures: ReadonlySet<string>) {
  const predicates = new Map<number, string>(); // detour-ok: per-unit memoization of fieldPredicate result including "null"
  const fieldPredicate = (type: number | undefined): string => {
    if (type === undefined) return "null";
    const hit = predicates.get(type);
    if (hit !== undefined) return hit;
    const symbol = `field.accepts.${type}`;
    const ref = llGlobal(symbol);
    if (!unit.isDefined(symbol)) {
      const atoms = atomsOf(view.types, type);
      if (atoms.any) {
        predicates.set(type, "null");
        return "null";
      }
      const cg = new CodeGen(unit);
      cg.heapParam = true;
      cg.startLabel("entry");
      const ok = atomsPredicate(cg, "%v", atoms);
      cg.line(`ret i1 ${ok}`);
      unit.define(symbol, { ret: "zeroext i1", params: ["ptr %heap", `${unit.codec.word} %v`], linkage: "private" }, [...cg.lines, "}"].join("\n"));
    }
    predicates.set(type, ref);
    return ref;
  };
  // TypeInfo.members: the value of a method row is the implementation's static closure (when the program root has it), the getter / setter of an accessor row
  // are selector adapter entries, and the getter of a native field row reads it at the manifest offset
  const memberItem = (m: TypeMember, k: string, reflect?: { readonly flags: number; readonly methodInfo?: string | undefined }): string => {
    let slot = 0;
    let accepts = "null";
    let value = "0";
    let getter = "null";
    let setter = "null";
    if (m.kind === "data") {
      slot = m.slot;
      accepts = fieldPredicate(m.valueType);
      if ((m.flags & MEMBER_INHERITED) !== 0) value = defaultValueText(unit, m.inherited);
    } else if (m.kind === "method") {
      const impl = view.canonical(m.method.defKey);
      if (staticClosures.has(impl)) value = `ptrtoint (ptr ${llGlobal(unit.sym.sclo(impl))} to ${unit.codec.word})`;
    } else if (m.kind === "accessor") {
      if (m.getter !== undefined && live(m.getter.defKey)) getter = unit.useExternFn(unit.sym.mthunk(view.canonical(m.getter.defKey)), unit.codec.word, ["ptr", unit.codec.word]);
      if (m.setter !== undefined && live(m.setter.defKey)) setter = unit.useExternFn(unit.sym.mthunk(view.canonical(m.setter.defKey)), unit.codec.word, ["ptr", unit.codec.word, unit.codec.word]);
    } else {
      const symbol = `lith_nfield.${k}`;
      const cg = new CodeGen(unit);
      cg.startLabel("entry");
      cg.line(`%p = inttoptr ${unit.codec.word} %self to ptr`);
      cg.line(`ret ${unit.codec.word} ${loadNativeField(cg, "%p", m.field, REP_VALUE)}`);
      unit.define(symbol, { ret: unit.codec.word, params: ["ptr %iso", `${unit.codec.word} %self`], linkage: "private" }, [...cg.lines, "}"].join("\n"));
      getter = llGlobal(symbol);
    }
    return memberInfo(unit, memberName(m.name), slot, m.flags | (reflect?.flags ?? 0), { info: reflect?.methodInfo, accepts, value, getter, setter });
  };
  return { fieldPredicate, memberItem };
}

function devGlobalSlots(view: ProgramView): Map<string, number> {
  const slots = new Map<string, number>();
  for (const { defKey } of view.globals()) {
    if (view.reachableDefs === undefined || view.reachableDefs.has(defKey)) slots.set(defKey, slots.size);
  }
  return slots;
}

function kindsArray(unit: UnitBuilder, name: string, kinds: readonly number[]): string {
  if (!kinds.length) return "null";
  unit.defineGlobal("", `@${name} = private unnamed_addr constant [${kinds.length} x i8] [${kinds.map(k => `i8 ${k}`).join(", ")}]`);
  return `@${name}`;
}

// A class value has one identity even if several modules supplied a factory for it.
function closureThunk(unit: UnitBuilder, values: ReadonlyMap<string, ClassValueRef>, def: string): string {
  const entry = values.get(def)?.factory ?? def;
  return entry === "" ? emitNoCtorThunk(unit)
    : unit.useExternFn(unit.sym.cthunk(entry, REPKEY_DEFAULT_OPEN), unit.codec.word, ["ptr", "ptr", unit.codec.word, "ptr", "i32"]);
}

function closureEmitter(unit: UnitBuilder, input: Pick<TableInput, "view" | "classValues" | "stdMethodClosures">,
    live: (d: string) => boolean, memberName: (name: string) => string, globalSlot: ReadonlyMap<string, number>) {
  const { view, classValues } = input;
  const staticItems = (rows: readonly StaticTypeMember[], prefix: string): string[] =>
    rows.map((m, k) => {
      if (m.kind === "field") {
        const slot = globalSlot.get(m.defKey);
        if (slot === undefined) throw new MirIce(unit.name, -1, `static field ${m.defKey} has no global slot`);
        return memberInfo(unit, memberName(m.name), slot, m.flags);
      }
      if (m.kind === "method") {
        const value = live(m.defKey) ? `ptrtoint (ptr ${llGlobal(unit.sym.sclo(m.defKey))} to ${unit.codec.word})` : "0";
        return memberInfo(unit, memberName(m.name), 0, m.flags, { value });
      }
      const adapter = (def: string | undefined, kind: "get" | "set"): string => {
        if (def === undefined || !live(def)) return "null";
        const symbol = `lith_s${kind}.${prefix}.${k}`;
        const cg = new CodeGen(unit);
        cg.startLabel("entry");
        cg.line(`%p = inttoptr ${unit.codec.word} %self to ptr`);
        const argv = cg.assign(`alloca ${unit.codec.word}, align ${unit.codec.align}`);
        if (kind === "set") cg.line(`store ${unit.codec.word} %v, ptr ${argv}, align ${unit.codec.align}`);
        cg.line(`ret ${unit.codec.word} ${staticThunkCall(cg, def, argv, kind === "set" ? 1 : 0)}`);
        unit.define(symbol, { ret: unit.codec.word, params: ["ptr %iso", `${unit.codec.word} %self`, ...(kind === "set" ? [`${unit.codec.word} %v`] : [])], linkage: "private" }, [...cg.lines, "}"].join("\n"));
        return llGlobal(symbol);
      };
      return memberInfo(unit, memberName(m.name), 0, m.flags, { getter: adapter(m.getter, "get"), setter: adapter(m.setter, "set") });
    });
  return (c: ClosureTypeRef, k: number, pre: number, rows: readonly StaticTypeMember[], extra: string[]): string => {
    const kinds = kindsArray(unit, `closure.kinds.${k}`, [SLOT_KIND_NONE, ...Array<number>(CLOSURE_PREFIX_SLOTS - 1 + c.captures).fill(SLOT_KIND_VALUE)]);
    const fn = `@closure.fn.${k}`;
    const name = closureProp(input, c.defKey, "name")?.str ?? "";
    const length = closureProp(input, c.defKey, "length")?.num ?? 0;
    const cv = classValues.get(c.defKey);
    const info = view.fnInfo(c.defKey);
    const ownPrototype = cv !== undefined || info?.ownPrototype === true;
    // Library classes are functions of the engine in JavaScript, not classes.
    const cls = cv === undefined ? undefined : view.classInfo(cv.cls);
    const isClass = cls !== undefined && splitModuleKey(cls.moduleKey as ModuleKey).pkg !== "std";
    const baseName = isClass && cls.superDef !== undefined ? view.classInfo(cls.superDef)?.name : undefined;
    const typeName = !isClass ? memberName(info?.constructorName ?? "Function") : baseName ? memberName(baseName) : "null";
    unit.defineGlobal("", `${fn} = private constant ${LL_FUNCTION_INFO} { ptr ${memberName(name)}, i32 ${length}, i32 ${(ownPrototype ? FUNCTION_OWN_PROTOTYPE : 0) | (isClass ? FUNCTION_CLASS : 0)} }`);
    const statics = staticItems(rows, `closure.statics.${k}`);
    pushAll(statics, extra);
    const sptr = statics.length === 0 ? "null" : `@closure.statics.${k}`;
    if (statics.length > 0) unit.defineGlobal("", `${sptr} = private constant [${statics.length} x ${unit.codec.layout.LL_MEMBER_INFO}] [${statics.join(", ")}]`);
    return `${LL_TYPE_INFO} { i32 ${OBJECT_KIND_CLOSURE}, i32 0, i32 ${CLOSURE_PREFIX_SLOTS + c.captures}, ptr ${kinds}, ptr ${typeName}, i32 ${pre}, i32 ${pre < 0 ? -1 : pre + 1}, i32 0, i32 ${statics.length}, ptr null, ptr ${sptr}, ptr ${fn}, ptr null }`;
  };
}

/** Append only metadata absent from the running image; all ids are filled at idle. */
function patchData(unit: UnitBuilder, view: ProgramView, known: (symbol: string) => boolean, added: string[], freshMethods: ReadonlyMap<string, MirFunc>,
    prior: typeof sym, publish: { slot: string; replacement: string }[], root: ProgramView | undefined) {
  const live = (d: string): boolean => view.reachableDefs === undefined || view.reachableDefs.has(view.canonical(d));
  const types: string[] = [], image: string[] = [], headers: string[] = [];
  const values = unit.symbolTable().classValues.filter(c => !known(unit.sym.sclo(c.key)));
  const classValues = new Map(values.map(c => [c.key, c]));
  const staticRows = new Map<string, StaticTypeMember[]>();
  const globalSlot = root && values.length ? devGlobalSlots(root) : new Map<string, number>();
  const reject = (code: string, symbol: string) =>
    ({ types, image, headers, addedGlobals: [], addedClosures: [], classes: [], issue: { code, symbol } });
  for (const cv of values) {
    const rows = staticTypeMembers(view, cv.cls);
    staticRows.set(cv.key, rows);
    for (const m of rows) {
      // MEMBER_GLOBAL can address only the original isolate globals, never a later image.
      if (m.kind === "field" && !globalSlot.has(m.defKey)) return reject("static_field", m.defKey);
      if (m.kind === "method" && live(m.defKey)) unit.useStaticClosure(m.defKey, unit.sym.sclo(m.defKey));
    }
  }
  if (values.length) publish.push(patchConstructors(unit, values, headers));
  const classes = new Map<string, ClassView>();
  const methodClosures = new Set<string>();
  // A fresh class has no resident switch rows. Its adapters use the same typed thunks and
  // reflection layout as a root class. Inheritance changes still require a new image.
  for (const ref of unit.numberReferences()) {
    if ((ref.kind !== NUM_TYID && ref.kind !== NUM_PRE) || known(ref.symbol) || classes.has(ref.defKey)) continue;
    const cls = view.classInfo(ref.defKey);
    if (cls === undefined) continue;
    if (cls.superDef !== undefined && !known(prior.tyid(cls.defKey))) return reject("inheritance", cls.defKey);
    classes.set(cls.defKey, cls);
    for (const m of cls.methods) {
      if (m.isStatic || m.isAbstract || !live(m.defKey)) continue;
      const d = view.canonical(m.defKey);
      methodClosures.add(d);
      unit.useStaticClosure(d, unit.sym.sclo(d));
      const thunk = unit.sym.cthunk(d, REPKEY_DEFAULT_OPEN);
      if (!known(thunk) && !unit.isDefined(thunk)) added.push(emitMethodClosureThunk(unit, view, d, m.ownerDef, freshMethods.get(d)?.usesThis ?? true));
    }
    for (const a of cls.accessors) {
      const thunk = unit.sym.mthunk(view.canonical(a.defKey));
      if (live(a.defKey) && !known(thunk) && !unit.isDefined(thunk)) added.push(emitMethodThunk(unit, view, a.defKey));
    }
  }
  const symbols = unit.symbolTable();
  const shapes = new Map(symbols.shapes.filter(s => !known(unit.sym.tyid(s.key))).map(s => [s.key, s]));
  const closures = symbols.closureTypes.filter(c => !known(unit.sym.tyid(c.defKey)) && !known(unit.sym.sclo(c.defKey)));
  const noRows: TableInput = { view, classes: [], shapes: [], closures: [], classValueClosures: [], classValues, globalSlot, nativeClasses: new Map() };
  emitPatchSelectors(unit, noRows, symbols, known, added);
  const globals = unit.numberReferences().filter(r => (r.kind === NUM_GOFF || r.kind === NUM_GOFF_TDZ) && !known(r.symbol));
  const rows: string[] = [];
  const ids: string[] = [];
  const define = (symbol: string, text: string): string => { unit.defineGlobal(symbol, text); return llGlobal(symbol); };
  const array = (symbol: string, ty: string, values: readonly string[]): string => values.length === 0 ? "null" :
    define(symbol, `${llGlobal(symbol)} = private constant [${values.length} x ${ty}] [${values.join(", ")}]`);
  const kinds = (values: readonly number[]) => kindsArray(unit, `patch.kinds.${rows.length}`, values);
  const { memberItem } = memberEmitter(unit, view, live, name => unit.strConst(name), methodClosures);
  const parents: string[] = [];
  for (const logical of classes.values()) {
    const { cls, words } = classLayout(view, logical, unit.codec);
    const old = prior.tyid(cls.defKey);
    parents.push(!cls.literalKeys && known(old) ? unit.useExternData(old, "i32", true) : "");
    const slots = words.map(repSlotKind);
    const members = typeMembers({ view, nativeClasses: new Map() }, cls, unit.hot).map((m, k) => memberItem(m, `patch.${rows.length}.${k}`));
    const symbol = unit.sym.members(cls.defKey);
    const ptr = members.length ? define(symbol, `${llGlobal(symbol)} = global [${members.length} x ${unit.codec.layout.LL_MEMBER_INFO}] [${members.join(", ")}]`) : "null";
    if (members.length) added.push(symbol);
    rows.push(objectTypeRow(slots.length, kinds(slots), unit.strConst(cls.name), ptr, members.length, cls.literalKeys === undefined ? 0 : TYPE_FLAG_ANONYMOUS, cls.literalKeys === undefined ? parents.length : -1));
    ids.push(unit.sym.tyid(cls.defKey));
  }
  for (const ref of unit.numberReferences()) if (ref.kind === NUM_SLOT && !known(ref.symbol)) {
    const cls = view.classInfo(ref.defKey);
    const field = cls && fieldNamed(classLayout(view, cls, unit.codec).cls, ref.field);
    if (field === undefined) continue;
    define(ref.symbol, `${llGlobal(ref.symbol)} = constant i32 ${field.slot}`);
    added.push(ref.symbol);
  }
  for (const sh of shapes.values()) {
    const members = sh.fields.map(f => memberInfo(unit, unit.strConst(f.name), f.slot, 0));
    const ptr = array(`patch.members.${rows.length}`, unit.codec.layout.LL_MEMBER_INFO, members);
    rows.push(objectTypeRow(sh.slotCount, kinds(Array<number>(sh.slotCount).fill(SLOT_KIND_VALUE)), unit.strConst("Object"), ptr, members.length));
    ids.push(unit.sym.tyid(sh.key));
  }
  const closureRow = closureEmitter(unit, noRows, live, name => unit.strConst(name), globalSlot);
  for (const c of closures) {
    rows.push(closureRow(c, rows.length, -1, staticRows.get(c.defKey) ?? [], []));
    ids.push(unit.sym.tyid(c.defKey));
  }
  const globalsRow = rows.length;
  if (globals.length > 0) {
    const ptr = kinds(globals.map(r => r.kind === NUM_GOFF_TDZ ? SLOT_KIND_BOOLEAN : SLOT_KIND_VALUE));
    rows.push(`${LL_TYPE_INFO} { i32 ${OBJECT_KIND_GLOBALS}, i32 0, i32 ${globals.length}, ptr ${ptr}, ptr null, i32 0, i32 0, i32 0, i32 0, ptr null, ptr null, ptr null, ptr null }`);
  }
  if (rows.length > 0) {
    const tbl = array("patch.types", LL_TYPE_INFO, rows);
    const bytes = UTF8_ENCODER.encode(unit.name);
    const name = array("patch.name", "i8", [...bytes].map(b => `i8 ${b}`));
    // 0 = refused: no id may be derived from it.
    const args = `ptr %iso, ptr ${name}, i32 ${bytes.length}, ptr ${tbl}, i32 ${rows.length}`;
    if (parents.some(Boolean)) {
      types.push(`  %parents = alloca i32, i32 ${parents.length}, align 4`);
      for (const [i, parent] of parents.entries()) {
        if (parent) types.push(`  %oldtid${i} = load i32, ptr ${parent}, align 4`);
        types.push(`  %parent${i} = getelementptr i32, ptr %parents, i32 ${i}`,
          `  store i32 ${parent ? `%oldtid${i}` : 0}, ptr %parent${i}, align 4`);
      }
      types.push(`  %typebase = call i32 ${layoutEntry(unit, "lith_hot_register")}(${args}, ptr %parents, i32 ${parents.length})`);
    } else types.push(`  %typebase = call i32 ${unit.useRt("lithrt_types_register")}(${args})`);
    types.push(
      "  %types.ok = icmp ne i32 %typebase, 0",
      `  br i1 %types.ok, label %types.done, label %abort.${HOT_ABORTED_TYPES}`,
      "types.done:",
    );
    for (const [i, id] of ids.entries()) {
      define(id, `${llGlobal(id)} = global i32 0, align 4`);
      added.push(id);
      types.push(`  %type${i} = add i32 %typebase, ${i}`, `  store i32 %type${i}, ptr ${llGlobal(id)}, align 4`);
    }
    for (const [i, cls] of [...classes.values()].entries()) {
      if (cls.literalKeys || known(sym.pre(cls.defKey))) continue;
      const cell = sym.allocation(cls.defKey);
      define(cell, `${llGlobal(cell)} = global ptr ${llGlobal(unit.sym.tyid(cls.defKey))}, align ${unit.codec.align}`);
      added.push(cell);
      const lo = sym.pre(cls.defKey), hi = sym.preEnd(cls.defKey);
      for (const s of [lo, hi]) {
        define(s, `${llGlobal(s)} = global i32 0, align 4`);
        added.push(s);
      }
      types.push(`  %heap${i} = call ptr ${unit.useRt("lithrt_isolate_heap")}(ptr %iso)`,
        `  %pre${i} = call i32 ${layoutEntry(unit, "lith_hot_preorder")}(ptr %heap${i}, i32 %type${i})`,
        `  %end${i} = add i32 %pre${i}, 1`, `  store i32 %pre${i}, ptr ${llGlobal(lo)}, align 4`,
        `  store i32 %end${i}, ptr ${llGlobal(hi)}, align 4`);
    }
    if (globals.length > 0) {
      // Negative image index (u32::MAX) is a refusal: never write it into a @lith_goff.* descriptor.
      image.push(
        `  %globalstype = add i32 %typebase, ${globalsRow}`,
        `  %image = call i32 ${unit.useRt("lithrt_image_register")}(ptr %iso, i32 %globalstype)`,
        "  %image.ok = icmp sge i32 %image, 0",
        `  br i1 %image.ok, label %image.done, label %abort.${HOT_ABORTED_IMAGE}`,
        "image.done:",
      );
      for (const [i, ref] of globals.entries()) {
        define(ref.symbol, `${llGlobal(ref.symbol)} = global { i32, i32 } { i32 0, i32 ${i} }, align 4`);
        added.push(ref.symbol);
        image.push(`  store i32 %image, ptr ${llGlobal(ref.symbol)}, align 4`);
        if (ref.kind === NUM_GOFF_TDZ && known(sym.goff(view.canonical(ref.defKey)))) {
          // `iso.images[image]` already points directly at slot 0 (`object.add(1)` in units.rs).
          image.push(
            `  %imgs.p.${i} = getelementptr inbounds i8, ptr %iso, ${unit.codec.word} ${unit.codec.layout.OFF_ISOLATE_IMAGES}`,
            `  %imgs.${i} = load ptr, ptr %imgs.p.${i}, align ${unit.codec.align}`,
            `  %img.slot.${i} = getelementptr inbounds ptr, ptr %imgs.${i}, i32 %image`,
            `  %img.base.${i} = load ptr, ptr %img.slot.${i}, align ${unit.codec.align}`,
            `  %tdz.p.${i} = getelementptr inbounds ${unit.codec.word}, ptr %img.base.${i}, i32 ${i}`,
            `  store i32 1, ptr %tdz.p.${i}, align 4`,
          );
        }
      }
    }
  }
  const addedClosures: string[] = []; // detour-ok: result list, read once by HotImageState
  for (const d of symbols.staticClosures) {
    if (known(unit.sym.sclo(d))) continue;
    addedClosures.push(classValues.get(d)?.cls ?? d);
    const thunk = closureThunk(unit, classValues, d);
    const symbol = unit.sym.sclo(d);
    define(symbol, `${llGlobal(symbol)} = global { i32, i32, ptr, ${unit.codec.word} } { i32 ${IMMORTAL_COUNT}, i32 0, ptr ${thunk}, ${unit.codec.word} 0 }, align ${unit.codec.align}`);
    added.push(symbol);
    // Not read-only: properties assigned to the function go to its own ext word (object/ext.rs), as the image has no global slot for it.
    const n = headers.length;
    headers.push(
      `  %cloty${n} = load i32, ptr ${unit.useNumber(NUM_TYID, d, "", unit.sym.tyid(d))}, align 4`,
      `  %clohdr${n} = or i32 %cloty${n}, ${HF_STATIC}`,
      `  %cloptr${n} = getelementptr i8, ptr ${llGlobal(symbol)}, i32 ${OFF_TYPE_AND_FLAGS}`,
      `  store i32 %clohdr${n}, ptr %cloptr${n}, align 4`,
    );
  }
  return { types, image, headers, addedGlobals: globals.map(r => view.canonical(r.defKey)), addedClosures, classes: [...classes.values()].filter(c => c.literalKeys === undefined).map(c => c.defKey), issue: undefined };
}

function objectTypeRow(slots: number, kinds: string, name: string, members: string, count: number, flags: number = TYPE_FLAG_ANONYMOUS, pre = -1): string {
  return `${LL_TYPE_INFO} { i32 ${OBJECT_KIND_OBJECT}, i32 ${flags}, i32 ${slots}, ptr ${kinds}, ptr ${name}, i32 ${pre}, i32 ${pre < 0 ? -1 : pre + 1}, i32 ${count}, i32 0, ptr ${members}, ptr null, ptr null, ptr null }`;
}

/** Emit demanded adapters beside their implementations, so LLVM can inline across the boundary. */
export function emitModuleUnit(view: ProgramView, mod: MirModule, instances: readonly MirInstance[], rt?: RtBindingTable, native?: NativeBindings, thunks: ThunkOptions = {}): EmittedUnit {
  const fp = thunks.framePointers === true || thunks.lineTables === true;
  const unit = new UnitBuilder(sym.moduleUnit(mod.moduleKey), rt, {
    numbering: thunks.numbering, dev: thunks.numbering === undefined, hot: thunks.hot === true, framePointers: fp,
  });
  if (thunks.lineTables === true) {
    unit.debug = new DebugInfo(mod.moduleKey, mod.lineStarts, thunks.sourceBytes);
    unit.debug.sources = thunks.sources;
  }
  const entries = new Map<MirInstance, number[]>(); // detour-ok: share the single-block instruction list between ABI selection and emission
  if (thunks.numbering && !fp) {
    for (const inst of instances) if (scalarLeaf(view, inst, entries)) unit.scalarLeaves.add(inst.defKey);
  }
  for (const inst of instances) {
    unit.includeInRoot = thunks.rootInstances?.has(inst) ?? true;
    new FuncEmitter(unit, view, inst, native, thunks.sourceBytes, entries.get(inst)).emit(thunks.numbering === undefined && thunks.hot === true);
  }
  unit.includeInRoot = true;
  const natives = nativeEntriesOf(view, native, mod.moduleKey);
  const live = (d: string): boolean => view.reachableDefs === undefined || view.reachableDefs.has(view.canonical(d));
  const emit = (def: string): boolean => {
    unit.includeInRoot = live(def);
    return (thunks.numbering === undefined && !thunks.pruneDead) || unit.includeInRoot;
  };
  for (const [def, f] of natives) if (emit(def)) emitNativeStub(unit, view, def, f);
  const localClosures = thunks.demand !== undefined
    ? undefined
    : new Set(instances.flatMap(i => [...referencesOf(view, i).closures])); // detour-ok: open-world intra-module closure reference set
  const closure = (def: string, rep: string, fn?: MirFunc): void => {
    const key = view.canonical(def), symbol = sym.cthunk(key, rep);
    if (thunks.demand !== undefined) {
      if (!thunks.demand.has(symbol)) return;
    } else {
      const d = view.decl(def);
      const privateFn = d?.kind === DECL_FUNC && (d.flags & DECL_FLAG_TOPLEVEL) !== 0 && !d.entryExport && thunks.exported?.has(key) !== true;
      if (privateFn && !localClosures!.has(key)) return;
    }
    emitClosureThunk(unit, view, def, rep, fn);
  };
  for (const inst of instances) if (inst.func.kind === FK_NORMAL) {
    unit.includeInRoot = thunks.rootInstances?.has(inst) ?? true;
    closure(inst.defKey, inst.repKey, inst.func);
  }
  // A native class's static methods are plain functions too (no receiver): its class value carries their closures.
  for (const [def] of natives) {
    const d = view.decl(def);
    if (d !== undefined && emit(def) && (d.kind === DECL_FUNC || (d.kind === DECL_METHOD && (d.flags & DECL_FLAG_STATIC) !== 0))) closure(def, REPKEY_DEFAULT_OPEN);
  }
  const methods = new Map(instances.filter(i => i.func.kind === FK_METHOD).map(i => [view.canonical(i.defKey), i.func])); // detour-ok: module FK_METHOD map for usesThis and private method closures
  const wanted = (def: string, symbol: string): boolean => emit(def) && view.decl(def)?.moduleKey === mod.moduleKey && !unit.isDefined(symbol) && (thunks.demand === undefined || thunks.demand.has(symbol));
  for (const cls of classesOfModule(view, mod.moduleKey)) {
    if (!emit(cls.defKey)) continue;
    for (const m of cls.methods) {
      if (m.isStatic || m.isAbstract) continue;
      const key = view.canonical(m.defKey);
      if (wanted(key, sym.mthunk(key))) emitMethodThunk(unit, view, key);
      if (wanted(key, sym.cthunk(key, REPKEY_DEFAULT_OPEN))) emitMethodClosureThunk(unit, view, key, m.ownerDef, methods.get(key)?.usesThis ?? true);
    }
    for (const a of cls.accessors) if (wanted(a.defKey, sym.mthunk(view.canonical(a.defKey)))) emitMethodThunk(unit, view, a.defKey);
  }
  // A directly referenced method closure (e.g. #m.bind) can have no virtual slot.
  for (const key of localClosures ?? methods.keys()) {
    const method = methods.get(key);
    if (method === undefined || !wanted(key, sym.cthunk(key, REPKEY_DEFAULT_OPEN))) continue;
    const owner = view.decl(key)?.ownerDef;
    if (owner !== undefined) emitMethodClosureThunk(unit, view, key, owner, method.usesThis ?? true);
  }
  // Release immediates are part of the hashed LLVM bytes.
  return unit.finish(`; ${unit.name}.ll\nsource_filename = ${llStr(mod.moduleKey)}\n`);
}

export type EntryForm = "binary" | "library";
/** Emit only the program entry. The selected archive supplies the binary launcher. */
export function emitProgramEntry(unit: UnitBuilder, form: EntryForm = "binary", patchable = unit.hot, debuggers: readonly string[] = []): void {
  let register = debuggers.map(symbol => `  call void ${unit.useExternFn(symbol, "void", [])}()\n`).join("");
  if (patchable) {
    register += `  call void ${unit.useRt("lithrt_set_idle_hook")}(ptr ${unit.useExternFn("lith_hot_idle", "void", ["ptr", "ptr"])}, ptr @lith_hot_table)\n`;
  }
  const library = form === "library";
  // An embedding callback tells the runtime that this isolate does not own the process.
  // The two-argument entry retains no external isolate handle.
  if (library) unit.define("lith_embedded_ready", { ret: "void", params: ["ptr %reference", "ptr %ctx"], linkage: "internal", bare: true }, `entry:
  call void ${unit.useRt("lithrt_isolate_reference_release")}(ptr %reference)
  ret void
}`);
  unit.define("lith_ts_main", { ret: "i32", params: ["i32 %argc", "ptr %argv"], bare: true }, `entry:
${register}  %code = call i32 ${unit.useRt("lithrt_main")}(i32 %argc, ptr %argv, ptr ${library ? "@lith_embedded_ready" : "null"}, ptr null)
  ret i32 %code
}`);
  if (!library) {
    const launch = unit.useExternFn("lith_host_main", "i32", ["i32", "ptr", "ptr"]);
    unit.define("main", { ret: "i32", params: ["i32 %argc", "ptr %argv"], bare: true }, `entry:
  %code = call i32 ${launch}(i32 %argc, ptr %argv, ptr @lith_ts_main)
  ret i32 %code
}`);
  }
}

export interface ProgRootInput {
  readonly entryNames?: readonly string[] | undefined;
  readonly entryForm?: EntryForm | undefined;
  /** Release: adapter entries of built-in method values go into the thunks unit with the other adapter entries. */
  readonly builtinThunks?: UnitBuilder | undefined;
  readonly numbering?: ReleaseNumbering | undefined;
  /** Only dev builds backed by an archive declaring the hot capability. */
  readonly hot?: boolean | undefined;
  /** With `hot`: publish the addresses of the program for patches (default true). A program that no watch started takes none, and its
   * table would only keep every function in the link. */
  readonly patchable?: boolean | undefined;
  /** The entries of the runtime's debuggers, for a program built for inspection. They are linked because this program calls them. */
  readonly debuggers?: readonly string[] | undefined;
  readonly view: ProgramView;
  /** Layout hash and guard symbol from the liblith.a manifest (`lith_layout_v<hash>`). */
  readonly layoutHash: bigint;
  readonly layoutSymbol: string;
  /** Modules taking part in the link (in initOrder); the program root calls each one's `<module_init>` in turn. */
  readonly modules: readonly string[];
  readonly entryInitOrders?: readonly (readonly string[])[] | undefined;
  readonly units: readonly UnitSymbolTable[];
  /** Native classes (classes with a manifest class row, m5-native-app.ts): type row `ObjectKind::Native`, instances allocated by Rust. */
  readonly nativeClasses?: NativeClasses | undefined;
  /** The table of `lithrt_*` entries (prog_root references lithrt_main and other entries). */
  readonly rt?: RtBindingTable | undefined;
  /** The Intl data pack (feature groups the program uses: intlGroupsOf in m5-native-app.ts); omitted only when the program uses no Intl (no groups), then a placeholder symbol is emitted. */
  readonly intlData?: IntlDataFile | undefined;
  /** JIT host: the archive's platform entry symbols for `lith_platform_symbols` (m5-native-app.ts platformSymbolDefs); empty otherwise. */
  readonly platformSymbols?: readonly string[] | undefined;
  /** Attach frame-pointer attributes ("non-leaf" in release, "all" in dev). */
  readonly framePointers?: boolean | undefined;
}

/**
 * The program root, split into several units: dispatch tables, property read tables (including `in`) and property write tables one each (the largest functions of the root, so the pool compiles them in parallel),
 * the rest (TypeInfo table, program-side symbols, number symbols) is the last. The root defines the static closures and number symbols the tables reference; the other units only declare them.
 */
/** The four units of the program root (compiled in parallel); together they are the root, never one of them alone. */
export const PROG_ROOT_UNITS = ["prog_root", "prog_dispatch", "prog_props_get", "prog_props_set"] as const;

export function emitProgRoot(input: ProgRootInput): EmittedUnit[] {
  const base = input.view;
  const live = (def: string): boolean => base.reachableDefs === undefined || base.reachableDefs.has(base.canonical(def));
  let cachedClasses: readonly ClassView[] | undefined;
  let cachedStdGlobals: ReadonlyMap<string, string> | undefined;
  const view: ProgramView = overrideProgramView(base, {
    allClasses: () => (cachedClasses ??= base.allClasses().filter(c => live(c.defKey))),
    stdGlobalClasses: () => (cachedStdGlobals ??= new Map([...base.stdGlobalClasses()].filter(([, d]) => live(d)))), // detour-ok: memoize filtered stdGlobalClasses once per emitProgRoot
  });
  const [rootName, dispatchName, readName, writeName] = PROG_ROOT_UNITS;
  const rootOpts = { numbering: input.numbering, dev: input.numbering === undefined, hot: input.hot === true, framePointers: input.framePointers };
  const unit = new UnitBuilder(rootName, input.rt, rootOpts);
  const dispatchUnit = new UnitBuilder(dispatchName, input.rt, rootOpts);
  const readUnit = new UnitBuilder(readName, input.rt, rootOpts);
  const writeUnit = new UnitBuilder(writeName, input.rt, rootOpts);
  const ice = (what: string): MirIce => new MirIce("prog_root", -1, what);

  const layout = input.numbering?.finishLayout();
  const { classes, rows, generated, counter } = layout?.classes ?? classNumbering(view, input.nativeClasses, unit.codec);

  // Shape and closure types: union of the units' registrations. Dev sorts by key after the classes; release reuses the type numbers assigned at module emission.
  const shapeRefs = new Map<string, ShapeRef>();
  const closureSlots = new Map<string, number>();
  const tdzFlags = new Set<string>();
  const staticClosures = new Set<string>();
  const classValues = new Map<string, ClassValueRef>();
  for (const u of input.units) {
    for (const sh of u.shapes) shapeRefs.set(sh.key, sh);
    for (const c of u.closureTypes) {
      const old = closureSlots.get(c.defKey);
      if (old !== undefined && old !== c.captures) throw ice(`closure ${c.defKey} made with ${old} and ${c.captures} captures`);
      closureSlots.set(c.defKey, c.captures);
    }
    for (const r of u.referencedNumberSymbols) if (r.kind === NUM_GOFF_TDZ) tdzFlags.add(view.canonical(r.defKey));
    for (const d of u.staticClosures) staticClosures.add(d);
    for (const c of u.classValues) {
      const old = classValues.get(c.key);
      if (old === undefined || c.factory < old.factory) classValues.set(c.key, c);
    }
  }
  // Method values read dynamically: static closures only for implementations property tables can hit;
  // the runtime reads every own key of a literal class (Object.values / entries / assign, own_get in object/ext.rs) and the ToPrimitive probe methods
  // (TO_PRIMITIVE_METHODS, get_property in ext.rs); they need static closures too: the method rows of TypeInfo.members carry them
  const demands = new SelectorDemands();
  const access = (kind: string): AccessKind => kind === "get" ? "Get" : kind === "set" ? "Set" : "HasOwn";
  const stdMethodNames = reflectReadNames(view, classes);
  // An object that is known by its type has these from the library as well.
  const ofPlainObject = (name: string): boolean => view.stdPrototypeMethod("Object", name) !== undefined;
  for (const name of stdMethodNames) demands.add(name, "Get");
  for (const u of input.units) {
    for (const d of u.dispatchTables) {
      const receivers = unit.dev ? OPEN_RECEIVERS : d.receivers ?? OPEN_RECEIVERS;
      demands.add(d.selector, "Call", receivers);
      if (receivers.kind === "Open" || ofPlainObject(d.selector)) stdMethodNames.add(d.selector);
    }
    for (const p of u.propTables) {
      const receivers = unit.dev ? OPEN_RECEIVERS : p.receivers ?? OPEN_RECEIVERS;
      demands.add(p.name, access(p.kind), receivers);
      if (p.kind === "get" && (receivers.kind === "Open" || ofPlainObject(p.name))) stdMethodNames.add(p.name);
    }
  }
  const stdMethodClosures = new Map<string, { readonly def: string; readonly name: string }>();
  const orderedStdNames = [...stdMethodNames].sort((a, b) =>
    Number(jsName(a, 0) !== a) - Number(jsName(b, 0) !== b) || compareLex(a, b));
  for (const name of orderedStdNames) {
    for (const owner of METHOD_OWNERS) {
      const member = view.stdPrototypeMethod(owner, name);
      if (member === undefined || !live(member.defKey)) continue;
      const def = member.defKey;
      if (!member.takesSelf) {
        staticClosures.add(def);
        closureSlots.set(def, 0);
        continue;
      }
      const key = sym.stdMethodKey(def);
      if (stdMethodClosures.has(key)) continue;
      stdMethodClosures.set(key, { def, name: jsName(name, 0) });
      staticClosures.add(key);
      closureSlots.set(key, 0);
      if (input.builtinThunks !== undefined) emitMethodClosureThunk(input.builtinThunks, view, def, undefined, true);
    }
  }
  // Future selectors may call any live method through TypeInfo.members.
  if (unit.hot) for (const cls of classes) for (const method of cls.methods) {
    if (!method.isStatic && !method.isAbstract && live(method.defKey)) {
      const key = view.canonical(method.defKey);
      staticClosures.add(key);
      closureSlots.set(key, 0);
    }
  }
  for (const cls of classes) {
    const litSet = cls.literalKeys !== undefined ? new Set(cls.literalKeys) : undefined; // detour-ok: O(1) literalKeys membership for object-literal class
    for (const m of cls.methods) {
      if (needsMethodClosure(demands, cls, m, litSet)) {
        const key = view.canonical(m.defKey);
        staticClosures.add(key);
        if (!closureSlots.has(key)) closureSlots.set(key, 0);
      }
    }
    for (const [name, def] of libraryFunctions(cls)) {
      if (!live(def) || !(unit.hot || demands.selects(name, "Get", cls.defKey) || demands.selects(name, "Call", cls.defKey))) continue;
      staticClosures.add(view.canonical(def));
      closureSlots.set(view.canonical(def), 0);
    }
  }
  // std `@reflect` global classes (lith-core takes `Error` through lithrt_reflect_global to call `fromNative`): their class values are needed
  // (static closure + closure type row with statics). If the program never used one as a value there is no `@new` factory, and the code is the throw-only NO_CTOR_THUNK
  const stdGlobals = reflectGlobals(view);
  for (const cls of unnamedClassValues(view, classes, demands)) {
    const key = sym.ctorKey(cls);
    if (!classValues.has(key)) {
      classValues.set(key, { key, cls, factory: "" });
    }
    staticClosures.add(key);
    if (!closureSlots.has(key)) closureSlots.set(key, 0);
  }
  // TypeInfo.statics of class-value rows: one static closure per static method (including inherited), carried by the member row (also the static method value `k.m` read through the class value)
  const staticRows = new Map<string, StaticTypeMember[]>();
  for (const cv of classValues.values()) {
    const rows = staticTypeMembers(view, cv.cls);
    staticRows.set(cv.key, rows);
    for (const d of staticMethodClosures(view, cv.cls, rows, demands, live)) {
      staticClosures.add(d);
      if (!closureSlots.has(d)) closureSlots.set(d, 0);
    }
  }
  let nextType = TYPE_FIRST_GENERATED + 1 + generated.length;
  const shapeRows: ShapeRow[] = [...shapeRefs.keys()].sort().map((key) => {
    const sh = shapeRefs.get(key)!;
    return { ...sh, typeId: input.numbering?.typeId(key) ?? nextType++ };
  });
  const closureRows = [...closureSlots.keys()].sort().map((defKey) => ({ defKey, captures: closureSlots.get(defKey)!, typeId: input.numbering?.typeId(defKey) ?? nextType++ }));
  const otherType = new Map<string, number>();
  for (const s of shapeRows) otherType.set(s.key, s.typeId);
  for (const c of closureRows) otherType.set(c.defKey, c.typeId);

  const globalSlot = layout?.globals ?? devGlobalSlots(base);
  const tdzList = [...tdzFlags].sort();
  const tdzSlot = input.numbering?.tdz ?? new Map<string, number>();
  if (input.numbering === undefined) tdzList.forEach((d, k) => tdzSlot.set(d, globalSlot.size + k));

  // ---- TypeInfo table ----
  const typeRows: string[] = [];
  const defs: string[] = [];
  const builtinRow = `${LL_TYPE_INFO} { i32 ${OBJECT_KIND_BUILTIN}, i32 0, i32 0, ptr null, ptr null, i32 0, i32 0, i32 0, i32 0, ptr null, ptr null, ptr null, ptr null }`;
  const boundBuiltin = new Map<number, ClassRow>();
  for (const row of rows.values()) if (row.typeId < TYPE_FIRST_GENERATED) boundBuiltin.set(row.typeId, row);
  for (let t = 0; t < TYPE_FIRST_GENERATED; t++) {
    const row = boundBuiltin.get(t);
    typeRows.push(row === undefined ? builtinRow : `${LL_TYPE_INFO} { i32 ${OBJECT_KIND_BUILTIN}, i32 0, i32 0, ptr null, ptr null, i32 ${row.pre}, i32 ${row.preEnd}, i32 0, i32 0, ptr null, ptr null, ptr null, ptr null }`);
  }
  // Reflect member table (TypeInfo.members, lithrt_reflect_*; the member set comes from m5-members.ts) and the FunctionInfo of closure rows; names are static strings shared by equal names
  const memberNames = new Map<string, string>();
  const memberName = (text: string): string => {
    let at = memberNames.get(text);
    if (at === undefined) {
      at = `@member.name.${memberNames.size}`;
      memberNames.set(text, at);
      defs.push(staticStringDef(at, text, "private unnamed_addr"));
    }
    return at;
  };
  const { fieldPredicate, memberItem } = memberEmitter(unit, view, live, memberName, staticClosures);
  // `@reflect` trampoline rows (m5-reflect.ts) follow the property rows: they carry MEMBER_REFLECT and are operation rows of lithrt_reflect_*, not properties
  // (object/ext.rs ignores them)
  const reflectItem = (r: { readonly name: string; readonly slot?: number; readonly flags: number; readonly methodInfo?: string | undefined; readonly valueType?: number | undefined }): string =>
    memberInfo(unit, memberName(r.name), r.slot ?? 0, r.flags, { info: r.methodInfo, accepts: fieldPredicate(r.valueType) });
  const hotMembers: string[] = [];
  const membersArray = (name: string, members: readonly TypeMember[], reflect: readonly ReflectMember[] = [], owner?: string): { readonly ptr: string; readonly count: number } => {
    // The write trampoline of a `@reflect` field merges into its data row (one row per property, ext.rs reads it by slot); method / accessor trampolines are separate operation rows
    const isField = (r: ReflectMember): boolean => (r.flags & MEMBER_REFLECT) !== 0 && (r.flags & (MEMBER_METHOD | MEMBER_GETTER | MEMBER_SETTER)) === 0;
    const fields = new Map(reflect.filter(isField).map((r) => [r.name, r]));
    const items = members.map((m, k) => memberItem(m, `${name}.${k}`, m.kind === "data" ? fields.get(m.name) : undefined));
    for (const r of reflect) if ((r.flags & MEMBER_REFLECT) !== 0 && !isField(r)) items.push(reflectItem(r));
    if (items.length === 0) return { ptr: "null", count: 0 };
    if (unit.hot && owner !== undefined && members.some(m => m.kind === "method" || m.kind === "accessor")) {
      const symbol = sym.members(owner);
      const ptr = llGlobal(symbol);
      hotMembers.push(symbol);
      unit.defineGlobal(symbol, `${ptr} = hidden global [${items.length} x ${unit.codec.layout.LL_MEMBER_INFO}] [${items.join(", ")}]`);
      return { ptr, count: items.length };
    }
    defs.push(`@${name} = private constant [${items.length} x ${unit.codec.layout.LL_MEMBER_INFO}] [${items.join(", ")}]`);
    return { ptr: `@${name}`, count: items.length };
  };
  const staticExtBase = globalSlot.size + tdzSlot.size;
  const globalKinds = Array<number>(staticExtBase + staticClosures.size).fill(SLOT_KIND_VALUE);
  for (const slot of tdzSlot.values()) globalKinds[slot] = SLOT_KIND_BOOLEAN;
  const gkinds = kindsArray(unit, "globals.kinds", globalKinds);
  // Reflect member rows (`@reflect`, m5-reflect.ts): MemberInfo carries MethodInfo
  const reflectArray = (name: string, rows: readonly ReflectRow[]): string => {
    if (rows.length === 0) return "null";
    const items = rows.map(reflectItem);
    defs.push(`@${name} = private constant [${rows.length} x ${unit.codec.layout.LL_MEMBER_INFO}] [${items.join(", ")}]`);
    return `@${name}`;
  };
  const globalRows = reflectGlobalRows(unit, defs, stdGlobals, (cls) => llGlobal(sym.sclo(sym.ctorKey(cls))));
  const gmembers = reflectArray("globals.members", globalRows);
  typeRows.push(`${LL_TYPE_INFO} { i32 ${OBJECT_KIND_GLOBALS}, i32 0, i32 ${globalKinds.length}, ptr ${gkinds}, ptr null, i32 0, i32 0, i32 ${globalRows.length}, i32 0, ptr ${gmembers}, ptr null, ptr null, ptr null }`);
  // Property read / write tables `@reflect` trampolines need (NeedProp in m5-reflect.ts): emitted later with the tables the units reference
  const reflectProps = new Map<string, { kind: "get" | "set"; name: string }>();
  const needProp = (kind: "get" | "set", name: string): void => { reflectProps.set(sym.prop(kind, name), { kind, name }); };
  const brands = new Map<string, number>();
  const globalClasses = view.stdGlobalClasses();
  // Brand numbers are AbiSpec.lean's STD_BRAND_*: the generated groups carry the number, not their position.
  for (const [brand, names] of STD_BRAND_GROUPS) {
    for (const name of names) {
      const def = brand === STD_BRAND_STD_STATE ? view.langItem(name) : globalClasses.get(name);
      if (def !== undefined) brands.set(def, brand);
    }
  }
  function brandOf(cls: ClassView): number {
    for (let c: ClassView | undefined = cls; c !== undefined; c = c.superDef === undefined ? undefined : view.classInfo(c.superDef)) {
      const brand = brands.get(c.defKey);
      if (brand !== undefined && (brand !== STD_BRAND_STD_STATE || c === cls)) return brand;
    }
    return 0;
  }
  // Classes, shapes and closures share one dense space in release.
  // Size it before indexed writes (out-of-bounds assignments trap on the native host).
  const count = generated.length + shapeRows.length + closureRows.length;
  for (let i = 0; i < count; i++) typeRows.push("");
  generated.forEach(({ cls, words }, k) => {
    const row = rows.get(cls.defKey)!;
    // Native classes: lithrt_native_type finds the Native row by name, layout and tracing belong to Rust's vtable (no TS slots): slot count 0, no slot kind table
    const kind = input.nativeClasses?.has(cls.defKey) === true ? OBJECT_KIND_NATIVE : OBJECT_KIND_OBJECT;
    const kinds = kind === OBJECT_KIND_NATIVE ? [] : words.map(repSlotKind);
    const kptr = kindsArray(unit, `class.kinds.${k}`, kinds);
    const nameSym = `@class.name.${k}`;
    defs.push(staticStringDef(nameSym, cls.name, "private unnamed_addr"));
    // Native classes also carry the lith-macros qualified name (lithrt_native_type finds the row by it, NativeClassInfo.typeName)
    const typeName = input.nativeClasses?.get(cls.defKey)?.typeName;
    const nativeSym = typeName === undefined ? "null" : `@class.native.${k}`;
    if (typeName !== undefined) defs.push(staticStringDef(nativeSym, typeName, "private unnamed_addr"));
    const members = typeMembers({ view, nativeClasses: input.nativeClasses ?? new Map() }, cls, unit.hot);
    // Cross-program clones and the debugger also need the names of private and internal backing slots (e.g. #state).
    // Hidden data rows are metadata only, never JS properties.
    const brand = brandOf(cls);
    if (brand !== 0) {
      for (const f of cls.fields) if (isUnreachableByName(f)) {
        members.push({ kind: "data", name: f.name, slot: f.slot, flags: MEMBER_HIDDEN, valueType: undefined });
      }
    }
    // `@reflect` members also get trampoline rows (m5-reflect.ts); reads and writes by name go through the property tables, whose names are recorded in reflectProps
    const reflect = kind === OBJECT_KIND_NATIVE ? [] : reflectInstanceMembers(unit, view, defs, reflectMembers(view, cls), k, needProp);
    const m = membersArray(`class.members.${k}`, members, reflect, cls.defKey);
    const flags = (brand << TYPE_STD_BRAND_SHIFT) | (cls.literalKeys !== undefined ? TYPE_FLAG_ANONYMOUS : 0) | (members.some((x) => x.kind === "data" && x.inherited !== undefined) ? TYPE_FLAG_INHERITED_SLOTS : 0);
    typeRows[row.typeId] = `${LL_TYPE_INFO} { i32 ${kind}, i32 ${flags}, i32 ${kinds.length}, ptr ${kptr}, ptr ${nameSym}, i32 ${row.pre}, i32 ${row.preEnd}, i32 ${m.count}, i32 0, ptr ${m.ptr}, ptr null, ptr null, ptr ${nativeSym} }`;
  });
  // What a computed key finds on the prototype of an array (std's `in`, and the reads and writes that refuse it): the names are enough.
  if (unit.hot || ["in", "rejectMethod"].some((name) => live(view.langItem(name) ?? ""))) {
    const m = membersArray("array.members", (view.stdOwnerMembers?.("Array") ?? []).map(({ name, defKey }) =>
      ({ kind: "method", name, method: { defKey, ownerDef: defKey }, flags: MEMBER_METHOD | MEMBER_HIDDEN })));
    for (const typeId of METHOD_OWNER_TYPES.Array) typeRows[typeId] = `${LL_TYPE_INFO} { i32 ${OBJECT_KIND_BUILTIN}, i32 0, i32 0, ptr null, ptr null, i32 0, i32 0, i32 ${m.count}, i32 0, ptr ${m.ptr}, ptr null, ptr null, ptr null }`;
  }
  let pre = counter;
  defs.push(staticStringDef("@shape.name", "Object", "private unnamed_addr"));
  shapeRows.forEach((sh, k) => {
    const kptr = kindsArray(unit, `shape.kinds.${k}`, Array<number>(sh.slotCount).fill(SLOT_KIND_VALUE));
    const m = membersArray(`shape.members.${k}`, sh.fields.map(({ name, slot }) => ({ kind: "data", name, slot, flags: 0, valueType: undefined })));
    typeRows[sh.typeId] = objectTypeRow(sh.slotCount, kptr, "@shape.name", m.ptr, m.count);
  });
  const closureRow = closureEmitter(unit, { view, classValues, stdMethodClosures }, live, memberName, globalSlot);
  let nextStaticExtSlot = staticExtBase;
  closureRows.forEach((c, k) => {
    const cv = classValues.get(c.defKey);
    const rows = staticRows.get(c.defKey) ?? [];
    const statics = reflectStaticRows(unit, view, defs, rows, k, needProp).map(reflectItem);
    if (staticClosures.has(c.defKey)) {
      // Static closures hold their own-property ext table in a per-isolate Globals slot.
      const extSlot = nextStaticExtSlot++;
      // A constructor can inherit an own shadow added to another materialized constructor.
      let parent = cv === undefined ? undefined : view.classInfo(cv.cls)?.superDef;
      while (parent !== undefined && !classValues.has(sym.ctorKey(parent))) parent = view.classInfo(parent)?.superDef;
      const base = parent === undefined ? "0" : `ptrtoint (ptr ${llGlobal(sym.sclo(sym.ctorKey(parent)))} to ${unit.codec.word})`;
      statics.push(memberInfo(unit, "null", extSlot, MEMBER_GLOBAL | MEMBER_HIDDEN | MEMBER_NON_ENUMERABLE, { value: base }));
    }
    typeRows[c.typeId] = closureRow(c, k, pre++, rows, statics);
  });
  if (nextStaticExtSlot !== staticExtBase + staticClosures.size) {
    throw ice(`static closure ext slot count mismatch: assigned ${nextStaticExtSlot - staticExtBase}, expected ${staticClosures.size}`);
  }
  for (const d of [...staticClosures].sort()) {
    const tid = otherType.get(d);
    if (tid === undefined) throw ice(`static closure ${d} has no type row`);
    const thunk = closureThunk(unit, classValues, d);
    // A shared .data.rel.ro would root every adapter when just one closure survives.
    const symbol = sym.sclo(d);
    const group = unit.elfComdat(symbol);
    unit.defineGlobal(symbol, `${llGlobal(symbol)} = hidden constant { i32, i32, ptr, ${unit.codec.word} } { i32 ${IMMORTAL_COUNT}, i32 ${tid | HF_STATIC | HF_READ_ONLY}, ptr ${thunk}, ${unit.codec.word} 0 },${group ? group + "," : ""} align ${unit.codec.align}`);
  }
  const typeCount = typeRows.length;
  // Registered by symbol name as defined in this unit: type checks in the program root (field checks of the property write tables etc., m5-type-check.ts) then do not emit an external declaration
  unit.defineGlobal(TYPE_INFOS, `${llGlobal(TYPE_INFOS)} = hidden constant [${typeCount} x ${LL_TYPE_INFO}] [\n  ${typeRows.join(",\n  ")}\n]`);
  unit.defineGlobal(TYPE_COUNT, `${llGlobal(TYPE_COUNT)} = hidden constant i32 ${typeCount}`);
  const entryOrders = input.entryInitOrders ?? [input.modules];
  defs.push(`@entry.infos = private constant [${entryOrders.length} x ${LL_ENTRY_INFO}] [${entryOrders.map(() => `${LL_ENTRY_INFO} { ptr null, i32 ${TYPE_FIRST_GENERATED} }`).join(", ")}]`);
  defs.push(`@lithprog_info = constant ${LL_PROGRAM_INFO} { i64 ${i64Lit(input.layoutHash)}, ptr ${llGlobal(TYPE_INFOS)}, i32 ${typeCount}, i32 ${entryOrders.length}, ptr @entry.infos, ptr ${input.platformSymbols?.length ? llGlobal(PLATFORM_SYMBOLS) : "null"} }`);
  // Layout guard: putting only an external declaration in llvm.used creates no undefined reference; an entity with a relocation is needed (as packages/llvm/test/hello.ll.in)
  defs.push(`${llGlobal(input.layoutSymbol)} = external constant i8`);
  defs.push(`@layout.guard = private constant ptr ${llGlobal(input.layoutSymbol)}, align ${unit.codec.align}`);
  // Intl data pack (lith-core kernel/intl_data.rs): given by the driver (driver/project/intl-data.ts) when the program uses native entries with an Intl feature group; otherwise only a placeholder symbol
  pushAll(defs, intlDataDefs(input.intlData, input.rt?.triple));
  pushAll(defs, platformSymbolDefs(unit, input.platformSymbols ?? []));
  const retained = ["ptr @layout.guard"];
  if (input.entryNames?.length) {
    if (input.entryNames.length > entryOrders.length) throw new Error("missing named entry initialization order");
    // The embedding host supplies a fresh isolate. Every thunk has the same status ABI as lithprog_init.
    const rows = input.entryNames.map((name, i) => {
      const bytes = UTF8_ENCODER.encode(name + "\0");
      defs.push(`@entry.name.${i} = private constant [${bytes.length} x i8] ${llBytes(bytes)}`);
      unit.define("entry.init." + i, { ret: "i32", params: ["ptr %iso"], linkage: "internal", bare: true }, `  %status = call i32 @lithprog_init(ptr %iso, i32 ${i})
  ret i32 %status
}`);
      return `{ ptr, ptr } { ptr @entry.name.${i}, ptr @entry.init.${i} }`;
    });
    rows.push("{ ptr, ptr } zeroinitializer");
    defs.push(`@LithEntryTable = constant [${rows.length} x { ptr, ptr }] [${rows.join(", ")}]`);
    retained.push("ptr @LithEntryTable");
  }
  defs.push(`@llvm.used = appending global [${retained.length} x ptr] [${retained.join(", ")}], section "llvm.metadata"`);

  // ---- Number symbols (only referenced ones are defined) ----
  const numberDefs = new Map<string, string>();
  // ---- Selector and property dispatch tables ----
  const tableInput: TableInput = {
    view, stdMethodClosures, classes: [...new Set(rows.values())].sort((a, b) => a.typeId - b.typeId), shapes: shapeRows, closures: closureRows, classValueClosures: closureRows.filter((c) => classValues.has(c.defKey)), classValues, globalSlot,
    nativeClasses: input.nativeClasses ?? new Map(),
  };
  for (const p of reflectProps.values()) demands.add(p.name, access(p.kind));
  const selectorRows = (key: string, kind: AccessKind): TableInput => {
    const demand = demands.get(key, kind);
    if (unit.dev || demand?.kind !== "Closed" || kind === "HasOwn") return tableInput;
    const keys = new Set(demand.keys);
    return { ...tableInput, closedReceivers: true, shapeFields: undefined, classes: tableInput.classes.filter(c => keys.has(c.cls.defKey)),
      shapes: tableInput.shapes.filter(s => keys.has(s.key)), closures: [], classValueClosures: [] };
  };
  const tables = new Map<string, { selector: string; argc: number; spread: boolean }>();
  for (const u of input.units) for (const d of u.dispatchTables) tables.set(d.symbol, d);
  for (const [symbol, d] of [...tables].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    dispatchFn(dispatchUnit, selectorRows(d.selector, "Call"), symbol, d.selector, d.argc, d.spread);
  }
  const props = new Map<string, { kind: "get" | "set" | "has"; name: string }>();
  for (const u of input.units) for (const d of u.propTables) props.set(d.symbol, d);
  for (const [symbol, d] of reflectProps) props.set(symbol, d);
  for (const [symbol, d] of [...props].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const into = d.kind === "set" ? writeUnit : readUnit;
    propFn(into, selectorRows(d.name, access(d.kind)), symbol, d.kind, d.name);
  }

  closureCallFn(dispatchUnit, tableInput);
  instanceofValueFn(unit, tableInput);

  // ---- Program-side symbols ----
  const init: string[] = ["start:"];
  init.push(`  switch i32 %entry_index, label %fail [ ${entryOrders.map((_, i) => `i32 ${i}, label %entry${i}`).join(" ")} ]`);
  entryOrders.forEach((order, i) => {
    init.push(`entry${i}:`);
    order.forEach((m, k) => {
      const ref = unit.useExternFn(sym.fn(initDefKey(m)), "i1", ["ptr"]);
      emitInitCall(init, ref, `f${i}_${k}`, "fail", `entry${i}m${k}`);
    });
    init.push("  ret i32 0");
  });
  init.push("fail:", "  ret i32 1", "}");
  unit.define("lithprog_init", { ret: "i32", params: ["ptr %iso", "i32 %entry_index"], bare: true }, init.join("\n"));
  // Checkpoint: calls std @lang rustCheckpoint (drains the microtask queue)
  const cp = view.langItem("rustCheckpoint");
  const checkpoint = cp !== undefined && (view.reachableDefs === undefined || view.reachableDefs.has(cp)) ? cp : undefined;
  const step = checkpoint === undefined ? "  ret i32 0"
    : `${failedCall(unit, view, checkpoint)}\n  %s = zext i1 %failed to i32\n  ret i32 %s`;
  unit.define("lithprog_checkpoint", { ret: "i32", params: ["ptr %iso"], bare: true }, `entry:\n${step}\n}`);
  unit.define(CG_RAISE, { ret: "void", linkage: "hidden", params: ["ptr %iso", "i32 %kind", "ptr %msg"], attrs: " cold noinline" }, raiseFn(unit, view));
  unit.define("lithprog_report", { ret: "void", params: ["ptr %iso", `${unit.codec.word} %exception`], bare: true }, reportFn(unit, view));
  const patchable = unit.hot && input.patchable !== false;
  emitProgramEntry(unit, input.entryForm, patchable, input.debuggers);

  // Publish the complete hot class numbering, including rows with no epoch-0 references.
  if (unit.hot) {
    unit.defineGlobal(HOT_PATCHED, `${llGlobal(HOT_PATCHED)} = hidden global i32 0, align 4`);
    unit.defineGlobal(HOT_CONSTRUCTORS, `${llGlobal(HOT_CONSTRUCTORS)} = hidden global ptr null`);
    hotMembers.push(HOT_PATCHED, HOT_CONSTRUCTORS);
  }
  if (unit.hot) for (const cls of classes) {
    if (!cls.literalKeys) {
      const cell = sym.allocation(cls.defKey);
      unit.defineGlobal(cell, `${llGlobal(cell)} = hidden global ptr ${llGlobal(sym.tyid(cls.defKey))}, align ${unit.codec.align}`);
      hotMembers.push(cell);
    }
    unit.useNumber(NUM_TYID, cls.defKey, "", sym.tyid(cls.defKey));
    unit.useNumber(NUM_PRE, cls.defKey, "", sym.pre(cls.defKey));
    unit.useNumber(NUM_PRE_END, cls.defKey, "", sym.preEnd(cls.defKey));
  }
  for (const refs of [...input.units.map(u => u.referencedNumberSymbols), input.builtinThunks?.numberReferences() ?? [], dispatchUnit.numberReferences(), readUnit.numberReferences(), writeUnit.numberReferences(), unit.numberReferences()]) {
    for (const ref of refs) {
      if (numberDefs.has(ref.symbol)) continue;
      let value: number;
      if (ref.kind === NUM_GOFF || ref.kind === NUM_GOFF_TDZ) {
        const s = (ref.kind === NUM_GOFF ? globalSlot : tdzSlot).get(view.canonical(ref.defKey));
        if (s === undefined) throw ice(`global ${ref.defKey} has no ${ref.kind} slot`);
        value = s;
      } else if (ref.kind === NUM_TYID && otherType.has(ref.defKey)) {
        value = otherType.get(ref.defKey)!;
      } else {
        const row = rows.get(view.canonical(ref.defKey));
        if (row === undefined) throw ice(`class ${ref.defKey} has no type row`);
        if (ref.kind === NUM_TYID) value = row.typeId;
        else if (ref.kind === NUM_PRE) value = row.pre;
        else if (ref.kind === NUM_PRE_END) value = row.preEnd;
        else if (ref.kind === NUM_SLOT) {
          const f = fieldNamed(row.cls, ref.field);
          if (f === undefined) throw ice(`no field ${ref.defKey}.${ref.field}`);
          value = f.slot;
        } else throw ice(`unknown number symbol kind ${ref.kind}`);
      }
      numberDefs.set(
        ref.symbol,
        unit.dev && (ref.kind === NUM_GOFF || ref.kind === NUM_GOFF_TDZ)
          ? `${llGlobal(ref.symbol)} = hidden constant { i32, i32 } { i32 0, i32 ${value} }`
          : `${llGlobal(ref.symbol)} = hidden ${unit.dev && (ref.kind === NUM_TYID || ref.kind === NUM_PRE || ref.kind === NUM_PRE_END) ? "global" : "constant"} i32 ${value}`,
      );
    }
  }
  for (const s of [...numberDefs.keys()].sort()) unit.defineGlobal(s, numberDefs.get(s)!);

  // The modules of a development program call these, patched or not
  const adapters = unit.hot ? [...emitHotAdapters(unit), emitLayoutError(unit)] : [];
  if (patchable) {
    if (input.rt === undefined) throw ice("a development program requires runtime entry signatures");
    const addresses = new Map<string, string>();
    if (input.view.inspect) {
      for (const name of Object.keys(inspectEntries) as (keyof typeof inspectEntries)[]) addresses.set(name, inspectEntry(unit, name));
    }
    for (const name of Object.keys(layoutEntries) as (keyof typeof layoutEntries)[]) addresses.set(name, layoutEntry(unit, name));
    // LLVM lowers floating remainder to libm after external references
    // have been collected. JITLink resolves against the remote process.
    addresses.set("fmod", unit.useExternFn("fmod", "double", ["double", "double"]));
    for (const name of hotMembers) addresses.set(name, llGlobal(name));
    for (const name of adapters) addresses.set(name, llGlobal(name));
    for (const name of input.rt.bySymbol.keys()) {
      if (!unit.isDefined(name)) addresses.set(name, unit.useRtAddress(name));
    }
    for (const u of input.units) for (const slot of u.hotSlots ?? []) addresses.set(slot, unit.useExternData(slot, "ptr", true));
    for (const u of input.units) for (const fn of u.definedFunctions) addresses.set(fn, unit.useExternAddress(fn));
    // Every root-side unit publishes its functions too (built-in adapters are emitted beside prog_root).
    for (const fn of input.builtinThunks?.definedFunctions() ?? []) addresses.set(fn, unit.useExternAddress(fn));
    for (const name of [CG_RAISE, INSTANCEOF_VALUE_FN, TYPE_INFOS, TYPE_COUNT, "lithprog_report"]) addresses.set(name, llGlobal(name));
    for (const s of numberDefs.keys()) addresses.set(s, llGlobal(s));
    for (const d of staticClosures) addresses.set(sym.sclo(d), llGlobal(sym.sclo(d)));
    for (const { key, factory } of classValues.values()) if (!factory) addresses.set(sym.noCtorThunk(key), llGlobal(NO_CTOR_THUNK));
    addresses.set(CG_CALL, unit.useExternFn(CG_CALL, unit.codec.word, ["ptr", "ptr", unit.codec.word, "ptr", "i32"]));
    for (const s of tables.keys()) addresses.set(s, unit.useExternAddress(s));
    for (const s of props.keys()) addresses.set(s, unit.useExternAddress(s));
    // lith-abi::HotTable / HotSymbol (AbiSpec.lean): sorted UTF-8 names with explicit byte lengths.
    const entries: string[] = [];
    for (const [name, address] of [...addresses].sort(([a], [b]) => compareLex(a, b))) {
      const bytes = UTF8_ENCODER.encode(name);
      const symbol = `lith_hot_name.${entries.length}`;
      unit.defineGlobal(symbol, `${llGlobal(symbol)} = private constant [${bytes.length} x i8] ${llBytes(bytes)}`);
      entries.push(`${LL_HOT_SYMBOL} { ptr ${llGlobal(symbol)}, i64 ${bytes.length}, ptr ${address} }`);
    }
    unit.defineGlobal("lith_hot_symbols", `@lith_hot_symbols = private constant [${entries.length} x ${LL_HOT_SYMBOL}] [${entries.join(", ")}]`);
    unit.defineGlobal("lith_hot_table", `@lith_hot_table = constant ${LL_HOT_TABLE} { i64 ${entries.length}, ptr @lith_hot_symbols }`);
  }
  for (const d of defs) unit.defineGlobal("", d); // private to this part of the root: nothing looks their names up
  return [
    ...[dispatchUnit, readUnit, writeUnit].map((u) => u.finish(`; ${u.name}.ll: part of the program root (regenerated on every link)\nsource_filename = ${llStr(u.name)}\n`, true)),
    unit.finish(`; prog_root.ll: program root (regenerated on every link)\nsource_filename = "prog_root"\n`, true),
  ];
}


const RAISE_LANG: readonly string[] = ["throwTypeError", "throwReferenceError", "throwRangeError"];

/** std language items the back end calls directly: an ICE if absent from the whole program (the front-end session must include the minimal runtime roots). */
function langItemOf(view: ProgramView, name: string): string {
  const def = view.langItem(name);
  if (def === undefined) throw new MirIce("prog_root", -1, `the dev chain needs std's @lang ${name}, which is not in the program`);
  return def;
}

/**
 * `lith_cg_raise(iso, kind, msg)`: the TypeError / ReferenceError / RangeError thrown by the emitter is **constructed only here**:
 * calls std `@lang throwTypeError / throwReferenceError / throwRangeError` (passing the bare message; std's Error constructor adds the name),
 * and the exception is a std Error object.
 */
function raiseFn(unit: UnitBuilder, view: ProgramView): string {
  const lines = ["entry:"];
  lines.push(`  switch i32 %kind, label %k0 [ ${RAISE_LANG.slice(1).map((_, k) => `i32 ${k + 1}, label %k${k + 1}`).join(" ")} ]`);
  RAISE_LANG.forEach((name, k) => {
    const fn = unit.useExternFn(sym.fn(langItemOf(view, name)), unit.codec.word, ["ptr", "ptr"]);
    lines.push(
      `k${k}:`,
      `  %r${k} = call ${unit.codec.word} ${fn}(ptr %iso, ptr %msg)`,
      "  ret void",
    );
  });
  lines.push("}");
  return lines.join("\n");
}

/** Format the exception once and write the complete line to stderr. */
function reportFn(unit: UnitBuilder, view: ProgramView): string {
  const toStr = view.langItem("uncaughtText");
  const fallback = unit.strConst("undefined");
  const lines = ["entry:",
    `  %heap = ${unit.codec.heapAddress}`];
  const toParent = view.langItem("workerUncaught");
  if (toParent !== undefined && (view.reachableDefs === undefined || view.reachableDefs.has(view.canonical(toParent)))) { // WORKER_LANG
    lines.push(`  %sent = call i1 ${unit.useExternFn(sym.fn(toParent), "i1", ["ptr", unit.codec.word])}(ptr %iso, ${unit.codec.word} %exception)`,
      "  br i1 %sent, label %done, label %print", "done:", "  ret void", "print:");
  }
  if (toStr !== undefined) {
    lines.push(`  %s = call ptr ${unit.useExternFn(sym.fn(toStr), "ptr", ["ptr", unit.codec.word])}(ptr %iso, ${unit.codec.word} %exception)`,
      "  %bad = icmp eq ptr %s, null", `  %text = select i1 %bad, ptr ${fallback}, ptr %s`);
  }
  const text = toStr === undefined ? fallback : "%text";
  lines.push(`  %line = call ptr ${unit.useRt("lithrt_string_concat")}(ptr %heap, ptr ${unit.strConst("Uncaught ")}, ptr ${text}, i32 ${BIRTH_REGISTER_ZCT})`,
    "  %complete = icmp ne ptr %line, null", `  %message = select i1 %complete, ptr %line, ptr ${text}`,
    `  %status = call i32 ${unit.useRt("lithrt_console_log")}(ptr %iso, i32 1, ptr %message)`, "  ret void", "}");
  return lines.join("\n");
}
