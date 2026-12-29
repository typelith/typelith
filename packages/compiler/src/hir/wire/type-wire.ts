// One type entry as Int32 words: the only place that knows the word layout of each TY_*. The type table of a segment
// (TypeTable.toWords / fromWords, SEC_TYPES) and the type pool of a program (ProgramTypePool, PSEC_TYPES) share it and differ only in the
// framing around it (header, offsets, string pool). A type id is one word as it is (LocalTypeId or ProgramTypeId); the caller's functions
// turn strings into StrIds and back. No state.
//
// Layout (the first word is always the tag; "sigs": see writeSigs):
//   primitive types               []
//   TY_WELLKNOWN_SYM / MACHINE    [sym | machine]
//   TY_BOX                        [inner]
//   TY_LIT                        [kind, str | f64.lo f64.hi | bool]
//   TY_TEMPLATE                   [head, n, (type, literal)×n]
//   TY_POLY_THIS                  [owner]
//   TY_CLASS                      [def, n, typeArg×n]
//   TY_IFACE                      [def, n, typeArg×n, admits] (which primitives it accepts, ADMITS_*)
//   TY_OBJECT                     [flags, idxMask, strIdx?, numIdx?, n, (name, type, flags, sym)×n, sigs(call),
//                                  sigs(construct) only when flags has OBJ_FLAG_HAS_CTORS]
//   TY_ARRAY                      [elem, flags (1 = readonly, 2 = has iface), iface?]
//   TY_TUPLE                      [readonly, n, (kind|variadic<<4, type, label)×n]
//   TY_FUNC                       [sigs] (each ends with thisType, NO_TYPE = 0 for none)
//   TY_UNION / TY_INTERSECTION    [n, member×n]
//   TY_TPARAM                     [owner, index, name, constraint, default]
//   TY_DELAYED                    [op, resolved, target (Awaited) | object, index (indexed access)]
//   TY_ENUM                       [def, memberName, n, (name, kind, f64.lo f64.hi | str)×n]
//
// internTypeEntry interns an entry again, slot by slot. The child types of an entry come from typeEntryChildren in type-walk.gen.ts, which is
// generated from Lean: the only walker of child types.

import { asStrId, type DefKey, type LocalTypeId, type StrId } from "../ids.ts";
import { joinF64, splitF64 } from "../tree/ops.ts";
import {
  DELAYED_INDEX_ACCESS, DELAYED_AWAITED,
  LIT_BIGINT, LIT_BOOLEAN, LIT_NUMBER, LIT_STRING, OBJ_FLAG_HAS_CTORS,
  TY_ARRAY, TY_BIGINT, TY_BOOLEAN, TY_BOX, TY_CLASS, TY_DELAYED, TY_ENUM, TY_FUNC, TY_IFACE,
  TY_INTERSECTION, TY_LIT, TY_MACHINE, TY_NEVER, TY_NULL, TY_NUMBER, TY_OBJECT, TY_OBJECT_KW,
  TY_POLY_THIS, TY_STRING, TY_TEMPLATE, TY_TPARAM, TY_TUPLE, TY_UNDEFINED, TY_UNION, TY_UNKNOWN,
  TY_VOID, TY_WELLKNOWN_SYM,
  type DelayedSpec, type DelayedOpKind, type EnumMemberValue, type FuncParam, type FuncSig, type FuncTypeParam,
  type LitKind, type MachineKind, type ObjectMember, type TemplateSpan, type TupleElem,
  type TupleElemKind, type TypeEntry, type TypeTable, type TypeTag, type WellKnownSym,
} from "../types/types.ts";

/** Where words are written (the WordWriter of TypeTable, the IntVec of ProgramTypePool) */
export interface TypeWordSink {
  push(v: number): void;
}

/** Read cursor: after an entry it is at the first word of the next */
export interface TypeWordCursor {
  pos: number;
}

function pushF64(w: TypeWordSink, v: number): void {
  const { lo, hi } = splitF64(v);
  w.push(lo);
  w.push(hi);
}

function writeSigs<Id extends number>(w: TypeWordSink, sigs: readonly FuncSig<Id>[], s: (text: string) => number, child: (id: Id) => void): void {
  w.push(sigs.length);
  for (const sig of sigs) {
    w.push(sig.typeParams.length);
    for (const tp of sig.typeParams) {
      w.push(s(tp.name)); child(tp.paramId); child(tp.constraint); child(tp.defaultType);
    }
    w.push(sig.params.length);
    for (const p of sig.params) {
      w.push(s(p.name)); child(p.type); w.push((p.optional ? 1 : 0) | (p.rest ? 2 : 0));
    }
    child(sig.returnType);
    child(sig.thisType);
  }
}

/** Writes an entry as words, the tag first */
export function writeTypeEntryWords<Id extends number>(
  w: TypeWordSink,
  entry: TypeEntry<Id>,
  internStr: (text: string) => StrId | number,
): void {
  writeTypeStructure({ words: w, child: id => w.push(id), internStr }, entry);
}

export interface TypeStructureSink<Id extends number> {
  readonly words: TypeWordSink;
  readonly child: (id: Id) => void;
  readonly internStr: (text: string) => number;
  /** Structural sets omit arity because duplicate members collapse during refinement. */
  readonly unorderedSets?: boolean;
}

export function writeTypeStructure<Id extends number>(sink: TypeStructureSink<Id>, entry: TypeEntry<Id>): void {
  const { words: w, child, internStr: s } = sink;
  w.push(entry.tag);
  switch (entry.tag) {
    case TY_VOID: case TY_UNDEFINED: case TY_NULL: case TY_BOOLEAN: case TY_NUMBER:
    case TY_BIGINT: case TY_STRING: case TY_NEVER: case TY_UNKNOWN: case TY_OBJECT_KW:
      return;
    case TY_WELLKNOWN_SYM: w.push(entry.sym); return;
    case TY_MACHINE: w.push(entry.machine); return;
    case TY_BOX: child(entry.inner); return;
    case TY_LIT: {
      const lit = entry.lit;
      w.push(lit.kind);
      if (lit.kind === LIT_STRING || lit.kind === LIT_BIGINT) w.push(s(lit.value));
      else if (lit.kind === LIT_NUMBER) pushF64(w, lit.value);
      else w.push(lit.value ? 1 : 0);
      return;
    }
    case TY_TEMPLATE:
      w.push(s(entry.head));
      w.push(entry.spans.length);
      for (const sp of entry.spans) { child(sp.type); w.push(s(sp.literal)); }
      return;
    case TY_POLY_THIS: w.push(s(entry.owner)); return;
    case TY_CLASS:
    case TY_IFACE:
      w.push(s(entry.def));
      w.push(entry.typeArgs.length);
      for (const arg of entry.typeArgs) child(arg);
      if (entry.tag === TY_IFACE) w.push(entry.admits);
      return;
    case TY_OBJECT: {
      let idxMask = 0;
      if (entry.stringIndex !== undefined) idxMask |= 1 | (entry.stringIndex.readonly ? 2 : 0);
      if (entry.numberIndex !== undefined) idxMask |= 4 | (entry.numberIndex.readonly ? 8 : 0);
      w.push(entry.flags);
      w.push(idxMask);
      if (entry.stringIndex !== undefined) child(entry.stringIndex.valueType);
      if (entry.numberIndex !== undefined) child(entry.numberIndex.valueType);
      w.push(entry.members.length);
      for (const m of entry.members) {
        w.push(s(m.name)); child(m.type); w.push(m.flags); w.push(m.sym);
      }
      writeSigs(w, entry.callSignatures, s, child);
      if ((entry.flags & OBJ_FLAG_HAS_CTORS) !== 0) writeSigs(w, entry.constructSignatures, s, child);
      return;
    }
    case TY_ARRAY:
      child(entry.elem);
      w.push((entry.readonly ? 1 : 0) | (entry.iface !== undefined ? 2 : 0));
      if (entry.iface !== undefined) w.push(s(entry.iface));
      return;
    case TY_TUPLE:
      w.push(entry.readonly ? 1 : 0);
      w.push(entry.elements.length);
      for (const el of entry.elements) {
        w.push(el.kind | (el.variadic ? 16 : 0)); child(el.type); w.push(s(el.label));
      }
      return;
    case TY_FUNC:
      writeSigs(w, entry.signatures, s, child);
      return;
    case TY_UNION:
    case TY_INTERSECTION:
      if (!sink.unorderedSets) w.push(entry.members.length);
      for (const m of entry.members) child(m);
      return;
    case TY_TPARAM:
      w.push(s(entry.owner)); w.push(entry.index); w.push(s(entry.name));
      child(entry.constraint); child(entry.defaultType);
      return;
    case TY_DELAYED: {
      const sp = entry.spec;
      w.push(sp.op);
      child(entry.resolved);
      if (sp.op === DELAYED_AWAITED) child(sp.target);
      else { child(sp.objectType); child(sp.indexType); }
      return;
    }
    case TY_ENUM:
      w.push(s(entry.def)); w.push(s(entry.memberName)); w.push(entry.members.length);
      for (const m of entry.members) {
        w.push(s(m.name)); w.push(m.kind);
        if (m.kind === LIT_NUMBER) pushF64(w, m.numValue);
        else w.push(s(m.strValue));
      }
      return;
  }
}

function readSigs<Id extends number>(words: Int32Array, c: TypeWordCursor, str: (id: StrId) => string): FuncSig<Id>[] {
  const id = (): Id => words[c.pos++]! as Id;
  const n = words[c.pos++]!;
  const sigs = new Array<FuncSig<Id>>(n);
  for (let k = 0; k < n; k++) {
    const tpLen = words[c.pos++]!;
    const typeParams = new Array<FuncTypeParam<Id>>(tpLen);
    for (let i = 0; i < tpLen; i++) {
      typeParams[i] = { name: str(asStrId(words[c.pos++]!)), paramId: id(), constraint: id(), defaultType: id() };
    }
    const pLen = words[c.pos++]!;
    const params = new Array<FuncParam<Id>>(pLen);
    for (let i = 0; i < pLen; i++) {
      const name = str(asStrId(words[c.pos++]!));
      const type = id();
      const pf = words[c.pos++]!;
      params[i] = { name, type, optional: (pf & 1) !== 0, rest: (pf & 2) !== 0 };
    }
    sigs[k] = { typeParams, params, returnType: id(), thisType: id() };
  }
  return sigs;
}

/** Reads the entry at c.pos (the inverse of writeTypeEntryWords); throws for an unknown tag */
export function readTypeEntryWords<Id extends number>(
  words: Int32Array,
  c: TypeWordCursor,
  resolveStr: (id: StrId) => string,
): TypeEntry<Id> {
  const tag = words[c.pos++]! as TypeTag;
  const word = (): number => words[c.pos++]!;
  const id = (): Id => words[c.pos++]! as Id;
  const str = (): string => resolveStr(asStrId(words[c.pos++]!));
  const f64 = (): number => {
    const lo = words[c.pos++]!;
    return joinF64(lo, words[c.pos++]!);
  };
  const ids = (): Id[] => {
    const n = word();
    const out = new Array<Id>(n);
    for (let i = 0; i < n; i++) out[i] = id();
    return out;
  };

  switch (tag) {
    case TY_VOID: case TY_UNDEFINED: case TY_NULL: case TY_BOOLEAN: case TY_NUMBER:
    case TY_BIGINT: case TY_STRING: case TY_NEVER: case TY_UNKNOWN: case TY_OBJECT_KW:
      return { tag };
    case TY_WELLKNOWN_SYM: return { tag, sym: word() as WellKnownSym };
    case TY_MACHINE: return { tag, machine: word() as MachineKind };
    case TY_BOX: return { tag, inner: id() };
    case TY_LIT: {
      const kind = word() as LitKind;
      if (kind === LIT_STRING) return { tag, lit: { kind, value: str() } };
      if (kind === LIT_BIGINT) return { tag, lit: { kind, value: str() } };
      if (kind === LIT_NUMBER) return { tag, lit: { kind, value: f64() } };
      return { tag, lit: { kind: LIT_BOOLEAN, value: word() !== 0 } };
    }
    case TY_TEMPLATE: {
      const head = str();
      const n = word();
      const spans = new Array<TemplateSpan<Id>>(n);
      for (let i = 0; i < n; i++) spans[i] = { type: id(), literal: str() };
      return { tag, head, spans };
    }
    case TY_POLY_THIS: return { tag, owner: str() as DefKey };
    case TY_CLASS: {
      const def = str() as DefKey;
      return { tag, def, typeArgs: ids() };
    }
    case TY_IFACE: {
      const def = str() as DefKey;
      const typeArgs = ids();
      return { tag, def, typeArgs, admits: word() };
    }
    case TY_OBJECT: {
      const flags = word();
      const idxMask = word();
      const stringIndex = (idxMask & 1) !== 0 ? { valueType: id(), readonly: (idxMask & 2) !== 0 } : undefined;
      const numberIndex = (idxMask & 4) !== 0 ? { valueType: id(), readonly: (idxMask & 8) !== 0 } : undefined;
      const n = word();
      const members = new Array<ObjectMember<Id>>(n);
      for (let i = 0; i < n; i++) {
        members[i] = { name: str(), type: id(), flags: word(), sym: word() as WellKnownSym | 0 };
      }
      const callSignatures = readSigs<Id>(words, c, resolveStr);
      const constructSignatures = (flags & OBJ_FLAG_HAS_CTORS) !== 0 ? readSigs<Id>(words, c, resolveStr) : [];
      return { tag, members, callSignatures, constructSignatures, stringIndex, numberIndex, flags };
    }
    case TY_ARRAY: {
      const elem = id();
      const flags = word();
      return { tag, elem, readonly: (flags & 1) !== 0, iface: (flags & 2) !== 0 ? str() as DefKey : undefined };
    }
    case TY_TUPLE: {
      const ro = word() !== 0;
      const n = word();
      const elements = new Array<TupleElem<Id>>(n);
      for (let i = 0; i < n; i++) {
        const rawKind = word();
        elements[i] = { kind: (rawKind & 0xf) as TupleElemKind, variadic: (rawKind & 16) !== 0, type: id(), label: str() };
      }
      return { tag, elements, readonly: ro };
    }
    case TY_FUNC: {
      const signatures = readSigs<Id>(words, c, resolveStr);
      return { tag, signatures };
    }
    case TY_UNION:
    case TY_INTERSECTION:
      return { tag, members: ids() };
    case TY_TPARAM:
      return { tag, owner: str() as DefKey, index: word(), name: str(), constraint: id(), defaultType: id() };
    case TY_DELAYED: {
      const op = word() as DelayedOpKind;
      const resolved = id();
      if (op === DELAYED_AWAITED) return { tag, spec: { op, target: id() }, resolved };
      if (op === DELAYED_INDEX_ACCESS) return { tag, spec: { op, objectType: id(), indexType: id() }, resolved };
      throw new Error(`type-wire: unknown delayed op ${op as number} at word ${c.pos - 2}`);
    }
    case TY_ENUM: {
      const def = str() as DefKey;
      const memberName = str();
      const n = word();
      const members = new Array<EnumMemberValue>(n);
      for (let i = 0; i < n; i++) {
        const name = str();
        members[i] = word() === LIT_NUMBER ? { name, kind: LIT_NUMBER, numValue: f64() } : { name, kind: LIT_STRING, strValue: str() };
      }
      return { tag, def, memberName, members };
    }
    default:
      throw new Error(`type-wire: unknown TypeTag ${tag as number} at word ${c.pos - 1}`);
  }
}

function remapFuncSigs<SrcId extends number, DstId extends number>(
  signatures: readonly FuncSig<SrcId>[],
  m: (id: SrcId) => DstId,
): FuncSig<DstId>[] {
  return signatures.map((sig) => ({
    typeParams: sig.typeParams.map((tp) => ({
      name: tp.name,
      paramId: m(tp.paramId),
      constraint: m(tp.constraint),
      defaultType: m(tp.defaultType),
    })),
    params: sig.params.map((p) => ({
      name: p.name,
      type: m(p.type),
      optional: p.optional,
      rest: p.rest,
    })),
    returnType: m(sig.returnType),
    thisType: m(sig.thisType),
  }));
}

export function remapTypeEntryIds<SrcId extends number, DstId extends number>(
  entry: TypeEntry<SrcId>,
  mapId: (id: SrcId) => DstId,
  zeroDst: DstId,
): TypeEntry<DstId> {
  const m = (id: SrcId): DstId => ((id as number) === 0 ? zeroDst : mapId(id));

  switch (entry.tag) {
    case TY_VOID: case TY_UNDEFINED: case TY_NULL: case TY_BOOLEAN: case TY_NUMBER:
    case TY_BIGINT: case TY_STRING: case TY_NEVER: case TY_UNKNOWN: case TY_OBJECT_KW:
    case TY_WELLKNOWN_SYM: case TY_LIT: case TY_POLY_THIS: case TY_ENUM: case TY_MACHINE:
      return entry;
    case TY_BOX:
      return { tag: TY_BOX, inner: m(entry.inner) };
    case TY_TEMPLATE:
      return {
        tag: TY_TEMPLATE,
        head: entry.head,
        spans: entry.spans.map((sp) => ({ type: m(sp.type), literal: sp.literal })),
      };
    case TY_CLASS:
      return { tag: entry.tag, def: entry.def, typeArgs: entry.typeArgs.map(m) };
    case TY_IFACE:
      return { tag: entry.tag, def: entry.def, typeArgs: entry.typeArgs.map(m), admits: entry.admits };
    case TY_OBJECT:
      return {
        tag: TY_OBJECT,
        members: entry.members.map((mem) => ({
          name: mem.name,
          type: m(mem.type),
          flags: mem.flags,
          sym: mem.sym,
        })),
        callSignatures: remapFuncSigs(entry.callSignatures, m),
        constructSignatures: remapFuncSigs(entry.constructSignatures, m),
        stringIndex: entry.stringIndex
          ? { valueType: m(entry.stringIndex.valueType), readonly: entry.stringIndex.readonly }
          : undefined,
        numberIndex: entry.numberIndex
          ? { valueType: m(entry.numberIndex.valueType), readonly: entry.numberIndex.readonly }
          : undefined,
        flags: entry.flags,
      };
    case TY_ARRAY:
      return { tag: TY_ARRAY, elem: m(entry.elem), readonly: entry.readonly, iface: entry.iface };
    case TY_TUPLE:
      return {
        tag: TY_TUPLE,
        elements: entry.elements.map((el) => ({
          kind: el.kind,
          type: m(el.type),
          label: el.label,
          variadic: el.variadic,
        })),
        readonly: entry.readonly,
      };
    case TY_FUNC:
      return {
        tag: TY_FUNC,
        signatures: remapFuncSigs(entry.signatures, m),
      };
    case TY_UNION:
    case TY_INTERSECTION: {
      const mapped = entry.members.map(m);
      mapped.sort((a, b) => (a as number) - (b as number));
      const dedup: DstId[] = [];
      for (let i = 0; i < mapped.length; i++) {
        const cur = mapped[i]!;
        if (dedup.length === 0 || dedup[dedup.length - 1] !== cur) {
          dedup.push(cur);
        }
      }
      return { tag: entry.tag, members: dedup };
    }
    case TY_TPARAM:
      return {
        tag: TY_TPARAM,
        owner: entry.owner,
        index: entry.index,
        name: entry.name,
        constraint: m(entry.constraint),
        defaultType: m(entry.defaultType),
      };
    case TY_DELAYED: {
      const sp = entry.spec;
      let nextSpec: DelayedSpec<DstId>;
      if (sp.op === DELAYED_AWAITED) {
        nextSpec = { op: DELAYED_AWAITED, target: m(sp.target) };
      } else {
        nextSpec = { op: DELAYED_INDEX_ACCESS, objectType: m(sp.objectType), indexType: m(sp.indexType) };
      }
      return { tag: TY_DELAYED, spec: nextSpec, resolved: m(entry.resolved) };
    }
  }
}

/** Interns an entry whose child ids are already ids of `table`, through the table's constructors (unions and intersections are normalized as usual) */
export function internTypeEntry(table: TypeTable, entry: TypeEntry<LocalTypeId>): LocalTypeId {
  switch (entry.tag) {
    case TY_LIT: return table.internLit(entry.lit);
    case TY_WELLKNOWN_SYM: return table.internWellKnownSym(entry.sym);
    case TY_TEMPLATE: return table.internTemplate(entry.head, entry.spans);
    case TY_POLY_THIS: return table.internPolyThis(entry.owner);
    case TY_CLASS: return table.internClass(entry.def, entry.typeArgs);
    case TY_IFACE: return table.internIface(entry.def, entry.typeArgs, entry.admits);
    case TY_OBJECT:
      return table.internObject({
        members: entry.members.map((m) => ({ name: m.name, type: m.type, flags: m.flags, ...(m.sym !== 0 ? { sym: m.sym } : {}) })),
        ...(entry.callSignatures.length > 0 ? { callSignatures: entry.callSignatures } : {}),
        ...(entry.constructSignatures.length > 0 ? { constructSignatures: entry.constructSignatures } : {}),
        flags: entry.flags,
        ...(entry.stringIndex !== undefined ? { stringIndex: entry.stringIndex } : {}),
        ...(entry.numberIndex !== undefined ? { numberIndex: entry.numberIndex } : {}),
      });
    case TY_ARRAY: return table.internArray(entry.elem, entry.readonly, entry.iface);
    case TY_TUPLE: return table.internTuple(entry.elements, entry.readonly);
    case TY_FUNC: return table.internFunc(entry.signatures);
    case TY_UNION: return table.internUnion(entry.members);
    case TY_INTERSECTION: return table.internIntersection(entry.members);
    case TY_TPARAM: return table.internTParam(entry.owner, entry.index, entry.name, entry.constraint, entry.defaultType);
    case TY_DELAYED: return table.internDelayed(entry.spec, entry.resolved);
    case TY_ENUM: return table.internEnum(entry.def, entry.members, entry.memberName);
    case TY_MACHINE: return table.internMachine(entry.machine);
    case TY_BOX: return table.internBox(entry.inner);
    default: return table.internPrimitive(entry.tag);
  }
}
