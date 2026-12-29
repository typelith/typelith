import { compareLex } from "../../hir/ids.ts";
import { typeEntryChildren } from "../../hir/types/type-walk.gen.ts";
// @typelith/compiler/fe assemble step 2: build FrozenClassHierarchy, the frozen whole-program class tree.
// Resolves base chains across modules (rejects inheritance cycles), records type parameter count and variance,
// computes instance field slots from the root base down (public, protected, private, #private) and vtableSlots,
// and restores a zero-copy view over SharedArrayBuffer.
// No host built-in modules, no enum syntax, no constructor parameter properties, no mutable module state.

import { NO_TYPE, asGlobalDeclId, asNodeId, asLocalTypeId, asProgramTypeId, asStrId, type DefKey, type GlobalDeclId, type LocalTypeId, type ModuleKey, type ProgramTypeId } from "../../hir/ids.ts";
import {
  DECL_CLASS,
  DECL_CTOR,
  DECL_GETTER,
  DECL_GLOBAL,
  DECL_METHOD,
  DECL_SETTER,
  type ReadableSeg,
  type ReadonlyStringTable,
  DECL_FLAG_LITERAL,
  DECL_FLAG_ENUMERABLE,
  makeLocalDefRef,
  declVarianceCodes,
  DECL_FIELD,
  DECL_FLAG_AMBIENT,
  DECL_FLAG_HASH_PRIVATE,
  DECL_FLAG_HIDDEN,
  DECL_FLAG_PRIVATE,
  DECL_FLAG_PROTECTED,
  DECL_FLAG_READONLY,
  DECL_FLAG_STATIC,
  DECL_IFACE,
} from "../../hir/tree/segment.ts";
import { readHeadSliceAt, readHeadSliceLen } from "../../hir/tree/ops.ts";
import { TK_CLASS_DECL, TK_CLASS_EXPR } from "../../hir/schema.ts";
import { TY_CLASS, TY_TPARAM, TypeTable, type StringInternerPort, type TypeEntry } from "../../hir/types/types.ts";
import type { VarianceKind } from "../../hir/types/template-match.ts";
import { DECL_SUPER, NO_GLOBAL_DECL, normalizeSegmentMap, type GlobalDeclTable } from "./decls.ts";
import { pushAll } from "../../hir/tree/arrays.ts";

export const NO_PROGRAM_TYPE = asProgramTypeId(0);


// ---- 1. Public types and error types ----

export type FieldVisibility = "public" | "protected" | "private" | "hash-private";
export type MethodMemberKind = "method" | "getter" | "setter";

export class ClassHierarchyCycleError extends Error {
  readonly cycle: readonly DefKey[];

  constructor(cycle: readonly DefKey[]) {
    super(`Illegal cyclic class inheritance detected: ${cycle.join(" -> ")}`);
    this.name = "ClassHierarchyCycleError";
    this.cycle = cycle;
  }
}

export interface SuperArgProjection {
  /** "param": pass through subclass type argument paramIndex; "const": closed type without subclass type parameters; "template": compound type that contains them */
  readonly kind: "param" | "const" | "template";
  readonly paramIndex: number;
  readonly moduleKey: ModuleKey;
  readonly localTypeId: LocalTypeId;
}

/** Interprets the "const" and "template" forms of a base type argument (types are LocalTypeId of the declaring module). */
export interface SuperTypeArgProjector<Id extends number = ProgramTypeId> {
  resolveConstType(moduleKey: ModuleKey, localTypeId: LocalTypeId): Id | undefined;
  instantiateTemplateType?(
    moduleKey: ModuleKey,
    localTypeId: LocalTypeId,
    ownerClassDef: DefKey,
    classArgs: readonly Id[],
  ): Id | undefined;
}

export interface ClassFieldSlot {
  readonly fieldDefKey: DefKey;
  /** Declaration order including inherited fields. Physical slots are assigned after representation selection. */
  readonly ordinal: number;
  readonly ownerDef: DefKey;
  readonly ownerModule: ModuleKey;
  readonly name: string;
  readonly qualifiedName: string;
  readonly visibility: FieldVisibility;
  readonly readonly: boolean;
  /**
   * A `declare` field of a non-ambient class: a structural member only (it is part of the class's type, `expandNominalStructure`
   * sees it) with no own property of its own. Whether it also gets a physical slot is the object layout's call
   * (mir/ir/program-view.ts: a prototype-default field such as Error's `name` keeps one).
   */
  readonly typeOnly: boolean;
  readonly localTypeId: LocalTypeId;
}

export interface VtableSlotEntry {
  readonly slot: number;
  readonly name: string;
  readonly kind: MethodMemberKind;
  /** public / protected / private (hash-private members have no slot). */
  readonly visibility: FieldVisibility;
  readonly ownerDef: DefKey;
  readonly ownerModule: ModuleKey;
  readonly declId: GlobalDeclId;
  readonly defKey: DefKey;
  readonly localTypeId: LocalTypeId;
}

export interface ResolvedMethodInfo {
  readonly declId: GlobalDeclId;
  readonly defKey: DefKey;
  readonly ownerDef: DefKey;
  readonly ownerModule: ModuleKey;
  readonly name: string;
  readonly kind: MethodMemberKind;
  readonly vtableSlot: number;
  readonly isStatic: boolean;
  readonly isPrivate: boolean;
  readonly localTypeId: LocalTypeId;
}

export interface ClassLayoutInfo {
  readonly defKey: DefKey;
  readonly declId: GlobalDeclId;
  readonly moduleKey: ModuleKey;
  readonly name: string;
  readonly flags: number;
  readonly superDef: DefKey | undefined;
  readonly ancestorChain: readonly DefKey[];
  readonly typeParamCount: number;
  readonly typeParamVariances: readonly VarianceKind[];
  readonly superArgs: readonly SuperArgProjection[];
  readonly fields: readonly ClassFieldSlot[];
  readonly ownFieldCount: number;
  readonly vtableSlots: readonly VtableSlotEntry[];
  readonly ctorDeclId: GlobalDeclId | undefined;
  /**
   * Own enumerable keys of a literal class (flags contain DECL_FLAG_LITERAL). Array index keys come first, ascending.
   * The rest follow the source order of the object literal (a data property, closure field, method or accessor takes one
   * key; a get/set pair counts once). The runtime merges extension keys and then moves symbols to the end.
   * Empty for ordinary classes (the own keys of an instance are its fields).
   */
  readonly literalKeys: readonly string[];
}

export interface IfaceLayoutInfo {
  readonly defKey: DefKey;
  readonly moduleKey: ModuleKey;
  readonly typeParamCount: number;
  readonly typeParamVariances: readonly VarianceKind[];
  readonly bodyLocalTypeId: LocalTypeId;
}

// ---- 2. Integer codes for variance and visibility (for flat SharedArrayBuffer serialization) ----

// Variance codes: one per class / interface type parameter, the same four in SEC_DECLS (the side words of a DECL_CLASS /
// DECL_IFACE row, written by the checker: checker/tir/classes.ts) and in the flat class backing below.
// 0 invariant, 1 covariant (`out`), 2 contravariant (`in`), 3 bivariant. The wire producer is the only place that says
// which; an unknown code is a corrupt segment.
const VARIANCE_BY_CODE: readonly VarianceKind[] = ["invariant", "covariant", "contravariant", "bivariant"];

function encodeVariance(v: VarianceKind): number {
  const code = VARIANCE_BY_CODE.indexOf(v);
  if (code < 0) throw new Error(`PSEC_CLASSES: unknown variance ${String(v)}`);
  return code;
}

function decodeVariance(code: number): VarianceKind {
  const v = VARIANCE_BY_CODE[code];
  if (v === undefined) throw new Error(`PSEC_CLASSES: unknown variance code ${code}`);
  return v;
}

const VIS_PUBLIC = 0;
const VIS_PROTECTED = 1;
const VIS_PRIVATE = 2;
const VIS_HASH_PRIVATE = 3;

function encodeVisibility(v: FieldVisibility): number {
  if (v === "protected") return VIS_PROTECTED;
  if (v === "private") return VIS_PRIVATE;
  if (v === "hash-private") return VIS_HASH_PRIVATE;
  return VIS_PUBLIC;
}

function decodeVisibility(code: number): FieldVisibility {
  if (code === VIS_PROTECTED) return "protected";
  if (code === VIS_PRIVATE) return "private";
  if (code === VIS_HASH_PRIVATE) return "hash-private";
  return "public";
}

const MK_METHOD = 0;
const MK_GETTER = 1;
const MK_SETTER = 2;

function encodeMethodKind(k: MethodMemberKind): number {
  if (k === "getter") return MK_GETTER;
  if (k === "setter") return MK_SETTER;
  return MK_METHOD;
}

function decodeMethodKind(code: number): MethodMemberKind {
  if (code === MK_GETTER) return "getter";
  if (code === MK_SETTER) return "setter";
  return "method";
}

const SARG_PARAM = 0;
const SARG_CONST = 1;
const SARG_TEMPLATE = 2;

function encodeSuperArgKind(k: "param" | "const" | "template"): number {
  if (k === "const") return SARG_CONST;
  if (k === "template") return SARG_TEMPLATE;
  return SARG_PARAM;
}

function decodeSuperArgKind(code: number): "param" | "const" | "template" {
  if (code === SARG_CONST) return "const";
  if (code === SARG_TEMPLATE) return "template";
  if (code !== SARG_PARAM) throw new Error("PSEC_CLASSES: invalid projection kind");
  return "param";
}

// ---- 3. Raw class declarations from SEC_DECLS / SEC_TYPES (SEC_DECLS is the only source of the class hierarchy; TK_CLASS_* trees are not walked) ----

interface RawOwnField {
  readonly fieldDefKey: DefKey;
  readonly name: string;
  readonly visibility: FieldVisibility;
  readonly readonly: boolean;
  readonly typeOnly: boolean;
  readonly localTypeId: LocalTypeId;
}

interface RawOwnMethod {
  readonly name: string;
  readonly kind: MethodMemberKind;
  readonly visibility: FieldVisibility;
  readonly declIndex: number;
  readonly defKey: DefKey;
  readonly isStatic: boolean;
  readonly isPrivate: boolean;
  readonly isHashPrivate: boolean;
  readonly localTypeId: LocalTypeId;
}

interface RawClassRecord {
  readonly defKey: DefKey;
  readonly declIndex: number;
  readonly moduleKey: ModuleKey;
  readonly name: string;
  readonly flags: number;
  superDef: DefKey | undefined;
  superArgs: SuperArgProjection[];
  typeParamCount: number;
  typeParamVariances: VarianceKind[];
  readonly ownFields: RawOwnField[];
  readonly ownMethods: RawOwnMethod[];
  ctorDeclIndex: number;
  literalKeys: string[];
}

interface ModuleClassesCache {
  readonly seg: ReadableSeg;
  readonly baseId: number;
  readonly classes: readonly RawClassRecord[];
  readonly ifaces: readonly IfaceLayoutInfo[];
}

function visibilityFromFlags(flags: number): FieldVisibility {
  // DECL_FLAG_HIDDEN (auto-accessor / decorated getter backing slot `m$storage`) shares the non-JS-visible,
  // per-declaring-class storage visibility of `#private` so own-key enumeration, reflection, structural expansion, and
  // subclass slot reuse all skip it automatically.
  if ((flags & (DECL_FLAG_HASH_PRIVATE | DECL_FLAG_HIDDEN)) !== 0) {
    return "hash-private";
  }
  if ((flags & DECL_FLAG_PRIVATE) !== 0) {
    return "private";
  }
  if ((flags & DECL_FLAG_PROTECTED) !== 0) {
    return "protected";
  }
  return "public";
}

function makeQualifiedFieldName(ownerDef: DefKey, name: string, vis: FieldVisibility): string {
  return vis === "private" || vis === "hash-private" ? `${ownerDef}.${name}` : name;
}

function typeTouchesOwnerTParam(
  table: TypeTable,
  rootId: LocalTypeId,
  classDef: DefKey,
  decls: GlobalDeclTable,
): boolean {
  const seen = new Set<LocalTypeId>();
  const stack: LocalTypeId[] = [rootId];

  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === NO_TYPE || seen.has(cur)) continue;
    seen.add(cur);
    const e: TypeEntry<LocalTypeId> | undefined = table.getType(cur);
    if (e === undefined) continue;

    if (e.tag === TY_TPARAM && decls.canonicalDefKey(e.owner) === classDef) return true;
    pushAll(stack, typeEntryChildren(e));
  }
  return false;
}

function classifySuperTypeArgs(
  table: TypeTable,
  moduleKey: ModuleKey,
  classDef: DefKey,
  rawArgs: readonly LocalTypeId[],
  decls: GlobalDeclTable,
): SuperArgProjection[] {
  const out: SuperArgProjection[] = new Array<SuperArgProjection>(rawArgs.length);
  for (let i = 0; i < rawArgs.length; i++) {
    const argId = rawArgs[i]!;
    const entry = table.getType(argId);
    if (entry !== undefined && entry.tag === TY_TPARAM && decls.canonicalDefKey(entry.owner) === classDef) {
      out[i] = {
        kind: "param",
        paramIndex: entry.index,
        moduleKey,
        localTypeId: argId,
      };
    } else if (typeTouchesOwnerTParam(table, argId, classDef, decls)) {
      out[i] = {
        kind: "template",
        paramIndex: -1,
        moduleKey,
        localTypeId: argId,
      };
    } else {
      out[i] = {
        kind: "const",
        paramIndex: -1,
        moduleKey,
        localTypeId: argId,
      };
    }
  }
  return out;
}

function computeModuleTParamCounts(
  table: TypeTable,
  decls: GlobalDeclTable,
): Map<DefKey, number> {
  const counts = new Map<DefKey, number>(); // detour-ok: single-pass per-module tparam count index in assembleClassHierarchy
  const tSize = table.size;
  for (let id = 1; id <= tSize; id++) {
    const e = table.getType(asLocalTypeId(id));
    if (e !== undefined && e.tag === TY_TPARAM) {
      const owner = decls.canonicalDefKey(e.owner);
      const prev = counts.get(owner) ?? 0;
      if (e.index + 1 > prev) counts.set(owner, e.index + 1);
    }
  }
  return counts;
}

// ---- 4. Flat SharedArrayBuffer section layout and the FrozenClassHierarchy implementation ----

// classHeader stride = 20:
// [defKeyStr, declId, modStr, nameStr, flags, superClassIdx, tparamCount, varianceOff,
//  superArgsOff, superArgsLen, fieldsOff, fieldsLen, ownFieldCount, vtableOff, vtableLen, methodsOff, methodsLen, ctorDeclId,
//  literalKeysOff, literalKeysLen] -> 20 ints (literalKeys are string ids in the pool)
const CLS_HDR_STRIDE = 20;
// Member types are LocalTypeId of the declaring module (ProgramTypePool.toGlobalType gives the program type id).
// superArg stride = 4: [kindCode, paramIndex, modStr, localTypeId]
const SARG_STRIDE = 4;
// field stride = 8: [ordinal, ownerDefStr, ownerModStr, nameStr, qualNameStr, visPack, localTypeId, fieldDefKeyStr]
const FIELD_STRIDE = 8;
// vtable stride = 8: [slot, nameStr, kindCode, ownerDefStr, ownerModStr, declId, defKeyStr, localTypeId]
const VTABLE_STRIDE = 8;
// resolvedMethod stride = 9: [nameStr, kindCode, vtableSlot, packedFlags(static|priv), ownerDefStr, ownerModStr, declId, defKeyStr, localTypeId]
const METHOD_STRIDE = 9;
// iface stride = 5: [defKeyStr, modStr, tparamCount, varianceOff, bodyLocalTypeId]
const IFACE_STRIDE = 5;

interface ResolvedClassMemoryEntry {
  readonly layout: ClassLayoutInfo;
  readonly methodTable: readonly ResolvedMethodInfo[];
  methodsByName?: Map<string, ResolvedMethodInfo[]> | undefined;
}

interface ClassesBackingView {
  readonly strings: ReadonlyStringTable;
  readonly words: Int32Array;
  readonly classCount: number;
  readonly ifaceCount: number;
  readonly classDirOff: number;      // sorted [defKeyStrId, classIdx] pairs
  readonly classHdrOff: number;
  readonly ifaceDirOff: number;      // sorted [defKeyStrId, ifaceIdx] pairs
  readonly ifaceHdrOff: number;
  readonly poolOff: number;
}

export class FrozenClassHierarchy {
  readonly size: number;
  private readonly decls: GlobalDeclTable | undefined;
  private readonly memByDef: ReadonlyMap<DefKey, ResolvedClassMemoryEntry> | undefined;
  private readonly memList: readonly ResolvedClassMemoryEntry[] | undefined;
  private readonly memIfaces: ReadonlyMap<DefKey, IfaceLayoutInfo> | undefined;
  private readonly modCache: ReadonlyMap<ModuleKey, ModuleClassesCache> | undefined;
  private readonly view: ClassesBackingView | undefined;
  private readonly viewClassCache: (ResolvedClassMemoryEntry | undefined)[] | undefined;
  private viewClassIndexCache: Map<DefKey, number> | undefined;

  private constructor(
    decls: GlobalDeclTable | undefined,
    memByDef: ReadonlyMap<DefKey, ResolvedClassMemoryEntry> | undefined,
    memList: readonly ResolvedClassMemoryEntry[] | undefined,
    memIfaces: ReadonlyMap<DefKey, IfaceLayoutInfo> | undefined,
    modCache: ReadonlyMap<ModuleKey, ModuleClassesCache> | undefined,
    view: ClassesBackingView | undefined,
  ) {
    this.decls = decls;
    this.memByDef = memByDef;
    this.memList = memList;
    this.memIfaces = memIfaces;
    this.modCache = modCache;
    this.view = view;
    this.viewClassIndexCache = undefined;
    if (memList !== undefined) {
      this.size = memList.length;
      this.viewClassCache = undefined;
    } else if (view !== undefined) {
      this.size = view.classCount;
      this.viewClassCache = new Array<ResolvedClassMemoryEntry | undefined>(view.classCount);
    } else {
      this.size = 0;
      this.viewClassCache = undefined;
    }
  }

  static createFromMemory(
    decls: GlobalDeclTable,
    memByDef: ReadonlyMap<DefKey, ResolvedClassMemoryEntry>,
    memList: readonly ResolvedClassMemoryEntry[],
    memIfaces: ReadonlyMap<DefKey, IfaceLayoutInfo>,
    modCache?: ReadonlyMap<ModuleKey, ModuleClassesCache>,
  ): FrozenClassHierarchy {
    return new FrozenClassHierarchy(decls, memByDef, memList, memIfaces, modCache, undefined);
  }

  /** @internal Per-module extracted raw classes cache for incremental watch re-assembly. */
  getModuleCache(mod: ModuleKey): ModuleClassesCache | undefined {
    return this.modCache?.get(mod);
  }

  /** @internal Previous frozen memory entry for zero-copy reuse on unchanged classes. */
  getMemoryEntry(defKey: DefKey): ResolvedClassMemoryEntry | undefined {
    return this.memByDef?.get(defKey);
  }

  /** Restores a FrozenClassHierarchy from SharedArrayBuffer / AlignedBuffer8 section views, zero-copy in O(1). */
  static fromViews(
    strings: ReadonlyStringTable,
    words: Int32Array,
    decls?: GlobalDeclTable,
  ): FrozenClassHierarchy {
    if (words.length < 3) {
      throw new Error("LPRG decode: corrupt PSEC_CLASSES header");
    }
    const classCount = words[0]!;
    const ifaceCount = words[1]!;
    const poolLen = words[2]!;

    const classDirOff = 3;
    const classHdrOff = classDirOff + classCount * 2;
    const ifaceDirOff = classHdrOff + classCount * CLS_HDR_STRIDE;
    const ifaceHdrOff = ifaceDirOff + ifaceCount * 2;
    const poolOff = ifaceHdrOff + ifaceCount * IFACE_STRIDE;

    if (poolOff + poolLen > words.length) {
      throw new Error(`LPRG decode: PSEC_CLASSES truncated (${words.length} < ${poolOff + poolLen})`);
    }

    return new FrozenClassHierarchy(
      decls,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        strings,
        words,
        classCount,
        ifaceCount,
        classDirOff,
        classHdrOff,
        ifaceDirOff,
        ifaceHdrOff,
        poolOff,
      },
    );
  }

  private canon(def: DefKey): DefKey {
    return this.decls !== undefined ? this.decls.canonicalDefKey(def) : def;
  }

  private findViewClassIndex(canonDef: DefKey): number {
    let cache = this.viewClassIndexCache;
    if (cache !== undefined) {
      const hit = cache.get(canonDef);
      if (hit !== undefined) return hit;
    } else {
      cache = new Map<DefKey, number>(); // detour-ok: lazy O(1) class directory index cache on immutable PSEC_CLASSES view
      this.viewClassIndexCache = cache;
    }
    const v = this.view!;
    let lo = 0;
    let hi = v.classCount - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const off = v.classDirOff + mid * 2;
      const key = v.strings.get(asStrId(v.words[off]!));
      if (key === canonDef) {
        found = v.words[off + 1]!;
        break;
      }
      if (key < canonDef) lo = mid + 1;
      else hi = mid - 1;
    }
    cache.set(canonDef, found);
    return found;
  }

  private decodeViewClassAt(classIdx: number): ResolvedClassMemoryEntry {
    const cache = this.viewClassCache!;
    const hit = cache[classIdx];
    if (hit !== undefined) return hit;

    const v = this.view!;
    const w = v.words;
    const s = v.strings;
    const hBase = v.classHdrOff + classIdx * CLS_HDR_STRIDE;

    const defKey = s.get(asStrId(w[hBase]!)) as DefKey;
    const declId = asGlobalDeclId(w[hBase + 1]!);
    const moduleKey = s.get(asStrId(w[hBase + 2]!)) as ModuleKey;
    const name = s.get(asStrId(w[hBase + 3]!));
    const flags = w[hBase + 4]!;
    const superClassIdx = w[hBase + 5]!;
    const typeParamCount = w[hBase + 6]!;
    const varianceOff = v.poolOff + w[hBase + 7]!;
    const superArgsOff = v.poolOff + w[hBase + 8]!;
    const superArgsLen = w[hBase + 9]!;
    const fieldsOff = v.poolOff + w[hBase + 10]!;
    const fieldsLen = w[hBase + 11]!;
    const ownFieldCount = w[hBase + 12]!;
    const vtableOff = v.poolOff + w[hBase + 13]!;
    const vtableLen = w[hBase + 14]!;
    const methodsOff = v.poolOff + w[hBase + 15]!;
    const methodsLen = w[hBase + 16]!;
    const rawCtor = w[hBase + 17]!;
    const literalKeysOff = v.poolOff + w[hBase + 18]!;
    const literalKeys: string[] = new Array<string>(w[hBase + 19]!);
    for (let i = 0; i < literalKeys.length; i++) literalKeys[i] = s.get(asStrId(w[literalKeysOff + i]!));

    // Index of the base class when it is in the table; -2 - (string id of its key) when it is not (lib / ambient class). The chain ends there, as in the in-memory ancestor chain.
    const ancestorChain: DefKey[] = [];
    let curSup = superClassIdx;
    while (curSup >= 0) {
      if (curSup >= v.classCount || ancestorChain.length >= v.classCount) {
        throw new Error("PSEC_CLASSES: invalid superclass chain");
      }
      const supHdr = v.classHdrOff + curSup * CLS_HDR_STRIDE;
      ancestorChain.push(s.get(asStrId(w[supHdr]!)) as DefKey);
      curSup = w[supHdr + 5]!;
    }
    if (curSup <= -2) ancestorChain.push(s.get(asStrId(-2 - curSup)) as DefKey);
    const superDef = ancestorChain[0];

    if (typeParamCount < 0 || varianceOff < v.poolOff || varianceOff + typeParamCount > w.length ||
        superArgsLen < 0 || superArgsOff < v.poolOff || superArgsOff + superArgsLen * SARG_STRIDE > w.length) {
      throw new Error("PSEC_CLASSES: invalid class parameter range");
    }
    const typeParamVariances: VarianceKind[] = new Array<VarianceKind>(typeParamCount);
    for (let i = 0; i < typeParamCount; i++) {
      typeParamVariances[i] = decodeVariance(w[varianceOff + i]!);
    }

    const superArgs: SuperArgProjection[] = new Array<SuperArgProjection>(superArgsLen);
    for (let i = 0; i < superArgsLen; i++) {
      const off = superArgsOff + i * SARG_STRIDE;
      superArgs[i] = {
        kind: decodeSuperArgKind(w[off]!),
        paramIndex: w[off + 1]!,
        moduleKey: s.get(asStrId(w[off + 2]!)) as ModuleKey,
        localTypeId: asLocalTypeId(w[off + 3]!),
      };
    }

    const fields: ClassFieldSlot[] = new Array<ClassFieldSlot>(fieldsLen);
    for (let i = 0; i < fieldsLen; i++) {
      const off = fieldsOff + i * FIELD_STRIDE;
      const visPack = w[off + 5]!;
      fields[i] = {
        fieldDefKey: s.get(asStrId(w[off + 7]!)) as DefKey,
        ordinal: w[off]!,
        ownerDef: s.get(asStrId(w[off + 1]!)) as DefKey,
        ownerModule: s.get(asStrId(w[off + 2]!)) as ModuleKey,
        name: s.get(asStrId(w[off + 3]!)),
        qualifiedName: s.get(asStrId(w[off + 4]!)),
        visibility: decodeVisibility(visPack & 0xf),
        readonly: (visPack & 16) !== 0,
        typeOnly: (visPack & 32) !== 0,
        localTypeId: asLocalTypeId(w[off + 6]!),
      };
    }

    const vtableSlots: VtableSlotEntry[] = new Array<VtableSlotEntry>(vtableLen);
    for (let i = 0; i < vtableLen; i++) {
      const off = vtableOff + i * VTABLE_STRIDE;
      vtableSlots[i] = {
        slot: w[off]!,
        name: s.get(asStrId(w[off + 1]!)),
        kind: decodeMethodKind(w[off + 2]! & 0xf),
        visibility: decodeVisibility(w[off + 2]! >> 4),
        ownerDef: s.get(asStrId(w[off + 3]!)) as DefKey,
        ownerModule: s.get(asStrId(w[off + 4]!)) as ModuleKey,
        declId: asGlobalDeclId(w[off + 5]!),
        defKey: s.get(asStrId(w[off + 6]!)) as DefKey,
        localTypeId: asLocalTypeId(w[off + 7]!),
      };
    }

    const methodTable: ResolvedMethodInfo[] = new Array<ResolvedMethodInfo>(methodsLen);
    for (let i = 0; i < methodsLen; i++) {
      const off = methodsOff + i * METHOD_STRIDE;
      const mFlags = w[off + 3]!;
      methodTable[i] = {
        name: s.get(asStrId(w[off]!)),
        kind: decodeMethodKind(w[off + 1]!),
        vtableSlot: w[off + 2]!,
        isStatic: (mFlags & 1) !== 0,
        isPrivate: (mFlags & 2) !== 0,
        ownerDef: s.get(asStrId(w[off + 4]!)) as DefKey,
        ownerModule: s.get(asStrId(w[off + 5]!)) as ModuleKey,
        declId: asGlobalDeclId(w[off + 6]!),
        defKey: s.get(asStrId(w[off + 7]!)) as DefKey,
        localTypeId: asLocalTypeId(w[off + 8]!),
      };
    }

    const entry: ResolvedClassMemoryEntry = {
      layout: {
        defKey,
        declId,
        moduleKey,
        name,
        flags,
        superDef,
        ancestorChain,
        typeParamCount,
        typeParamVariances,
        superArgs,
        fields,
        ownFieldCount,
        vtableSlots,
        ctorDeclId: rawCtor > 0 ? asGlobalDeclId(rawCtor) : undefined,
        literalKeys,
      },
      methodTable,
    };
    cache[classIdx] = entry;
    return entry;
  }

  private lookupCanonicalEntry(cDef: DefKey): ResolvedClassMemoryEntry | undefined {
    if (this.memByDef !== undefined) {
      return this.memByDef.get(cDef);
    }
    const idx = this.findViewClassIndex(cDef);
    return idx >= 0 ? this.decodeViewClassAt(idx) : undefined;
  }

  private lookupEntry(classDef: DefKey): ResolvedClassMemoryEntry | undefined {
    return this.lookupCanonicalEntry(this.canon(classDef));
  }

  hasClass(classDef: DefKey): boolean {
    return this.lookupEntry(classDef) !== undefined;
  }

  getClass(classDef: DefKey): ClassLayoutInfo | undefined {
    return this.lookupEntry(classDef)?.layout;
  }

  allClasses(): readonly ClassLayoutInfo[] {
    if (this.memList !== undefined) {
      return this.memList.map((e) => e.layout);
    }
    const v = this.view!;
    const out: ClassLayoutInfo[] = new Array<ClassLayoutInfo>(v.classCount);
    for (let i = 0; i < v.classCount; i++) {
      out[i] = this.decodeViewClassAt(i).layout;
    }
    return out;
  }

  private lookupCanonicalIface(cDef: DefKey): IfaceLayoutInfo | undefined {
    if (this.memIfaces !== undefined) {
      return this.memIfaces.get(cDef);
    }
    const v = this.view!;
    let lo = 0;
    let hi = v.ifaceCount - 1;
    let ifaceIdx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const off = v.ifaceDirOff + mid * 2;
      const key = v.strings.get(asStrId(v.words[off]!));
      if (key === cDef) {
        ifaceIdx = v.words[off + 1]!;
        break;
      }
      if (key < cDef) lo = mid + 1;
      else hi = mid - 1;
    }
    if (ifaceIdx < 0) return undefined;

    const base = v.ifaceHdrOff + ifaceIdx * IFACE_STRIDE;
    const tpCount = v.words[base + 2]!;
    const varOff = v.poolOff + v.words[base + 3]!;
    if (tpCount < 0 || varOff < v.poolOff || varOff + tpCount > v.words.length) {
      throw new Error("PSEC_CLASSES: invalid interface parameter range");
    }
    const variances: VarianceKind[] = new Array<VarianceKind>(tpCount);
    for (let i = 0; i < tpCount; i++) {
      variances[i] = decodeVariance(v.words[varOff + i]!);
    }
    return {
      defKey: v.strings.get(asStrId(v.words[base]!)) as DefKey,
      moduleKey: v.strings.get(asStrId(v.words[base + 1]!)) as ModuleKey,
      typeParamCount: tpCount,
      typeParamVariances: variances,
      bodyLocalTypeId: asLocalTypeId(v.words[base + 4]!),
    };
  }

  getIface(ifaceDef: DefKey): IfaceLayoutInfo | undefined {
    return this.lookupCanonicalIface(this.canon(ifaceDef));
  }

  /** Whether subDef is supDef or inherits from it (follows re-export aliases). */
  isSubclassOf(subDef: DefKey, supDef: DefKey): boolean {
    const cSub = this.canon(subDef);
    const cSup = this.canon(supDef);
    const subEntry = this.lookupCanonicalEntry(cSub);
    if (subEntry === undefined) return false;
    if (cSub === cSup) return true;
    return subEntry.layout.ancestorChain.includes(cSup);
  }

  /** Strict subclass test (excludes the class itself). */
  isStrictSubclassOf(subDef: DefKey, supDef: DefKey): boolean {
    const cSub = this.canon(subDef);
    const cSup = this.canon(supDef);
    if (cSub === cSup) return false;
    const subEntry = this.lookupCanonicalEntry(cSub);
    return subEntry !== undefined && subEntry.layout.ancestorChain.includes(cSup);
  }

  getTypeParamCount(def: DefKey): number {
    const cDef = this.canon(def);
    const cls = this.lookupCanonicalEntry(cDef)?.layout;
    if (cls !== undefined) return cls.typeParamCount;
    const iface = this.lookupCanonicalIface(cDef);
    return iface !== undefined ? iface.typeParamCount : 0;
  }

  getTypeParamVariance(def: DefKey, paramIndex: number): VarianceKind {
    const cDef = this.canon(def);
    const cls = this.lookupCanonicalEntry(cDef)?.layout;
    if (cls !== undefined) {
      return cls.typeParamVariances[paramIndex] ?? "invariant";
    }
    const iface = this.lookupCanonicalIface(cDef);
    if (iface !== undefined) {
      return iface.typeParamVariances[paramIndex] ?? "invariant";
    }
    return "invariant";
  }

  /**
   * Projects subDef(subArgs) up the base chain to the type argument list of supDef:
   * - returns subArgs when subDef === supDef;
   * - returns undefined when there is no inheritance relation;
   * - handles multi-level generic pass-through, reordering, constant arguments and compound generic arguments.
   */
  projectSuperclassArgs<Id extends number = ProgramTypeId>(
    subDef: DefKey,
    subArgs: readonly Id[],
    supDef: DefKey,
    projector?: SuperTypeArgProjector<Id>,
  ): readonly Id[] | undefined {
    const cSub = this.canon(subDef);
    const cSup = this.canon(supDef);
    const startEntry = this.lookupCanonicalEntry(cSub);
    if (startEntry === undefined) {
      return cSub === cSup ? subArgs : undefined;
    }
    if (cSub === cSup) return subArgs;
    if (!startEntry.layout.ancestorChain.includes(cSup)) return undefined;

    let curEntry: ResolvedClassMemoryEntry | undefined = startEntry;
    let curArgs: readonly Id[] = subArgs;

    let depth = 0;
    while (curEntry !== undefined && curEntry.layout.defKey !== cSup) {
      const nextSuperDef: DefKey | undefined = curEntry.layout.superDef;
      if (nextSuperDef === undefined || startEntry.layout.ancestorChain[depth++] !== nextSuperDef) return undefined;
      const projSpecs = curEntry.layout.superArgs;
      const nextArgs: Id[] = new Array<Id>(projSpecs.length);

      for (let i = 0; i < projSpecs.length; i++) {
        const sp = projSpecs[i]!;
        if (sp.kind === "param") {
          if (sp.paramIndex < 0 || sp.paramIndex >= curEntry.layout.typeParamCount) return undefined;
          const picked = curArgs[sp.paramIndex];
          if (picked === undefined) return undefined;
          nextArgs[i] = picked;
        } else if (sp.kind === "const") {
          if (projector !== undefined) {
            const resolved = projector.resolveConstType(sp.moduleKey, sp.localTypeId);
            if (resolved === undefined) return undefined;
            nextArgs[i] = resolved;
          } else if ((sp.localTypeId as number) > 0) {
            nextArgs[i] = sp.localTypeId as unknown as Id;
          } else {
            return undefined;
          }
        } else {
          if (projector?.instantiateTemplateType !== undefined) {
            const inst = projector.instantiateTemplateType(
              sp.moduleKey,
              sp.localTypeId,
              curEntry.layout.defKey,
              curArgs,
            );
            if (inst === undefined) return undefined;
            nextArgs[i] = inst;
          } else {
            return undefined;
          }
        }
      }

      curArgs = nextArgs;
      curEntry = this.lookupCanonicalEntry(nextSuperDef) ?? (this.decls !== undefined ? this.lookupEntry(nextSuperDef) : undefined);
    }

    return curEntry?.layout.defKey === cSup ? curArgs : undefined;
  }

  /**
   * Returns the 0-based field slot of a field of a class instance:
   * - includes all public, protected, private and #private fields inherited from the root base down;
   * - a same-named private field of a subclass wins for the queried classDef (its own slot);
   * - `${ownerDef}.${fieldName}` selects the private slot of a given ancestor.
   */
  getField(classDef: DefKey, memberName: string): ClassFieldSlot | undefined {
    const cDef = this.canon(classDef);
    const entry = this.lookupCanonicalEntry(cDef);
    if (entry === undefined) return undefined;
    const fields = entry.layout.fields;

    // Pass 1: exact qualified name, own private field, or inherited public/protected field (derived to base).
    for (let i = fields.length - 1; i >= 0; i--) {
      const f = fields[i]!;
      if (f.qualifiedName === memberName) return f;
      if (f.name === memberName) {
        if (f.visibility === "public" || f.visibility === "protected" || f.ownerDef === cDef) {
          return f;
        }
      }
    }

    // Pass 2: if the subclass does not shadow the name, a base private slot can be found by its short name.
    for (let i = fields.length - 1; i >= 0; i--) {
      const f = fields[i]!;
      if (f.name === memberName) return f;
    }
    return undefined;
  }

  vtableSlotsOf(classDef: DefKey): readonly VtableSlotEntry[] {
    return this.getClass(classDef)?.vtableSlots ?? [];
  }

  /**
   * Resolves an instance method on the class and its base chain (kind: method, getter or setter; member names are plain
   * property names). An override keeps the base vtableSlot and the most derived target is returned. Statics are another
   * namespace: `class Sub extends Base { static m() }` does not replace the instance method `Base.m`.
   */
  resolveMethod(classDef: DefKey, methodName: string, kind: MethodMemberKind = "method"): ResolvedMethodInfo | undefined {
    return this.resolveMember(classDef, methodName, "instance", kind);
  }

  /**
   * Member called methodName of kind `kind` in the `side` namespace ("any" searches both and is used only for private
   * names: `#x` of one class cannot be both static and instance). The class's own private member wins.
   */
  resolveMember(
    classDef: DefKey,
    methodName: string,
    side: "instance" | "static" | "any",
    kind: MethodMemberKind | "any",
  ): ResolvedMethodInfo | undefined {
    const cDef = this.canon(classDef);
    const entry = this.lookupCanonicalEntry(cDef);
    if (entry === undefined) return undefined;
    let byName = entry.methodsByName;
    if (byName === undefined) {
      const idx = new Map<string, ResolvedMethodInfo[]>(); // detour-ok: lazy O(1) method-name index on immutable ResolvedClassMemoryEntry
      const table = entry.methodTable;
      for (let i = 0; i < table.length; i++) {
        const m = table[i]!;
        const bucket = idx.get(m.name);
        if (bucket === undefined) idx.set(m.name, [m]);
        else bucket.push(m);
      }
      byName = idx;
      entry.methodsByName = byName;
    }
    const bucket = byName.get(methodName);
    if (bucket === undefined) return undefined;

    let privFallback: ResolvedMethodInfo | undefined;
    for (let i = bucket.length - 1; i >= 0; i--) {
      const m = bucket[i]!;
      if ((kind === "any" || m.kind === kind) && (side === "any" || m.isStatic === (side === "static"))) {
        if (!m.isPrivate || m.ownerDef === cDef) return m;
        if (privFallback === undefined) privFallback = m;
      }
    }
    return privFallback;
  }

  /** Collects every class entry and interface layout, from memory or from the view. */
  private collectAll(): { readonly entries: ResolvedClassMemoryEntry[]; readonly ifaces: IfaceLayoutInfo[] } {
    const allEntries: ResolvedClassMemoryEntry[] = [];
    if (this.memList !== undefined) {
      for (let i = 0; i < this.memList.length; i++) allEntries.push(this.memList[i]!);
    } else if (this.view !== undefined) {
      for (let i = 0; i < this.view.classCount; i++) allEntries.push(this.decodeViewClassAt(i));
    }

    const allIfaces: IfaceLayoutInfo[] = [];
    if (this.memIfaces !== undefined) {
      for (const info of this.memIfaces.values()) allIfaces.push(info);
    } else if (this.view !== undefined) {
      const v = this.view;
      for (let i = 0; i < v.ifaceCount; i++) {
        const key = v.strings.get(asStrId(v.words[v.ifaceDirOff + i * 2]!)) as DefKey;
        const info = this.getIface(key);
        if (info !== undefined) allIfaces.push(info);
      }
    }
    return { entries: allEntries, ifaces: allIfaces };
  }

  encodeWords(interner: StringInternerPort): Int32Array {
    const { entries: allEntries, ifaces: allIfaces } = this.collectAll();

    const classIndexByDef = new Map<DefKey, number>();
    for (let i = 0; i < allEntries.length; i++) {
      classIndexByDef.set(allEntries[i]!.layout.defKey, i);
    }

    const sortedClassDir = allEntries
      .map((e, idx) => [e.layout.defKey, idx] as const)
      .sort((a, b) => compareLex(a[0], b[0]));

    const sortedIfaceDir = allIfaces
      .map((info, idx) => [info.defKey, idx] as const)
      .sort((a, b) => compareLex(a[0], b[0]));

    const pool: number[] = [];
    const hdrWords = new Int32Array(allEntries.length * CLS_HDR_STRIDE);

    for (let i = 0; i < allEntries.length; i++) {
      const { layout, methodTable } = allEntries[i]!;
      const hBase = i * CLS_HDR_STRIDE;
      const superIdx =
        layout.superDef === undefined
          ? -1
          : (classIndexByDef.get(layout.superDef) ?? -2 - (interner.intern(layout.superDef) as number));

      const varianceOff = pool.length;
      for (let k = 0; k < layout.typeParamCount; k++) {
        pool.push(encodeVariance(layout.typeParamVariances[k] ?? "invariant"));
      }

      const superArgsOff = pool.length;
      for (let k = 0; k < layout.superArgs.length; k++) {
        const sa = layout.superArgs[k]!;
        pool.push(
          encodeSuperArgKind(sa.kind),
          sa.paramIndex,
          interner.intern(sa.moduleKey) as number,
          sa.localTypeId as number,
        );
      }

      const fieldsOff = pool.length;
      for (let k = 0; k < layout.fields.length; k++) {
        const f = layout.fields[k]!;
        pool.push(
          f.ordinal,
          interner.intern(f.ownerDef) as number,
          interner.intern(f.ownerModule) as number,
          interner.intern(f.name) as number,
          interner.intern(f.qualifiedName) as number,
          encodeVisibility(f.visibility) | (f.readonly ? 16 : 0) | (f.typeOnly ? 32 : 0),
          f.localTypeId as number,
          interner.intern(f.fieldDefKey) as number,
        );
      }

      const vtableOff = pool.length;
      for (let k = 0; k < layout.vtableSlots.length; k++) {
        const vt = layout.vtableSlots[k]!;
        pool.push(
          vt.slot,
          interner.intern(vt.name) as number,
          encodeMethodKind(vt.kind) | (encodeVisibility(vt.visibility) << 4),
          interner.intern(vt.ownerDef) as number,
          interner.intern(vt.ownerModule) as number,
          vt.declId as number,
          interner.intern(vt.defKey) as number,
          vt.localTypeId as number,
        );
      }

      const methodsOff = pool.length;
      for (let k = 0; k < methodTable.length; k++) {
        const m = methodTable[k]!;
        pool.push(
          interner.intern(m.name) as number,
          encodeMethodKind(m.kind),
          m.vtableSlot,
          (m.isStatic ? 1 : 0) | (m.isPrivate ? 2 : 0),
          interner.intern(m.ownerDef) as number,
          interner.intern(m.ownerModule) as number,
          m.declId as number,
          interner.intern(m.defKey) as number,
          m.localTypeId as number,
        );
      }

      const literalKeysOff = pool.length;
      for (let k = 0; k < layout.literalKeys.length; k++) pool.push(interner.intern(layout.literalKeys[k]!) as number);

      hdrWords[hBase] = interner.intern(layout.defKey) as number;
      hdrWords[hBase + 1] = layout.declId as number;
      hdrWords[hBase + 2] = interner.intern(layout.moduleKey) as number;
      hdrWords[hBase + 3] = interner.intern(layout.name) as number;
      hdrWords[hBase + 4] = layout.flags;
      hdrWords[hBase + 5] = superIdx;
      hdrWords[hBase + 6] = layout.typeParamCount;
      hdrWords[hBase + 7] = varianceOff;
      hdrWords[hBase + 8] = superArgsOff;
      hdrWords[hBase + 9] = layout.superArgs.length;
      hdrWords[hBase + 10] = fieldsOff;
      hdrWords[hBase + 11] = layout.fields.length;
      hdrWords[hBase + 12] = layout.ownFieldCount;
      hdrWords[hBase + 13] = vtableOff;
      hdrWords[hBase + 14] = layout.vtableSlots.length;
      hdrWords[hBase + 15] = methodsOff;
      hdrWords[hBase + 16] = methodTable.length;
      hdrWords[hBase + 17] = (layout.ctorDeclId ?? NO_GLOBAL_DECL) as number;
      hdrWords[hBase + 18] = literalKeysOff;
      hdrWords[hBase + 19] = layout.literalKeys.length;
    }

    const ifaceHdrWords = new Int32Array(allIfaces.length * IFACE_STRIDE);
    for (let i = 0; i < allIfaces.length; i++) {
      const info = allIfaces[i]!;
      const iBase = i * IFACE_STRIDE;
      const varOff = pool.length;
      for (let k = 0; k < info.typeParamCount; k++) {
        pool.push(encodeVariance(info.typeParamVariances[k] ?? "invariant"));
      }
      ifaceHdrWords[iBase] = interner.intern(info.defKey) as number;
      ifaceHdrWords[iBase + 1] = interner.intern(info.moduleKey) as number;
      ifaceHdrWords[iBase + 2] = info.typeParamCount;
      ifaceHdrWords[iBase + 3] = varOff;
      ifaceHdrWords[iBase + 4] = info.bodyLocalTypeId as number;
    }

    const totalLen =
      3 +
      sortedClassDir.length * 2 +
      hdrWords.length +
      sortedIfaceDir.length * 2 +
      ifaceHdrWords.length +
      pool.length;

    const out = new Int32Array(totalLen);
    out[0] = allEntries.length;
    out[1] = allIfaces.length;
    out[2] = pool.length;

    let pos = 3;
    for (let i = 0; i < sortedClassDir.length; i++) {
      const pair = sortedClassDir[i]!;
      out[pos++] = interner.intern(pair[0]) as number;
      out[pos++] = pair[1];
    }
    out.set(hdrWords, pos);
    pos += hdrWords.length;

    for (let i = 0; i < sortedIfaceDir.length; i++) {
      const pair = sortedIfaceDir[i]!;
      out[pos++] = interner.intern(pair[0]) as number;
      out[pos++] = pair[1];
    }
    out.set(ifaceHdrWords, pos);
    pos += ifaceHdrWords.length;

    for (let i = 0; i < pool.length; i++) {
      out[pos++] = pool[i]!;
    }
    return out;
  }
}

// ---- 5. Top-level entry: assembleClassHierarchy ----

// String key order of OrdinaryOwnPropertyKeys: canonical array indices ("0" .. "4294967294") ascending first, then insertion order.
function orderLiteralKeys(keys: readonly string[]): string[] {
  const isIndex = (k: string): boolean => /^(0|[1-9][0-9]*)$/.test(k) && Number(k) < 4294967295;
  const idx = keys.filter(isIndex).sort((a, b) => Number(a) - Number(b));
  return [...idx, ...keys.filter((k) => !isIndex(k))];
}

/**
 * The declared variance of a class / interface declaration's type parameters, read from its SEC_DECLS row (the checker
 * writes one code per type parameter: checker/tir/classes.ts). `seenCount` is how many the type table shows in use; a declaration
 * with type parameters and no variance words is a producer bug, never silently invariant.
 */
function declaredVariances(seg: ReadableSeg, declIndex: number, defKey: DefKey, seenCount: number): VarianceKind[] {
  const codes = declVarianceCodes(seg, seg.getDecl(declIndex));
  if (codes === undefined) {
    if (seenCount > 0) throw new Error(`PSEC_CLASSES: ${defKey} has ${seenCount} type parameter(s) but its SEC_DECLS row declares no variance`);
    return [];
  }
  if (codes.length < seenCount) throw new Error(`PSEC_CLASSES: ${defKey} declares variance for ${codes.length} type parameter(s) but uses ${seenCount}`);
  return codes.map(decodeVariance);
}

function extractModuleClasses(
  mod: ModuleKey,
  seg: ReadableSeg,
  decls: GlobalDeclTable,
  baseId: number,
): ModuleClassesCache {
  const table = seg.types;
  const modDeclIds = decls.declsOfModule(mod);
  const modClasses: RawClassRecord[] = [];
  const modIfaces: IfaceLayoutInfo[] = [];
  let modTParams: Map<DefKey, number> | undefined;
  let modClassesById: Map<GlobalDeclId, RawClassRecord> | undefined;

  // Pass 1: collect all DECL_CLASS and DECL_IFACE of this segment (SEC_TYPES is scanned at most once per module).
  for (let i = 0; i < modDeclIds.length; i++) {
    const id = modDeclIds[i]!;
    const d = decls.getDecl(id)!;
    if (d.kind === DECL_CLASS) {
      if (modTParams === undefined) modTParams = computeModuleTParamCounts(table, decls);
      let tpCount = modTParams.get(d.defKey) ?? 0;
      if (d.localTypeId !== NO_TYPE) {
        const selfEntry = table.getType(d.localTypeId);
        if (selfEntry !== undefined && selfEntry.tag === TY_CLASS && decls.canonicalDefKey(selfEntry.def) === d.defKey) {
          if (selfEntry.typeArgs.length > tpCount) tpCount = selfEntry.typeArgs.length;
        }
      }
      const variances = declaredVariances(seg, d.declIndex, d.defKey, tpCount);
      tpCount = variances.length;
      const rec: RawClassRecord = {
        defKey: d.defKey,
        declIndex: d.declIndex,
        moduleKey: mod,
        name: d.name,
        flags: d.flags,
        superDef: undefined, // taken only from this class's DECL_SUPER (SEC_DECLS is the only source)
        superArgs: [],
        typeParamCount: tpCount,
        typeParamVariances: variances,
        ownFields: [],
        ownMethods: [],
        ctorDeclIndex: -1,
        literalKeys: [],
      };
      modClasses.push(rec);
      if (modClassesById === undefined) modClassesById = new Map<GlobalDeclId, RawClassRecord>(); // detour-ok: module-local class owner map during extraction
      modClassesById.set(id, rec);
    } else if (d.kind === DECL_IFACE) {
      if (modTParams === undefined) modTParams = computeModuleTParamCounts(table, decls);
      // An interface declaration lives in the type namespace: its DefKey is the type key of the interface it describes (def of TY_IFACE).
      const typeKey = d.defKey;
      const variances = declaredVariances(seg, d.declIndex, typeKey, modTParams.get(typeKey) ?? 0);
      modIfaces.push({
        defKey: typeKey,
        moduleKey: mod,
        typeParamCount: variances.length,
        typeParamVariances: variances,
        bodyLocalTypeId: d.localTypeId,
      });
    }
  }

  // Pass 2: attach class members (field, constructor, method, accessor, DECL_SUPER) to their class by ownerDecl.
  if (modClassesById !== undefined) {
    for (let i = 0; i < modDeclIds.length; i++) {
      const id = modDeclIds[i]!;
      const d = decls.getDecl(id)!;
      const ownerRec = modClassesById.get(d.ownerId);
      if (ownerRec === undefined) continue;

      // The name is a plain property name (an accessor is "x" too).
      if ((ownerRec.flags & DECL_FLAG_LITERAL) !== 0 && (d.flags & DECL_FLAG_ENUMERABLE) !== 0) {
        if (!ownerRec.literalKeys.includes(d.name)) ownerRec.literalKeys.push(d.name); // detour-ok: moved existing deduplication of literalKeys array
      }

      if (d.kind === DECL_SUPER) {
        if (ownerRec.superDef === undefined && d.localTypeId !== NO_TYPE) {
          const supEntry = table.getType(d.localTypeId);
          if (supEntry !== undefined && supEntry.tag === TY_CLASS) {
            ownerRec.superDef = decls.canonicalDefKey(supEntry.def);
            ownerRec.superArgs = classifySuperTypeArgs(table, mod, ownerRec.defKey, supEntry.typeArgs, decls);
          }
        }
        continue;
      }

      if (d.kind === DECL_CTOR) {
        ownerRec.ctorDeclIndex = d.declIndex;
        continue;
      }

      // Static fields are global slots (globals in program-view.ts), not instance slots. A `declare` field on a non-ambient class is type-only
      // (no own property; writes go to the ext table) but stays in the field list so structural types see it; program-view.ts picks the physical slot.
      if ((d.kind === DECL_FIELD || d.kind === DECL_GLOBAL) && (d.flags & DECL_FLAG_STATIC) === 0) {
        const fieldName = d.name;
        ownerRec.ownFields.push({
          fieldDefKey: d.defKey,
          name: fieldName,
          visibility: visibilityFromFlags(d.flags),
          readonly: (d.flags & DECL_FLAG_READONLY) !== 0,
          typeOnly: (d.flags & DECL_FLAG_AMBIENT) !== 0 && (ownerRec.flags & DECL_FLAG_AMBIENT) === 0,
          localTypeId: d.localTypeId,
        });
        continue;
      }

      if (d.kind === DECL_METHOD || d.kind === DECL_GETTER || d.kind === DECL_SETTER) {
        const mKind: MethodMemberKind =
          d.kind === DECL_GETTER ? "getter" : d.kind === DECL_SETTER ? "setter" : "method";
        const rawName = d.name;
        const isHashPriv = (d.flags & DECL_FLAG_HASH_PRIVATE) !== 0;
        const isPriv = isHashPriv || (d.flags & DECL_FLAG_PRIVATE) !== 0;
        ownerRec.ownMethods.push({
          name: rawName,
          kind: mKind,
          visibility: visibilityFromFlags(d.flags),
          declIndex: d.declIndex,
          defKey: d.defKey,
          isStatic: (d.flags & DECL_FLAG_STATIC) !== 0,
          isPrivate: isPriv,
          isHashPrivate: isHashPriv,
          localTypeId: d.localTypeId,
        });
      }
    }
    for (let i = 0; i < modClasses.length; i++) {
      const rec = modClasses[i]!;
      if (rec.literalKeys.length > 0) rec.literalKeys = orderLiteralKeys(rec.literalKeys);
    }
  }

  return { seg, baseId, classes: modClasses, ifaces: modIfaces };
}

export function assembleClassHierarchy(
  segments: ReadonlyMap<ModuleKey, ReadableSeg> | readonly ReadableSeg[],
  initOrder: readonly ModuleKey[],
  decls: GlobalDeclTable,
  prev?: { readonly classes: FrozenClassHierarchy; readonly decls: GlobalDeclTable },
): FrozenClassHierarchy {
  const segMap = normalizeSegmentMap(segments);
  const rawClasses = new Map<DefKey, RawClassRecord>();
  const rawOrder: DefKey[] = [];
  const ifaces = new Map<DefKey, IfaceLayoutInfo>();
  const modCache = new Map<ModuleKey, ModuleClassesCache>(); // detour-ok: per-module class extraction cache on FrozenClassHierarchy
  const canReusePrev = prev !== undefined && decls.hasSameCanonicalAliases(prev.decls);
  const unshiftedMods = canReusePrev ? new Set<ModuleKey>() : undefined; // detour-ok: tracks unchanged modules for zero-copy class freeze reuse

  // 1. Scan SEC_DECLS of each segment for class, member and interface declarations (unchanged segments reuse the extraction zero-copy).
  for (let m = 0; m < initOrder.length; m++) {
    const mod = initOrder[m]!;
    const seg = segMap.get(mod);
    if (seg === undefined) continue;
    let curBaseId = decls.moduleBaseId(mod);
    if (curBaseId < 0) {
      const ids = decls.declsOfModule(mod);
      curBaseId = ids.length > 0 ? (ids[0]! as number) - 1 : 0;
    }
    const prevMod = canReusePrev ? prev.classes.getModuleCache(mod) : undefined;
    let cached: ModuleClassesCache;
    if (prevMod !== undefined && prevMod.seg === seg) {
      cached = prevMod.baseId === curBaseId ? prevMod : { seg, baseId: curBaseId, classes: prevMod.classes, ifaces: prevMod.ifaces };
      if (prevMod.baseId === curBaseId) unshiftedMods!.add(mod);
    } else {
      cached = extractModuleClasses(mod, seg, decls, curBaseId);
    }
    modCache.set(mod, cached);
    for (let i = 0; i < cached.classes.length; i++) {
      const rec = cached.classes[i]!;
      rawClasses.set(rec.defKey, rec);
      rawOrder.push(rec.defKey);
    }
    for (let i = 0; i < cached.ifaces.length; i++) {
      const iface = cached.ifaces[i]!;
      ifaces.set(iface.defKey, iface);
    }
  }

  // 3. Top-down (memoized DFS with cycle detection): full ancestor chain, instance field slots and vtableSlots.
  const visitState = new Map<DefKey, number>(); // 0 = unvisited, 1 = expanding (on stack), 2 = frozen
  const activeStack: DefKey[] = [];
  const resolvedByDef = new Map<DefKey, ResolvedClassMemoryEntry>();
  const resolvedList: ResolvedClassMemoryEntry[] = [];

  const freezeClass = (defKey: DefKey): ResolvedClassMemoryEntry => {
    const st = visitState.get(defKey) ?? 0;
    if (st === 2) {
      return resolvedByDef.get(defKey)!;
    }
    if (st === 1) {
      const cycleStart = activeStack.indexOf(defKey);
      const cycle = [...activeStack.slice(cycleStart >= 0 ? cycleStart : 0), defKey];
      throw new ClassHierarchyCycleError(cycle);
    }

    const rec = rawClasses.get(defKey)!;
    visitState.set(defKey, 1);
    activeStack.push(defKey);

    let superResolved: ResolvedClassMemoryEntry | undefined;
    if (rec.superDef !== undefined) {
      if (rec.superDef === defKey) {
        throw new ClassHierarchyCycleError([defKey, defKey]);
      }
      if (rawClasses.has(rec.superDef)) {
        superResolved = freezeClass(rec.superDef);
      }
    }

    // Incremental reuse: when this module is unchanged, its decl ids did not move and the base entry is the same object, reuse the previous entry (keeps DFS order).
    if (unshiftedMods !== undefined && unshiftedMods.has(rec.moduleKey)) {
      const prevEntry = prev!.classes.getMemoryEntry(defKey);
      if (prevEntry !== undefined) {
        const superUnchanged =
          rec.superDef === undefined
            ? prevEntry.layout.superDef === undefined
            : superResolved === prev!.classes.getMemoryEntry(rec.superDef);
        if (superUnchanged) {
          activeStack.pop();
          visitState.set(defKey, 2);
          resolvedByDef.set(defKey, prevEntry);
          resolvedList.push(prevEntry);
          return prevEntry;
        }
      }
    }

    const baseId = modCache.get(rec.moduleKey)!.baseId;

    // 3a. Ancestor chain: [directSuper, ..., rootSuper]
    const ancestorChain: DefKey[] = [];
    if (superResolved !== undefined) {
      ancestorChain.push(superResolved.layout.defKey, ...superResolved.layout.ancestorChain);
    } else if (rec.superDef !== undefined) {
      ancestorChain.push(rec.superDef);
    }

    // 3b. All instance field slots, accumulated from the root base down. private and #private always take a new slot.
    const fields: ClassFieldSlot[] = superResolved !== undefined ? superResolved.layout.fields.slice() : [];
    for (let i = 0; i < rec.ownFields.length; i++) {
      const own = rec.ownFields[i]!;
      const qual = makeQualifiedFieldName(defKey, own.name, own.visibility);

      let reusedInheritedIdx = -1;
      if (own.visibility === "public" || own.visibility === "protected") {
        for (let k = 0; k < fields.length; k++) {
          const prev = fields[k]!;
          if ((prev.visibility === "public" || prev.visibility === "protected") && prev.name === own.name) {
            reusedInheritedIdx = k;
            break;
          }
        }
      }

      if (reusedInheritedIdx >= 0) {
        const prev = fields[reusedInheritedIdx]!;
        // ownerDef stays the class that owns the slot: a `declare` redeclaration only narrows the structural type
        fields[reusedInheritedIdx] = own.typeOnly ? {
          ...prev,
          ownerModule: rec.moduleKey,
          localTypeId: own.localTypeId !== NO_TYPE ? own.localTypeId : prev.localTypeId,
        } : {
          ordinal: prev.ordinal,
          ownerDef: defKey,
          ownerModule: rec.moduleKey,
          fieldDefKey: own.fieldDefKey,
          name: own.name,
          qualifiedName: qual,
          visibility: own.visibility,
          readonly: own.readonly,
          typeOnly: false,
          localTypeId: own.localTypeId !== NO_TYPE ? own.localTypeId : prev.localTypeId,
        };
      } else {
        const ordinal = fields.length;
        fields.push({
          ordinal,
          ownerDef: defKey,
          ownerModule: rec.moduleKey,
          fieldDefKey: own.fieldDefKey,
          name: own.name,
          qualifiedName: qual,
          visibility: own.visibility,
          readonly: own.readonly,
          typeOnly: own.typeOnly,
          localTypeId: own.localTypeId,
        });
      }
    }

    // 3c. vtableSlots and the table of all methods.
    const vtableSlots: VtableSlotEntry[] = superResolved !== undefined ? superResolved.layout.vtableSlots.slice() : [];
    const methodTable: ResolvedMethodInfo[] = superResolved !== undefined ? superResolved.methodTable.slice() : [];

    for (let i = 0; i < rec.ownMethods.length; i++) {
      const m = rec.ownMethods[i]!;
      const mDeclId = asGlobalDeclId(baseId + 1 + m.declIndex);
      let vtSlot = -1;

      if (!m.isStatic && !m.isHashPrivate) {
        // A base vtable slot with the same name and kind is overridden (the slot number is kept).
        for (let k = 0; k < vtableSlots.length; k++) {
          const prevVt = vtableSlots[k]!;
          if (prevVt.name === m.name && prevVt.kind === m.kind) {
            vtSlot = k;
            break;
          }
        }
        const vtEntry: VtableSlotEntry = {
          slot: vtSlot >= 0 ? vtSlot : vtableSlots.length,
          name: m.name,
          kind: m.kind,
          visibility: m.visibility,
          ownerDef: defKey,
          ownerModule: rec.moduleKey,
          declId: mDeclId,
          defKey: m.defKey,
          localTypeId: m.localTypeId,
        };
        if (vtSlot >= 0) {
          vtableSlots[vtSlot] = vtEntry;
        } else {
          vtSlot = vtEntry.slot;
          vtableSlots.push(vtEntry);
        }
      }

      methodTable.push({
        declId: mDeclId,
        defKey: m.defKey,
        ownerDef: defKey,
        ownerModule: rec.moduleKey,
        name: m.name,
        kind: m.kind,
        vtableSlot: vtSlot,
        isStatic: m.isStatic,
        isPrivate: m.isPrivate,
        localTypeId: m.localTypeId,
      });
    }

    activeStack.pop();
    visitState.set(defKey, 2);

    const frozen: ResolvedClassMemoryEntry = {
      layout: {
        defKey,
        declId: asGlobalDeclId(baseId + 1 + rec.declIndex),
        moduleKey: rec.moduleKey,
        name: rec.name,
        flags: rec.flags,
        superDef: rec.superDef,
        ancestorChain,
        typeParamCount: rec.typeParamCount,
        typeParamVariances: rec.typeParamVariances.slice(),
        superArgs: rec.superArgs.slice(),
        fields,
        ownFieldCount: rec.ownFields.length,
        vtableSlots,
        ctorDeclId: rec.ctorDeclIndex >= 0 ? asGlobalDeclId(baseId + 1 + rec.ctorDeclIndex) : undefined,
        literalKeys: Array.from(rec.literalKeys),
      },
      methodTable,
    };
    resolvedByDef.set(defKey, frozen);
    resolvedList.push(frozen);
    return frozen;
  };

  for (let i = 0; i < rawOrder.length; i++) {
    freezeClass(rawOrder[i]!);
  }

  return FrozenClassHierarchy.createFromMemory(decls, resolvedByDef, resolvedList, ifaces, modCache);
}

// ---- 6. Fence against native base classes ----

/** A class that extends a class of a native application module. `pos` is the UTF-8 offset, in this module's source, of the base expression after `extends` (else the class, else 0). */
export interface NativeBaseViolation {
  readonly cls: ClassLayoutInfo;
  readonly base: ClassLayoutInfo;
  readonly pos: number;
}

/**
 * A class of a native application module (`lith:native:<name>`; its objects are `ObjectKind::Native` / opaque handles
 * allocated by Rust, not SlotObject) cannot be a base class. `new` on a subclass allocates a SlotObject, and native method
 * entries (`native_fast_entry!` of `#[lith::fast]` passes the object pointer + dataOffset as `&mut T`; status-out entries use
 * the same native layout) would read and write it as a native object, out of bounds. The test is structural: the base is
 * declared in `nativeModules` (ModuleKeys the front end registers as native application modules) and the class is not.
 * Declarations of native modules are exempt (manifest-generated ones have no `extends`). Only the direct base is checked:
 * an indirect subclass is reported at the direct one.
 */
export function findNativeBaseViolations(
  classes: FrozenClassHierarchy,
  decls: GlobalDeclTable,
  segments: ReadonlyMap<ModuleKey, ReadableSeg>,
  nativeModules: ReadonlySet<ModuleKey>,
): NativeBaseViolation[] {
  if (nativeModules.size === 0) return [];
  const out: NativeBaseViolation[] = [];
  for (const cls of classes.allClasses()) {
    if (cls.superDef === undefined || nativeModules.has(cls.moduleKey)) continue;
    const base = classes.getClass(cls.superDef);
    if (base === undefined || !nativeModules.has(base.moduleKey)) continue;
    out.push({ cls, base, pos: classHeadPos(segments.get(cls.moduleKey), decls.getDecl(cls.declId)?.declIndex ?? -1) });
  }
  return out;
}

/** Source position of a class declaration or expression node (TK_CLASS_DECL / TK_CLASS_EXPR; slotA is the class DefRef of this segment; item 0 of the head slice is the base expression). */
function classHeadPos(seg: ReadableSeg | undefined, declIndex: number): number {
  if (seg === undefined || declIndex < 0) return 0;
  const ref = makeLocalDefRef(declIndex) as number;
  for (let i = 1; i < seg.nodeCount; i++) {
    const id = asNodeId(i);
    const k = seg.kindOf(id);
    if ((k !== TK_CLASS_DECL && k !== TK_CLASS_EXPR) || seg.slotA(id) !== ref) continue;
    const superNode = readHeadSliceLen(seg, id) >= 1 ? readHeadSliceAt(seg, id, 0) : asNodeId(0);
    const superPos = (superNode as number) > 0 ? seg.posOf(superNode) : 0;
    return superPos > 0 ? superPos : seg.posOf(id);
  }
  return 0;
}
