import { IntVec, IntTupleInterner, LocalStringTable, sortAndDedupIntVec } from "./int-tuples.ts";
// The one type model, for TIR, HIR and MIR. No node:* imports, no TS enum, no mutable module state.

import { NO_TYPE, asLocalTypeId, asStrId, type DefKey, type LocalTypeId, type StrId } from "../ids.ts";
import { CanonKeyRun, compareCanonKeys, printCanonKey, printCanonKeys, unfilledCanonKey, NO_CANON_KEY, type CanonKey } from "./canon-key-run.ts";
import { readTypeEntryWords, remapTypeEntryIds, writeTypeEntryWords } from "../wire/type-wire.ts";
import { subtypeOrder } from "./subtype-driver.ts";
import { typeEntryChildren } from "./type-walk.gen.ts";
import { decodeWtf8, encodeWtf8 } from "../wire/wtf8.ts";

export * from "./type-tags.ts";
import {
  TYPE_WORDS_MAGIC,
  TY_VOID, TY_UNDEFINED, TY_NULL, TY_BOOLEAN, TY_NUMBER, TY_BIGINT, TY_STRING, TY_NEVER, TY_UNKNOWN,
  TY_OBJECT_KW, TY_WELLKNOWN_SYM, TY_LIT, TY_TEMPLATE, TY_POLY_THIS, TY_CLASS, TY_OBJECT, TY_IFACE, TY_ARRAY,
  TY_TUPLE, TY_FUNC, TY_UNION, TY_INTERSECTION, TY_TPARAM, TY_DELAYED, TY_ENUM, TY_MACHINE, TY_BOX,
  LIT_STRING, LIT_NUMBER, LIT_BOOLEAN, LIT_BIGINT, type WellKnownSym, MEM_NONE,
  MEM_OPTIONAL, OBJ_FLAG_NONE, OBJ_FLAG_NONNULLISH_TOP, OBJ_FLAG_HAS_CTORS, TUP_OPT, TUP_REST,
  type TupleElemKind, WIDE_INTEGERS, DELAYED_INDEX_ACCESS, DELAYED_AWAITED, type MachineKind,
} from "./type-tags.ts";
import { pushAll } from "../tree/arrays.ts";

export type PrimitiveTypeTag =
  | typeof TY_VOID | typeof TY_UNDEFINED | typeof TY_NULL | typeof TY_BOOLEAN | typeof TY_NUMBER
  | typeof TY_BIGINT | typeof TY_STRING | typeof TY_NEVER | typeof TY_UNKNOWN | typeof TY_OBJECT_KW;

export type TypeTag =
  | PrimitiveTypeTag | typeof TY_WELLKNOWN_SYM | typeof TY_LIT | typeof TY_TEMPLATE | typeof TY_POLY_THIS
  | typeof TY_CLASS | typeof TY_OBJECT | typeof TY_IFACE | typeof TY_ARRAY | typeof TY_TUPLE | typeof TY_FUNC
  | typeof TY_UNION | typeof TY_INTERSECTION | typeof TY_TPARAM | typeof TY_DELAYED | typeof TY_ENUM
  | typeof TY_MACHINE | typeof TY_BOX;

// ---- 3. Type entries (Id is LocalTypeId or ProgramTypeId) ----

export type LitValue =
  | { readonly kind: typeof LIT_STRING; readonly value: string }
  | { readonly kind: typeof LIT_NUMBER; readonly value: number }
  | { readonly kind: typeof LIT_BOOLEAN; readonly value: boolean }
  | { readonly kind: typeof LIT_BIGINT; readonly value: string };

export interface TemplateSpan<Id extends number = LocalTypeId> {
  readonly type: Id;
  readonly literal: string;
}

export interface ObjectMemberInput<Id extends number = LocalTypeId> {
  readonly name: string;
  readonly type: Id;
  readonly flags?: number;
  readonly sym?: WellKnownSym;
}

export interface ObjectMember<Id extends number = LocalTypeId> {
  readonly name: string;
  readonly type: Id;
  readonly flags: number;
  readonly sym: WellKnownSym | 0;
}

/** Finite, named fields selectable by this key. Shared by substitution and erased-index guards. */
export function closedIndexMembers<Id extends number>(
  types: { getType(id: Id): TypeEntry<Id> | undefined }, rowId: Id, keyId: Id,
): ObjectMember<Id>[] | undefined {
  const row = types.getType(rowId);
  const key = types.getType(keyId);
  if (row?.tag !== TY_OBJECT || row.stringIndex || row.numberIndex ||
      row.callSignatures.length || row.constructSignatures.length || !key) return undefined;
  const fields: ObjectMember<Id>[] = [];
  for (const id of key.tag === TY_UNION ? key.members : [keyId]) {
    const entry = types.getType(id);
    if (entry?.tag !== TY_LIT || entry.lit.kind !== LIT_STRING) return undefined;
    const member = row.members.find(m => !m.sym && m.name === entry.lit.value);
    if (!member) return undefined;
    fields.push(member);
  }
  return fields;
}

export interface IndexSig<Id extends number = LocalTypeId> {
  readonly valueType: Id;
  readonly readonly: boolean;
}

export interface ObjectTypeInput<Id extends number = LocalTypeId> {
  readonly members: readonly ObjectMemberInput<Id>[];
  readonly callSignatures?: readonly FuncSigInput<Id>[];
  /** Construct signatures `new (...) => T`, like callSignatures */
  readonly constructSignatures?: readonly FuncSigInput<Id>[];
  readonly stringIndex?: IndexSig<Id>;
  readonly numberIndex?: IndexSig<Id>;
  readonly flags?: number;
}

export interface TupleElemInput<Id extends number = LocalTypeId> {
  readonly kind: TupleElemKind;
  readonly type: Id;
  readonly label?: string;
  readonly variadic?: boolean;
}

export interface TupleElem<Id extends number = LocalTypeId> {
  readonly kind: TupleElemKind;
  readonly type: Id;
  readonly label: string;
  readonly variadic: boolean;
}

export interface FuncTypeParamInput<Id extends number = LocalTypeId> {
  readonly name: string;
  readonly paramId?: Id;
  readonly constraint?: Id;
  readonly defaultType?: Id;
}

export interface FuncTypeParam<Id extends number = LocalTypeId> {
  readonly name: string;
  readonly paramId: Id;
  readonly constraint: Id;
  readonly defaultType: Id;
}

export interface FuncParamInput<Id extends number = LocalTypeId> {
  readonly name?: string;
  readonly type: Id;
  readonly optional?: boolean;
  readonly rest?: boolean;
}

export interface FuncParam<Id extends number = LocalTypeId> {
  readonly name: string;
  readonly type: Id;
  readonly optional: boolean;
  readonly rest: boolean;
}

export interface FuncSigInput<Id extends number = LocalTypeId> {
  readonly typeParams?: readonly FuncTypeParamInput<Id>[];
  readonly params: readonly FuncParamInput<Id>[];
  readonly returnType: Id;
  readonly thisType?: Id;
}

export interface FuncSig<Id extends number = LocalTypeId> {
  readonly typeParams: readonly FuncTypeParam<Id>[];
  readonly params: readonly FuncParam<Id>[];
  readonly returnType: Id;
  /** The receiver type of a signature that declares `this: T`; NO_TYPE without `this` or with `this: void` */
  readonly thisType: Id;
}

export type DelayedSpec<Id extends number = LocalTypeId> =
  | { readonly op: typeof DELAYED_AWAITED; readonly target: Id }
  | { readonly op: typeof DELAYED_INDEX_ACCESS; readonly objectType: Id; readonly indexType: Id };

export type EnumMemberValue =
  | { readonly name: string; readonly kind: typeof LIT_NUMBER; readonly numValue: number }
  | { readonly name: string; readonly kind: typeof LIT_STRING; readonly strValue: string };

export type TypeEntry<Id extends number = LocalTypeId> =
  | { readonly tag: PrimitiveTypeTag }
  | { readonly tag: typeof TY_WELLKNOWN_SYM; readonly sym: WellKnownSym }
  | { readonly tag: typeof TY_LIT; readonly lit: LitValue }
  | { readonly tag: typeof TY_TEMPLATE; readonly head: string; readonly spans: readonly TemplateSpan<Id>[] }
  | { readonly tag: typeof TY_POLY_THIS; readonly owner: DefKey }
  | { readonly tag: typeof TY_CLASS; readonly def: DefKey; readonly typeArgs: readonly Id[] }
  | {
      readonly tag: typeof TY_OBJECT;
      readonly members: readonly ObjectMember<Id>[];
      readonly callSignatures: readonly FuncSig<Id>[];
      readonly constructSignatures: readonly FuncSig<Id>[];
      readonly stringIndex: IndexSig<Id> | undefined;
      readonly numberIndex: IndexSig<Id> | undefined;
      readonly flags: number;
    }
  /** admits: the primitives it accepts (ADMITS_*); 0 for none */
  | { readonly tag: typeof TY_IFACE; readonly def: DefKey; readonly typeArgs: readonly Id[]; readonly admits: number }
  /**
   * iface: the DefKey of a lib interface that extends Array / ReadonlyArray (`TemplateStringsArray`, `RegExpExecArray`, `RegExpMatchArray`,
   * `RegExpIndicesArray`). Such a value is an array at run time and is typed as one; iface only gives the members the interface declares itself
   * (`raw`, `index`…) their std binding (`__lib_<interface>$prototype$<name>`, fe/assemble/stdlib.ts libArrayIfaceMemberKey). undefined for a plain array
   */
  | { readonly tag: typeof TY_ARRAY; readonly elem: Id; readonly readonly: boolean; readonly iface: DefKey | undefined }
  | { readonly tag: typeof TY_TUPLE; readonly elements: readonly TupleElem<Id>[]; readonly readonly: boolean }
  | { readonly tag: typeof TY_FUNC; readonly signatures: readonly FuncSig<Id>[] }
  | { readonly tag: typeof TY_UNION; readonly members: readonly Id[] }
  | { readonly tag: typeof TY_INTERSECTION; readonly members: readonly Id[] }
  | {
      readonly tag: typeof TY_TPARAM;
      readonly owner: DefKey;
      readonly index: number;
      readonly name: string;
      readonly constraint: Id;
      readonly defaultType: Id;
    }
  | { readonly tag: typeof TY_DELAYED; readonly spec: DelayedSpec<Id>; readonly resolved: Id }
  | { readonly tag: typeof TY_ENUM; readonly def: DefKey; readonly memberName: string; readonly members: readonly EnumMemberValue[] }
  | { readonly tag: typeof TY_MACHINE; readonly machine: MachineKind }
  | { readonly tag: typeof TY_BOX; readonly inner: Id };

// ---- 4. The seam to the string pool, and the results of the model check ----

export interface StringInternerPort {
  intern(text: string): StrId;
}

export type StringResolverPort = (id: StrId) => string;

export interface ModelCheckOptions {
  readonly stage: "tir" | "hir";
  readonly isExplicitTypeSyntax: boolean;
  readonly explicitTypeRange?: { readonly first: number; readonly last: number };
}

export type ModelRejectCode =
  | "invalid-type-id" | "unfilled-slot" | "box-in-tir"
  | "explicit-number-literal" | "explicit-bigint-literal"
  | "enum-invalid-member" | "template-infinite-domain" | "empty-object-top-type"
  | "object-number-index" | "callable-object-with-index"
  | "tuple-middle-rest" | "tuple-multi-variadic" | "higher-rank-func"
  | "intersection-with-tparam" | "intersection-object-merge"
  | "delayed-outside-model" | "symbol-value-outside-model";

export type ModelCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: ModelRejectCode; readonly offendingTypeId: LocalTypeId; readonly reason: string };

const MODEL_OK: ModelCheckResult = { ok: true };

function rejectModel(code: ModelRejectCode, offendingTypeId: LocalTypeId, reason: string): ModelCheckResult {
  return { ok: false, code, offendingTypeId, reason };
}

// ---- 5. Pure helpers ----

// Header of the words of a TypeTable
const WORDS_FLAG_EMBEDDED_STRINGS = 1;
function cloneFuncSigs(sigs: readonly FuncSig<LocalTypeId>[] | undefined): FuncSig<LocalTypeId>[] {
  if (!sigs || sigs.length === 0) return [];
  return sigs.map((sig) => ({
    typeParams: sig.typeParams.map((tp) => ({ ...tp })),
    params: sig.params.map((p) => ({ ...p })),
    returnType: sig.returnType,
    thisType: sig.thisType ?? NO_TYPE,
  }));
}

/** OBJ_FLAG_HAS_CTORS follows from whether there are construct signatures */
export function objectFlagsWithCtors(flags: number, ctorCount: number): number {
  return ((flags | 0) & ~OBJ_FLAG_HAS_CTORS) | (ctorCount > 0 ? OBJ_FLAG_HAS_CTORS : 0);
}

function normalizeFuncSigInputs(signatures: readonly FuncSigInput<LocalTypeId>[], defaultThis: LocalTypeId = NO_TYPE): FuncSig<LocalTypeId>[] {
  return signatures.map((sig) => ({
    typeParams: (sig.typeParams ?? []).map((tp) => ({
      name: tp.name,
      paramId: tp.paramId ?? NO_TYPE,
      constraint: tp.constraint ?? NO_TYPE,
      defaultType: tp.defaultType ?? NO_TYPE,
    })),
    params: sig.params.map((p) => ({
      name: p.name ?? "",
      type: p.type,
      optional: p.optional ?? false,
      rest: p.rest ?? false,
    })),
    returnType: sig.returnType,
    thisType: sig.thisType ?? defaultThis,
  }));
}

function normalizeEntry(entry: TypeEntry<LocalTypeId>): TypeEntry<LocalTypeId> {
  switch (entry.tag) {
    case TY_TEMPLATE:
      return { tag: TY_TEMPLATE, head: entry.head, spans: entry.spans.map((s) => ({ type: s.type, literal: s.literal })) };
    case TY_CLASS:
      return { tag: entry.tag, def: entry.def, typeArgs: [...entry.typeArgs] };
    case TY_IFACE:
      return { tag: entry.tag, def: entry.def, typeArgs: [...entry.typeArgs], admits: entry.admits | 0 };
    case TY_OBJECT:
      return {
        tag: TY_OBJECT,
        members: entry.members.map((m) => ({ name: m.name, type: m.type, flags: m.flags | 0, sym: m.sym })),
        callSignatures: cloneFuncSigs(entry.callSignatures),
        constructSignatures: cloneFuncSigs(entry.constructSignatures),
        stringIndex: entry.stringIndex ? { valueType: entry.stringIndex.valueType, readonly: entry.stringIndex.readonly } : undefined,
        numberIndex: entry.numberIndex ? { valueType: entry.numberIndex.valueType, readonly: entry.numberIndex.readonly } : undefined,
        flags: objectFlagsWithCtors(entry.flags, entry.constructSignatures?.length ?? 0),
      };
    case TY_TUPLE:
      return {
        tag: TY_TUPLE,
        elements: entry.elements.map((e) => ({ kind: e.kind, type: e.type, label: e.label, variadic: e.variadic })),
        readonly: entry.readonly,
      };
    case TY_FUNC:
      return {
        tag: TY_FUNC,
        signatures: cloneFuncSigs(entry.signatures),
      };
    case TY_UNION:
    case TY_INTERSECTION:
      return { tag: entry.tag, members: [...entry.members] };
    case TY_DELAYED:
      return { tag: TY_DELAYED, spec: { ...entry.spec }, resolved: entry.resolved };
    case TY_ENUM:
      return {
        tag: TY_ENUM,
        def: entry.def,
        memberName: entry.memberName,
        members: entry.members.map((m) => ({ ...m })),
      };
    default:
      return entry;
  }
}

// ---- 6. TypeTable: interning by structure, canonical keys, reserved slots for recursion, words and back, model check ----

export class TypeTable {
  private readonly entries: (TypeEntry<LocalTypeId> | undefined)[] = [undefined];
  private readonly unfilledSlots = new Set<LocalTypeId>();
  private readonly deferredSetOps = new Set<LocalTypeId>();
  private readonly tuples = new IntTupleInterner();
  private readonly words = new IntVec();
  private readonly strings = new LocalStringTable();
  private readonly internWordString = (value: string): number => this.strings.intern(value);
  private readonly localIntern = new Map<number, LocalTypeId>();
  private readonly canonKeyCache: (CanonKey | undefined)[] = [undefined];
  private rev = 0;
  private frozen = false;

  get size(): number {
    return this.entries.length - 1;
  }

  /** Counts changes (new entry, slot reserved, slot filled): tells whether encoded words are out of date (WorkSeg.typeWords) */
  get revision(): number {
    return this.rev;
  }

  /** After sealing into a read-only segment (compactWorkSeg): interning something new, reserving or filling a slot throws; finding an existing entry still works */
  freeze(): void {
    this.frozen = true;
  }

  private assertMutable(): void {
    if (this.frozen) throw new Error("TypeTable: the table is frozen (sealed into a read-only TreeSeg)");
  }

  hasUnfilledSlots(): boolean {
    return this.unfilledSlots.size > 0;
  }

  getType(id: LocalTypeId): TypeEntry<LocalTypeId> | undefined {
    return id > 0 && id < this.entries.length ? this.entries[id] : undefined;
  }

  clone(): TypeTable {
    const copy = new TypeTable();
    for (let i = 1; i < this.entries.length; i++) {
      const entry = this.entries[i];
      copy.entries.push(entry !== undefined ? normalizeEntry(entry) : undefined);
      copy.canonKeyCache.push(this.canonKeyCache[i]);
    }
    for (const id of this.unfilledSlots) copy.unfilledSlots.add(id);
    for (const id of this.deferredSetOps) copy.deferredSetOps.add(id);
    for (const id of this.localIntern.values()) {
      copy.localIntern.set(copy.computeLocalKey(copy.entries[id]!), id);
    }
    return copy;
  }

  /**
   * Interns through `build` and keeps the result only if `accept` returns. When either throws, the entries that `build` added are
   * taken out again. `build` must not reserve or fill slots.
   */
  internIf(build: () => LocalTypeId, accept: (id: LocalTypeId) => void): LocalTypeId {
    const size = this.entries.length;
    let kept = false;
    try {
      const id = build();
      accept(id);
      kept = true;
      return id;
    } finally {
      if (!kept && this.entries.length > size) {
        // An entry names only earlier ones, so no entry that stays, and no key cached for one, knows those removed
        this.entries.length = size;
        this.canonKeyCache.length = size;
        for (const id of [...this.deferredSetOps]) if (id >= size) this.deferredSetOps.delete(id);
        for (const [key, id] of [...this.localIntern]) if (id >= size) this.localIntern.delete(key);
        this.rev++;
      }
    }
  }

  reserveSlot(): LocalTypeId {
    this.assertMutable();
    this.rev++;
    const id = asLocalTypeId(this.entries.length);
    this.entries.push(undefined);
    this.canonKeyCache.push(undefined);
    this.unfilledSlots.add(id);
    return id;
  }

  fillSlot(slotId: LocalTypeId, entry: TypeEntry<LocalTypeId>): LocalTypeId {
    if (!this.unfilledSlots.has(slotId)) {
      throw new Error(`TypeTable.fillSlot: slot ${slotId} is not an active reserved slot`);
    }
    this.assertMutable();
    this.rev++;
    const normalized = normalizeEntry(entry);
    if (normalized.tag === TY_UNION || normalized.tag === TY_INTERSECTION) {
      this.deferredSetOps.add(slotId);
    }
    this.entries[slotId] = normalized;
    this.unfilledSlots.delete(slotId);
    if (this.unfilledSlots.size === 0) this.finalizeDeferredCycles();
    return slotId;
  }

  /**
   * Settles the sets that had to wait for the last slot, or for the whole table (fromChecker): flattened, sorted and deduplicated by the final
   * canonical keys. Members that become equal only once the cycle is closed (`a = { next: u }`, `b = { next: u }`, `u = a | b`) are merged
   * here. A union or intersection with one member left takes that member's entry (the cycle still closes through the same ids, and
   * TY_UNION / TY_INTERSECTION always have at least 2 members); an empty union is `never`, an empty intersection `unknown`, an intersection
   * with `never` is `never`. In each round all sets are computed from the same keys and then replaced together: keys are taken per SCC, and
   * a merge changes the SCCs, so a set replaced early must not influence the others. After a change the key cache is cleared and another
   * round runs, up to a fixpoint. A set whose members only change places keeps its key. The index is completed with the final entries at the end.
   */
  private finalizeDeferredCycles(): void {
    this.canonKeyCache.fill(undefined, 1);
    for (let changed = this.deferredSetOps.size > 0; changed;) {
      changed = false;
      const settled: [LocalTypeId, TypeEntry<LocalTypeId>][] = [];
      for (const id of this.deferredSetOps) {
        const cur = this.entries[id];
        if (cur?.tag !== TY_UNION && cur?.tag !== TY_INTERSECTION) continue;
        const next = this.settleSet(cur);
        if ((next.tag === TY_UNION || next.tag === TY_INTERSECTION) && next.tag === cur.tag &&
          next.members.length === cur.members.length && next.members.every((m, i) => m === cur.members[i])) continue;
        settled.push([id, next]);
        const before = new Set(cur.members);
        if ((next.tag !== TY_UNION && next.tag !== TY_INTERSECTION) || next.members.length !== before.size || !next.members.every((m) => before.has(m))) changed = true;
      }
      for (const [id, next] of settled) this.entries[id] = next;
      if (changed) {
        this.canonKeyCache.fill(undefined, 1);
      }
    }
    this.deferredSetOps.clear();
    for (let i = 1; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (e !== undefined) {
        const lk = this.computeLocalKey(e);
        if (!this.localIntern.has(lk)) this.localIntern.set(lk, asLocalTypeId(i));
      }
    }
  }

  /** The final entry of a set that had to wait (see finalizeDeferredCycles) */
  private settleSet(cur: { readonly tag: typeof TY_UNION | typeof TY_INTERSECTION; readonly members: readonly LocalTypeId[] }): TypeEntry<LocalTypeId> {
    let members: LocalTypeId[];
    if (cur.tag === TY_UNION) {
      const flat = this.flattenUnionMembers(cur.members);
      let hasTrue = false, hasFalse = false, bool: LocalTypeId | undefined;
      for (const m of flat) {
        const e = this.getType(m);
        if (e?.tag === TY_BOOLEAN) bool ??= m;
        else if (e?.tag === TY_LIT && e.lit.kind === LIT_BOOLEAN) {
          if (e.lit.value) hasTrue = true; else hasFalse = true;
        }
      }
      if (bool !== undefined || (hasTrue && hasFalse)) {
        const rest = flat.filter((m) => {
          const e = this.getType(m);
          return e?.tag !== TY_BOOLEAN && !(e?.tag === TY_LIT && e.lit.kind === LIT_BOOLEAN);
        });
        if (rest.length === 0) return { tag: TY_BOOLEAN };
        members = this.sortAndDedupMembers([bool ?? this.internBoolean(), ...rest]);
      } else {
        members = this.sortAndDedupMembers(flat);
      }
      if (members.length === 0) return { tag: TY_NEVER };
    } else {
      const flat = this.flattenIntersectionMembers(cur.members);
      if (flat.conflictNever) return { tag: TY_NEVER };
      members = this.sortAndDedupMembers(flat.items);
      if (members.length === 0) return { tag: TY_UNKNOWN };
    }
    if (members.length === 1) return normalizeEntry(this.entries[members[0]!]!);
    return { tag: cur.tag, members };
  }

  // ---- Interning of basic and compound types ----

  internPrimitive(tag: PrimitiveTypeTag): LocalTypeId { return this.internEntry({ tag }); }
  internVoid(): LocalTypeId { return this.internPrimitive(TY_VOID); }
  internUndefined(): LocalTypeId { return this.internPrimitive(TY_UNDEFINED); }
  internNull(): LocalTypeId { return this.internPrimitive(TY_NULL); }
  internBoolean(): LocalTypeId { return this.internPrimitive(TY_BOOLEAN); }
  internNumber(): LocalTypeId { return this.internPrimitive(TY_NUMBER); }
  internBigInt(): LocalTypeId { return this.internPrimitive(TY_BIGINT); }
  internString(): LocalTypeId { return this.internPrimitive(TY_STRING); }
  internNever(): LocalTypeId { return this.internPrimitive(TY_NEVER); }
  internUnknown(): LocalTypeId { return this.internPrimitive(TY_UNKNOWN); }
  internObjectKeyword(): LocalTypeId { return this.internPrimitive(TY_OBJECT_KW); }

  internWellKnownSym(sym: WellKnownSym): LocalTypeId { return this.internEntry({ tag: TY_WELLKNOWN_SYM, sym }); }
  internLit(lit: LitValue): LocalTypeId { return this.internEntry({ tag: TY_LIT, lit }); }
  internLitString(value: string): LocalTypeId { return this.internLit({ kind: LIT_STRING, value }); }
  internLitNumber(value: number): LocalTypeId { return this.internLit({ kind: LIT_NUMBER, value }); }
  internLitBoolean(value: boolean): LocalTypeId { return this.internLit({ kind: LIT_BOOLEAN, value }); }
  internLitBigInt(value: bigint | string): LocalTypeId {
    return this.internLit({ kind: LIT_BIGINT, value: typeof value === "bigint" ? value.toString(10) : value });
  }

  internTemplate(head: string, spans: readonly TemplateSpan<LocalTypeId>[]): LocalTypeId {
    if (spans.length === 0) return this.internLitString(head);
    return this.internEntry({ tag: TY_TEMPLATE, head, spans: spans.map((s) => ({ type: s.type, literal: s.literal })) });
  }

  internPolyThis(owner: DefKey): LocalTypeId { return this.internEntry({ tag: TY_POLY_THIS, owner }); }
  internClass(def: DefKey, typeArgs: readonly LocalTypeId[] = []): LocalTypeId {
    return this.internEntry({ tag: TY_CLASS, def, typeArgs: [...typeArgs] });
  }
  internIface(def: DefKey, typeArgs: readonly LocalTypeId[] = [], admits = 0): LocalTypeId {
    return this.internEntry({ tag: TY_IFACE, def, typeArgs: [...typeArgs], admits: admits | 0 });
  }

  /** Structural object: members keep the order of declaration; call and construct signatures are optional */
  internObject(input: ObjectTypeInput<LocalTypeId>): LocalTypeId {
    const constructSignatures = input.constructSignatures ? normalizeFuncSigInputs(input.constructSignatures) : [];
    return this.internEntry({
      tag: TY_OBJECT,
      members: input.members.map((m) => ({ name: m.name, type: m.type, flags: (m.flags ?? MEM_NONE) | 0, sym: m.sym ?? 0 })),
      callSignatures: input.callSignatures ? normalizeFuncSigInputs(input.callSignatures) : [],
      constructSignatures,
      stringIndex: input.stringIndex ? { valueType: input.stringIndex.valueType, readonly: input.stringIndex.readonly } : undefined,
      numberIndex: input.numberIndex ? { valueType: input.numberIndex.valueType, readonly: input.numberIndex.readonly } : undefined,
      flags: objectFlagsWithCtors(input.flags ?? OBJ_FLAG_NONE, constructSignatures.length),
    });
  }

  internEmptyNonNullishObject(): LocalTypeId {
    return this.internObject({ members: [], flags: OBJ_FLAG_NONNULLISH_TOP });
  }

  internArray(elem: LocalTypeId, readonly = false, iface?: DefKey): LocalTypeId {
    return this.internEntry({ tag: TY_ARRAY, elem, readonly, iface });
  }

  internTuple(elements: readonly TupleElemInput<LocalTypeId>[], readonly = false): LocalTypeId {
    return this.internEntry({
      tag: TY_TUPLE,
      elements: elements.map((e) => ({ kind: e.kind, type: e.type, label: e.label ?? "", variadic: e.variadic ?? false })),
      readonly,
    });
  }

  internFunc(signatures: readonly FuncSigInput<LocalTypeId>[], thisType: LocalTypeId = NO_TYPE): LocalTypeId {
    if (signatures.length === 0) throw new Error("TypeTable.internFunc: at least one signature is required");
    return this.internEntry({ tag: TY_FUNC, signatures: normalizeFuncSigInputs(signatures, thisType) });
  }

  internTParam(
    owner: DefKey,
    index: number,
    name = "",
    constraint: LocalTypeId = NO_TYPE,
    defaultType: LocalTypeId = NO_TYPE,
  ): LocalTypeId {
    return this.internEntry({ tag: TY_TPARAM, owner, index: index | 0, name, constraint, defaultType });
  }

  static unwrapLocalType(table: TypeTable, id: LocalTypeId): LocalTypeId {
    let resolved = id;
    let seen: Set<LocalTypeId> | undefined;
    while (resolved !== NO_TYPE) {
      const entry = table.getType(resolved);
      if (entry?.tag !== TY_DELAYED || entry.resolved === NO_TYPE) break;
      seen ??= new Set<LocalTypeId>();
      if (seen.has(resolved)) break;
      seen.add(resolved);
      resolved = entry.resolved;
    }
    return resolved;
  }

  /** Which 64-bit integer of lith:scalar the type is. */
  wideInteger(id: LocalTypeId): keyof typeof WIDE_INTEGERS | undefined {
    const entry = this.getType(id);
    if (entry?.tag !== TY_DELAYED || entry.spec.op !== DELAYED_INDEX_ACCESS) return undefined;
    const key = this.getType(entry.spec.indexType), name = key?.tag === TY_LIT ? key.lit.value : undefined;
    return name === WIDE_INTEGERS.i64 ? "i64" : name === WIDE_INTEGERS.u64 ? "u64" : undefined;
  }

  internDelayed(spec: DelayedSpec<LocalTypeId>, resolved: LocalTypeId = NO_TYPE): LocalTypeId {
    if (resolved === NO_TYPE && spec.op === DELAYED_INDEX_ACCESS) {
      const fields = closedIndexMembers(this, spec.objectType, spec.indexType);
      if (fields !== undefined) {
        const choices = fields.map(f => f.type);
        if (fields.some(f => (f.flags & MEM_OPTIONAL) !== 0)) choices.push(this.internUndefined());
        resolved = this.internUnion(choices);
      }
    }
    return this.internEntry({ tag: TY_DELAYED, spec: { ...spec }, resolved });
  }

  internEnum(def: DefKey, members: readonly EnumMemberValue[], memberName = ""): LocalTypeId {
    return this.internEntry({ tag: TY_ENUM, def, memberName, members: members.map((m) => ({ ...m })) });
  }

  internMachine(machine: MachineKind): LocalTypeId {
    return this.internEntry({ tag: TY_MACHINE, machine });
  }
  internBox(inner: LocalTypeId): LocalTypeId { return this.internEntry({ tag: TY_BOX, inner }); }

  /**
   * Interns a union: nested unions are flattened, `never` is dropped, booleans can be normalized (`normalizeBoolean`), and
   * members are sorted and deduplicated by canonical keys, which do not depend on the order in which LocalTypeIds were given out.
   */
  internUnion(members: readonly LocalTypeId[], opts?: { readonly normalizeBoolean?: boolean }): LocalTypeId {
    let flat = this.flattenUnionMembers(members);
    if (opts?.normalizeBoolean === true) flat = this.collapseBooleanPairInList(flat);
    if (flat.length === 0) return this.internNever();

    if (!this.listTouchesUnfilled(flat)) {
      const sorted = this.sortAndDedupMembers(flat);
      if (sorted.length === 0) return this.internNever();
      if (sorted.length === 1) return sorted[0]!;
      return this.internEntry({ tag: TY_UNION, members: sorted });
    }

    const dedupIds: LocalTypeId[] = [];
    for (const m of flat) if (!dedupIds.includes(m)) dedupIds.push(m);
    if (dedupIds.length === 1) return dedupIds[0]!;
    const id = this.allocRawEntry({ tag: TY_UNION, members: dedupIds });
    this.deferredSetOps.add(id);
    return id;
  }

  normalizeBoolean(typeId: LocalTypeId): LocalTypeId {
    const entry = this.getType(typeId);
    if (!entry || entry.tag !== TY_UNION) return typeId;
    const collapsed = this.collapseBooleanPairInList(entry.members);
    if (collapsed.length === entry.members.length && collapsed.every((m, idx) => m === entry.members[idx])) {
      return typeId;
    }
    return this.internUnion(collapsed);
  }

  internIntersection(members: readonly LocalTypeId[]): LocalTypeId {
    const flat = this.flattenIntersectionMembers(members);
    if (flat.conflictNever) return this.internNever();
    if (flat.items.length === 0) return this.internUnknown();

    if (!this.listTouchesUnfilled(flat.items)) {
      const sorted = this.sortAndDedupMembers(flat.items);
      if (sorted.length === 1) return sorted[0]!;
      return this.internEntry({ tag: TY_INTERSECTION, members: sorted });
    }

    const dedupIds: LocalTypeId[] = [];
    for (const m of flat.items) if (!dedupIds.includes(m)) dedupIds.push(m);
    if (dedupIds.length === 1) return dedupIds[0]!;
    const id = this.allocRawEntry({ tag: TY_INTERSECTION, members: dedupIds });
    this.deferredSetOps.add(id);
    return id;
  }

  // ---- Canonical keys: built-in types by number < nominal ones by DefKey < structures by a Merkle encoding ----

  /** Text form for comparing keys across tables. Internal set ordering uses the tuple graph directly. */
  canonKeyOf(id: LocalTypeId): string {
    if (id <= 0 || id >= this.entries.length) return "9:NONE";
    if (this.unfilledSlots.has(id)) return `4:UNFILLED:${id}`;
    return printCanonKey(this.canonKey(id));
  }

  /** The exact text of the keys of several types, which share what they have in common; it depends on the types and their order only */
  canonKeysOf(ids: readonly LocalTypeId[]): string {
    const { records, ids: roots } = printCanonKeys(ids.map((id) => this.canonKey(id)));
    return `${roots.join(",")}|${records}`;
  }

  private canonKey(id: LocalTypeId): CanonKey {
    if (id <= 0 || id >= this.entries.length) return NO_CANON_KEY;
    const cached = this.canonKeyCache[id];
    if (cached !== undefined) return cached;
    if (this.unfilledSlots.has(id)) return unfilledCanonKey(id);
    const run = new CanonKeyRun(this);
    run.strong(id);
    return run.key(id);
  }

  /** @internal For CanonKeyRun: the cached key, undefined when not computed */
  cachedCanonKey(id: LocalTypeId): CanonKey | undefined {
    return this.canonKeyCache[id];
  }

  /** @internal For CanonKeyRun: caches a key that reaches no unfilled slot */
  cacheCanonKey(id: LocalTypeId, key: CanonKey): void {
    this.canonKeyCache[id] = key;
  }

  /** @internal For CanonKeyRun: a slot that is not filled */
  isUnfilledSlot(id: LocalTypeId): boolean {
    return this.unfilledSlots.has(id);
  }

  /** @internal A structural tuple with caller-supplied labels and child colours. */
  localCanonKey(id: LocalTypeId, words: IntVec, label: (text: string) => number, child: (id: LocalTypeId) => number): void {
    const entry = remapTypeEntryIds(this.entries[id]!, child, 0);
    const start = words.len;
    writeTypeEntryWords(words, entry, label);
    if (entry.tag === TY_UNION || entry.tag === TY_INTERSECTION) {
      // Keep the colour prefix, tag and count. Only the member ranks form a set.
      sortAndDedupIntVec(words, start + 2);
      words.set(start + 1, words.len - start - 2);
    }
  }

  // ---- Model check ----

  checkTypeInModel(typeId: LocalTypeId, opts: ModelCheckOptions): ModelCheckResult {
    return this.checkModelRec(typeId, opts, new Uint8Array(this.entries.length * 2), false);
  }

  /**
   * A state is (entry, inside a polymorphic container), with the key `typeId * 2 + poly`. A query visits each state once (2: checked and fine)
   * and stops at a state that is on the stack (1). Stopping by entry alone, forgotten when it leaves the stack, would walk every path of a
   * dense cycle, and would skip the check of an entry inside a container while the same entry outside is on the stack
   * (as higherRank in checker/tir/types.ts).
   */
  private checkModelRec(
    typeId: LocalTypeId,
    opts: ModelCheckOptions,
    states: Uint8Array,
    insidePolyContainer: boolean,
  ): ModelCheckResult {
    const key = typeId * 2 + (insidePolyContainer ? 1 : 0);
    if (states[key]! > 0) return MODEL_OK;
    states[key] = 1; // on the stack for every child, a signature's results included (`type F = () => F`)
    const r = this.checkModelState(typeId, opts, states, insidePolyContainer);
    states[key] = r.ok ? 2 : 0;
    return r;
  }

  /**
   * As higherRank in checker/tir/types.ts: the result of a signature may itself be a first-order generic function
   * (`snapshot(): <R>(fn: () => R) => R`), instantiated each time a call returns it (Lean: GuardsAndSubtype.lean firstOrderInstance_sound).
   * Its own parameters and result are still checked as inside a polymorphic container, so a generic signature nested there is rank 2. Any
   * other result is checked as inside a polymorphic container.
   */
  private checkReturns(
    returns: readonly LocalTypeId[], opts: ModelCheckOptions, states: Uint8Array,
    checkList: (ids: readonly LocalTypeId[], nextPoly: boolean) => ModelCheckResult,
  ): ModelCheckResult {
    for (const r of returns) {
      const res = this.getType(r)?.tag === TY_FUNC ? this.checkModelRec(r, opts, states, false) : checkList([r], true);
      if (!res.ok) return res;
    }
    return MODEL_OK;
  }

  private checkModelState(
    typeId: LocalTypeId,
    opts: ModelCheckOptions,
    states: Uint8Array,
    insidePolyContainer: boolean,
  ): ModelCheckResult {
    if (typeId <= 0 || typeId >= this.entries.length) {
      return rejectModel("invalid-type-id", typeId, `TypeId ${typeId} out of bounds`);
    }
    if (this.unfilledSlots.has(typeId)) {
      return rejectModel("unfilled-slot", typeId, `Reserved recursive TypeId ${typeId} was never filled`);
    }
    const entry = this.entries[typeId];
    if (!entry) return rejectModel("invalid-type-id", typeId, `Missing TypeEntry at ${typeId}`);

    const checkList = (ids: readonly LocalTypeId[], nextPoly: boolean): ModelCheckResult => {
      for (const cid of ids) {
        if (cid === NO_TYPE) continue;
        const r = this.checkModelRec(cid, opts, states, nextPoly);
        if (!r.ok) return r;
      }
      return MODEL_OK;
    };

    switch (entry.tag) {
      case TY_VOID: case TY_UNDEFINED: case TY_NULL: case TY_BOOLEAN: case TY_NUMBER:
      case TY_BIGINT: case TY_STRING: case TY_NEVER: case TY_UNKNOWN: case TY_OBJECT_KW:
      case TY_POLY_THIS: case TY_MACHINE:
        return MODEL_OK;
      case TY_WELLKNOWN_SYM:
        return rejectModel("symbol-value-outside-model", typeId, "Well-known symbols are only covered as member keys");
      case TY_BOX:
        if (opts.stage === "tir") {
          return rejectModel("box-in-tir", typeId, "box(T) is forbidden in TIR and only permitted in HIR/MIR after t6-closures");
        }
        return checkList([entry.inner], insidePolyContainer);
      case TY_LIT: {
        const lit = entry.lit;
        if (lit.kind === LIT_STRING) return MODEL_OK;
        // Inferred number, boolean and bigint literals are accepted as refinements of their base type.
        const range = opts.explicitTypeRange;
        if (!opts.isExplicitTypeSyntax || (range !== undefined && (typeId < range.first || typeId > range.last))) return MODEL_OK;
        if (lit.kind === LIT_BIGINT) return rejectModel("explicit-bigint-literal", typeId, `Explicit bigint literal type ${lit.value}n is outside the type model`);
        if (lit.kind === LIT_NUMBER && !Number.isFinite(lit.value)) return rejectModel("explicit-number-literal", typeId, "Numeric literal must be finite");
        return MODEL_OK;
      }
      case TY_ENUM:
        for (const m of entry.members) {
          if (m.kind === LIT_NUMBER && !Number.isSafeInteger(m.numValue)) {
            return rejectModel("enum-invalid-member", typeId, `Enum ${entry.def}.${m.name} is not a safe integer`);
          }
        }
        return MODEL_OK;
      case TY_TEMPLATE:
        for (const sp of entry.spans) {
          if (!this.isFiniteStringDomain(sp.type, new Set<LocalTypeId>())) {
            return rejectModel("template-infinite-domain", typeId, "Template literal interpolation exceeds finite string domain");
          }
        }
        return checkList(entry.spans.map((s) => s.type), insidePolyContainer);
      case TY_CLASS:
      case TY_IFACE:
        return checkList(entry.typeArgs, true);
      case TY_OBJECT: {
        if ((entry.flags & OBJ_FLAG_NONNULLISH_TOP) !== 0) {
          return rejectModel("empty-object-top-type", typeId, "TypeScript `{}` non-nullish top type is outside Lean model");
        }
        if (
          (entry.callSignatures.length > 0 || entry.constructSignatures.length > 0) &&
          (entry.stringIndex !== undefined || entry.numberIndex !== undefined)
        ) {
          return rejectModel(
            "callable-object-with-index",
            typeId,
            "Callable / constructable object with index signature is forbidden by the static function-property contract",
          );
        }
        if (entry.numberIndex !== undefined) {
          return rejectModel("object-number-index", typeId, "Numeric index signature is outside the type model");
        }
        const children = entry.members.map((m) => m.type);
        if (entry.stringIndex) children.push(entry.stringIndex.valueType);
        const memRes = checkList(children, insidePolyContainer);
        if (!memRes.ok || (entry.callSignatures.length === 0 && entry.constructSignatures.length === 0)) return memRes;
        const sigChildren: LocalTypeId[] = [];
        const sigReturns: LocalTypeId[] = [];
        for (const sig of [...entry.callSignatures, ...entry.constructSignatures]) {
          if (insidePolyContainer && sig.typeParams.length > 0) {
            return rejectModel("higher-rank-func", typeId, "Higher-rank polymorphic callable object exceeds the rank-1 type model");
          }
          for (const tp of sig.typeParams) sigChildren.push(tp.constraint, tp.defaultType);
          pushAll(sigChildren, sig.params.map((p) => p.type));
          if (sig.thisType !== NO_TYPE) sigChildren.push(sig.thisType);
          sigReturns.push(sig.returnType);
        }
        const sigRes = checkList(sigChildren, true);
        return sigRes.ok ? this.checkReturns(sigReturns, opts, states, checkList) : sigRes;
      }
      case TY_ARRAY:
        return checkList([entry.elem], true);
      case TY_TUPLE: {
        let seenOpt = false;
        const len = entry.elements.length;
        for (let i = 0; i < len; i++) {
          const el = entry.elements[i]!;
          if (el.kind === TUP_REST) {
            if (i < len - 1) return rejectModel("tuple-middle-rest", typeId, "Middle rest segment in tuple is outside the type model");
            if (seenOpt) return rejectModel("tuple-multi-variadic", typeId, "Optional tuple slots followed by rest are outside the supported type model");
            if (el.variadic || this.getType(el.type)?.tag === TY_TPARAM) {
              return rejectModel("tuple-multi-variadic", typeId, "Generic variadic tuple rest segment is outside the type model");
            }
          } else if (el.kind === TUP_OPT) {
            seenOpt = true;
          } else if (seenOpt) {
            return rejectModel("tuple-multi-variadic", typeId, "Required tuple element after optional element is invalid");
          }
        }
        return checkList(entry.elements.map((e) => e.type), true);
      }
      case TY_FUNC: {
        const children: LocalTypeId[] = [];
        const returns: LocalTypeId[] = [];
        for (const sig of entry.signatures) {
          if (insidePolyContainer && sig.typeParams.length > 0) {
            return rejectModel("higher-rank-func", typeId, "Higher-rank polymorphic function exceeds the rank-1 type model");
          }
          for (const tp of sig.typeParams) children.push(tp.constraint, tp.defaultType);
          pushAll(children, sig.params.map((p) => p.type));
          if (sig.thisType !== NO_TYPE) children.push(sig.thisType);
          returns.push(sig.returnType);
        }
        const res = checkList(children, true);
        return res.ok ? this.checkReturns(returns, opts, states, checkList) : res;
      }
      case TY_UNION:
        return checkList(entry.members, insidePolyContainer);
      case TY_INTERSECTION: {
        // A narrowing in a generic body (intersections): exactly one type parameter and domains of tags. The value has the
        // common tags (`T & null`, `T & unknown[]`, `NonNullable<T>` = `T & (string | number | boolean | bigint | object)`)
        if (this.isTParamNarrowing(entry.members) || this.isTParamShape(entry.members)) return checkList(entry.members, insidePolyContainer);
        let shapeCount = 0;
        for (const m of entry.members) {
          const me = this.getType(m);
          if (me?.tag === TY_TPARAM) {
            return rejectModel("intersection-with-tparam", typeId, "Intersection with type parameter is outside the type model");
          }
          if (me?.tag === TY_OBJECT || me?.tag === TY_IFACE || me?.tag === TY_CLASS) shapeCount++;
        }
        if (shapeCount >= 2) {
          return rejectModel("intersection-object-merge", typeId, "Object/shape member-merging intersection is outside the type model");
        }
        return checkList(entry.members, insidePolyContainer);
      }
      case TY_TPARAM:
        return checkList([entry.constraint, entry.defaultType], true);
      case TY_DELAYED:
        if (entry.resolved !== NO_TYPE) return checkList([entry.resolved], insidePolyContainer);
        if (!this.isCoveredOpenDelayed(entry.spec)) {
          return rejectModel("delayed-outside-model", typeId, `Unreduced delayed type op=${entry.spec.op} is outside Lean coverage`);
        }
        return entry.spec.op === DELAYED_AWAITED ? checkList([entry.spec.target], insidePolyContainer) : MODEL_OK;
    }
  }

  private isFiniteStringDomain(id: LocalTypeId, seen: Set<LocalTypeId>): boolean {
    if (seen.has(id)) return false;
    const e = this.getType(id);
    if (!e) return false;
    if (e.tag === TY_NEVER) return true;
    if (e.tag === TY_LIT) return e.lit.kind === LIT_STRING;
    if (e.tag === TY_ENUM) return e.members.every((m) => m.kind === LIT_STRING);
    seen.add(id);
    try {
      if (e.tag === TY_UNION) return e.members.every((m) => this.isFiniteStringDomain(m, seen));
      if (e.tag === TY_TEMPLATE) return e.spans.every((sp) => this.isFiniteStringDomain(sp.type, seen));
      if (e.tag === TY_DELAYED && e.resolved !== NO_TYPE) return this.isFiniteStringDomain(e.resolved, seen);
      return false;
    } finally {
      seen.delete(id);
    }
  }

  /**
   * An intersection from narrowing in a generic body: exactly one type parameter; the others are null, undefined, primitives and their
   * literals, `object`, arrays, tuples, or unions of these (the checker writes the `{}` of `NonNullable<T>` as `string | number | boolean | bigint | object`).
   */
  isTParamNarrowing(members: readonly LocalTypeId[]): boolean {
    let tparams = 0;
    const isDomain = (m: LocalTypeId, inUnion: boolean): boolean => {
      const me = this.getType(m);
      switch (me?.tag) {
        case TY_NULL: case TY_UNDEFINED: case TY_STRING: case TY_NUMBER: case TY_BOOLEAN: case TY_BIGINT: case TY_LIT:
        case TY_OBJECT_KW: case TY_ARRAY: case TY_TUPLE:
          return true;
        case TY_UNION: return !inUnion && me.members.every((u) => isDomain(u, true));
        default: return false;
      }
    };
    for (const m of members) {
      if (this.getType(m)?.tag === TY_TPARAM) tparams++;
      else if (!isDomain(m, false)) return false;
    }
    return tparams === 1 && members.length > 1;
  }

  /**
   * A type parameter and one object shape in a generic body (`{ exitMode?: ExitMode } & P`): exactly one type parameter and one structural object
   * or interface. The value belongs to that object type; reduced once M3 has substituted T.
   */
  isTParamShape(members: readonly LocalTypeId[]): boolean {
    if (members.length !== 2) return false;
    let tparams = 0;
    let shapes = 0;
    for (const m of members) {
      const tag = this.getType(m)?.tag;
      if (tag === TY_TPARAM) tparams++;
      else if (tag === TY_OBJECT || tag === TY_IFACE) shapes++;
    }
    return tparams === 1 && shapes === 1;
  }

  private isCoveredOpenDelayed(spec: DelayedSpec<LocalTypeId>): boolean {
    if (spec.op === DELAYED_AWAITED) return true;
    const obj = this.getType(spec.objectType);
    const idx = this.getType(spec.indexType);
    if (idx?.tag === TY_TPARAM) return closedIndexMembers(this, spec.objectType, idx.constraint) !== undefined;
    return obj?.tag === TY_OBJECT && idx?.tag === TY_LIT && idx.lit.kind === LIT_STRING;
  }


  // ---- Words and back (as the SEC_TYPES section of a TreeSeg; the layout of one entry is in type-wire.ts) ----

  toWords(strInterner?: StringInternerPort): Int32Array {
    if (this.unfilledSlots.size > 0) {
      throw new Error(`TypeTable.toWords: ${this.unfilledSlots.size} reserved slot(s) remain unfilled`);
    }
    const localStrings: string[] = [""];
    const localStrMap = new Map<string, StrId>([["", asStrId(0)]]);
    const internStr = (s: string): StrId => {
      if (strInterner !== undefined) return strInterner.intern(s);
      const hit = localStrMap.get(s);
      if (hit !== undefined) return hit;
      const id = asStrId(localStrings.length);
      localStrings.push(s);
      localStrMap.set(s, id);
      return id;
    };

    const payload = new IntVec();
    const count = this.size;
    for (let i = 1; i <= count; i++) {
      const entry = this.entries[i];
      if (!entry) throw new Error(`TypeTable.toWords: missing entry at ${i}`);
      writeTypeEntryWords(payload, entry, internStr);
    }

    const payloadArr = payload.toTrimmed();
    const out = new IntVec();
    out.push(TYPE_WORDS_MAGIC);
    out.push(strInterner === undefined ? WORDS_FLAG_EMBEDDED_STRINGS : 0);
    out.push(count);
    out.push(payloadArr.length);
    for (let i = 0; i < payloadArr.length; i++) out.push(payloadArr[i]!);

    if (strInterner === undefined) {
      out.push(localStrings.length);
      for (let i = 1; i < localStrings.length; i++) {
        const bytes = encodeWtf8(localStrings[i]!);
        out.push(bytes.byteLength);
        const wordCount = (bytes.byteLength + 3) >> 2;
        for (let w = 0; w < wordCount; w++) {
          const b0 = bytes[w * 4] ?? 0;
          const b1 = bytes[w * 4 + 1] ?? 0;
          const b2 = bytes[w * 4 + 2] ?? 0;
          const b3 = bytes[w * 4 + 3] ?? 0;
          out.push(b0 | (b1 << 8) | (b2 << 16) | (b3 << 24));
        }
      }
    }
    return out.toTrimmed();
  }

  static fromWords(words: Int32Array, strResolver?: StringResolverPort): TypeTable {
    const out = TypeTable.decodeWords(words, strResolver);
    for (let i = 1; i < out.entries.length; i++) {
      const lk = out.computeLocalKey(out.entries[i]!);
      if (!out.localIntern.has(lk)) out.localIntern.set(lk, asLocalTypeId(i));
    }
    return out;
  }

  /**
   * The table of a segment as the checker wrote it: the members of its sets are in the order of their entries. Here they get their canonical
   * order, and members that are one type once the cycles are closed are merged. An entry keeps its id.
   */
  static fromChecker(words: Int32Array, strResolver: StringResolverPort): TypeTable {
    const out = TypeTable.decodeWords(words, strResolver);
    for (let i = 1; i < out.entries.length; i++) {
      const tag = out.entries[i]!.tag;
      if (tag === TY_UNION || tag === TY_INTERSECTION) out.deferredSetOps.add(asLocalTypeId(i));
    }
    out.finalizeDeferredCycles();
    return out;
  }

  private static decodeWords(words: Int32Array, strResolver: StringResolverPort | undefined): TypeTable {
    if (words.length < 4 || words[0] !== TYPE_WORDS_MAGIC) {
      throw new Error("TypeTable.fromWords: invalid SEC_TYPES magic header");
    }
    const flags = words[1]!;
    const count = words[2]!;
    const payloadLen = words[3]!;
    if (count < 0 || payloadLen < 0 || 4 + payloadLen > words.length) {
      throw new Error("TypeTable.fromWords: truncated SEC_TYPES payload");
    }

    let resolveStr: StringResolverPort;
    if ((flags & WORDS_FLAG_EMBEDDED_STRINGS) !== 0) {
      let sp = 4 + payloadLen;
      const strCount = words[sp++] ?? 0;
      const table: string[] = [""];
      for (let i = 1; i < strCount; i++) {
        const byteLen = words[sp++] ?? 0;
        const wordCount = (byteLen + 3) >> 2;
        const bytes = new Uint8Array(wordCount * 4);
        for (let w = 0; w < wordCount; w++) {
          const word = words[sp++] ?? 0;
          bytes[w * 4] = word & 0xff;
          bytes[w * 4 + 1] = (word >>> 8) & 0xff;
          bytes[w * 4 + 2] = (word >>> 16) & 0xff;
          bytes[w * 4 + 3] = (word >>> 24) & 0xff;
        }
        table.push(decodeWtf8(bytes, 0, byteLen));
      }
      resolveStr = (id: StrId): string => table[id] ?? "";
    } else {
      if (!strResolver) throw new Error("TypeTable.fromWords: external strResolver is required");
      resolveStr = strResolver;
    }

    const out = new TypeTable();
    for (let i = 1; i <= count; i++) {
      out.entries.push(undefined);
      out.canonKeyCache.push(undefined);
    }

    const cursor = { pos: 4 };
    for (let i = 1; i <= count; i++) {
      out.entries[i] = readTypeEntryWords<LocalTypeId>(words, cursor, resolveStr);
    }
    if (cursor.pos !== 4 + payloadLen) {
      throw new Error(`TypeTable.fromWords: payload length mismatch (${cursor.pos - 4} vs ${payloadLen})`);
    }
    const visit = subtypeOrder(out);
    for (let i = 1; i <= count; i++) {
      const e = out.entries[i]!;
      for (const child of typeEntryChildren(e)) {
        if (child < 0 || child > count) throw new Error(`SEC_TYPES: dangling id ${child} at ${i}`);
      }
      if (!visit(asLocalTypeId(i))) throw new Error(`SEC_TYPES: invalid subtype dependency at ${i}`);
    }
    return out;
  }

  // ---- Helpers for interning and flattening sets ----

  private internEntry(entry: TypeEntry<LocalTypeId>): LocalTypeId {
    const localKey = this.computeLocalKey(entry);
    const existing = this.localIntern.get(localKey);
    if (existing !== undefined) return existing;
    const id = this.allocRawEntry(entry);
    this.localIntern.set(localKey, id);
    return id;
  }

  private allocRawEntry(entry: TypeEntry<LocalTypeId>): LocalTypeId {
    this.assertMutable();
    this.rev++;
    const id = asLocalTypeId(this.entries.length);
    this.entries.push(entry);
    this.canonKeyCache.push(undefined);
    return id;
  }

  private flattenUnionMembers(members: readonly LocalTypeId[]): LocalTypeId[] {
    const out: LocalTypeId[] = [];
    for (const m of members) {
      const e = this.getType(m);
      if (e?.tag === TY_NEVER) continue;
      if (e?.tag === TY_UNION) {
        for (const sub of e.members) if (this.getType(sub)?.tag !== TY_NEVER) out.push(sub);
      } else out.push(m);
    }
    return out;
  }

  private flattenIntersectionMembers(members: readonly LocalTypeId[]): { readonly conflictNever: boolean; readonly items: LocalTypeId[] } {
    const out: LocalTypeId[] = [];
    for (const m of members) {
      const e = this.getType(m);
      if (e?.tag === TY_NEVER) return { conflictNever: true, items: [] };
      if (e?.tag === TY_INTERSECTION) {
        for (const sub of e.members) {
          if (this.getType(sub)?.tag === TY_NEVER) return { conflictNever: true, items: [] };
          out.push(sub);
        }
      } else out.push(m);
    }
    return { conflictNever: false, items: out };
  }

  private collapseBooleanPairInList(members: readonly LocalTypeId[]): LocalTypeId[] {
    let hasTrue = false;
    let hasFalse = false;
    let hasBool = false;
    for (const m of members) {
      const e = this.getType(m);
      if (e?.tag === TY_BOOLEAN) hasBool = true;
      else if (e?.tag === TY_LIT && e.lit.kind === LIT_BOOLEAN) {
        if (e.lit.value) hasTrue = true; else hasFalse = true;
      }
    }
    if (!hasBool && !(hasTrue && hasFalse)) return [...members];
    const out: LocalTypeId[] = [this.internBoolean()];
    for (const m of members) {
      const e = this.getType(m);
      if (e?.tag === TY_BOOLEAN || (e?.tag === TY_LIT && e.lit.kind === LIT_BOOLEAN)) continue;
      out.push(m);
    }
    return out;
  }

  private listTouchesUnfilled(ids: readonly LocalTypeId[]): boolean {
    if (this.unfilledSlots.size === 0) return false;
    const seen = new Set<LocalTypeId>();
    const stack = [...ids];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (this.unfilledSlots.has(cur)) return true;
      if (cur === NO_TYPE || seen.has(cur)) continue;
      seen.add(cur);
      const e = this.entries[cur];
      if (e) pushAll(stack, typeEntryChildren(e));
    }
    return false;
  }

  private sortAndDedupMembers(members: readonly LocalTypeId[]): LocalTypeId[] {
    const keyed = members.map((m) => ({ id: m, key: this.canonKey(m) }));
    keyed.sort((a, b) => compareCanonKeys(a.key, b.key));
    const out: LocalTypeId[] = [];
    let lastKey: CanonKey | undefined;
    for (const item of keyed) {
      if (lastKey === undefined || compareCanonKeys(item.key, lastKey) !== 0) { out.push(item.id); lastKey = item.key; }
    }
    return out;
  }

  private computeLocalKey(entry: TypeEntry<LocalTypeId>): number {
    this.words.clear();
    writeTypeEntryWords(this.words, entry, this.internWordString);
    return this.tuples.intern(this.words.buf, 0, this.words.len);
  }
}

export type Literal = string | number | boolean;
export type LiteralMembers = ReadonlyMap<string, Literal>;
/**
 * The required members of an object type that are string, number or boolean literals, or undefined when it has none. The one
 * definition of what an object parameter of a sub-entry fixes: t5 selects the sub-entry by it, m3-instantiate folds by it.
 */
export function literalMembers(t: TypeEntry<number> | undefined, typeOf: (id: number) => TypeEntry<number> | undefined): LiteralMembers | undefined {
  if (t?.tag !== TY_OBJECT) return undefined;
  let out: Map<string, Literal> | undefined;
  for (const m of t.members) {
    if (m.sym || (m.flags & MEM_OPTIONAL) !== 0) continue;
    const v = typeOf(m.type);
    if (v?.tag !== TY_LIT) continue;
    if (v.lit.kind === LIT_STRING || v.lit.kind === LIT_NUMBER || v.lit.kind === LIT_BOOLEAN) (out ??= new Map()).set(m.name, v.lit.value);
  }
  return out;
}
