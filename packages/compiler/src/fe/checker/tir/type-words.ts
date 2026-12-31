// The type table of a segment (SEC_TYPES) in the word layout of hir/types/types.ts. The members of a union or an intersection are in the
// order of their entries, so that one set is one entry; TypeTable.fromChecker makes their canonical order. A recursive anonymous type
// (`type Child = string | Child[]`) is a cyclic entry: a type met again while it is being mapped reserves a slot, which takes the words of
// the entry when the mapping is done.
import {
  DELAYED_INDEX_ACCESS, LIT_BIGINT, LIT_BOOLEAN, LIT_NUMBER, LIT_STRING, OBJ_FLAG_HAS_CTORS, TYPE_WORDS_MAGIC, TY_ARRAY, TY_BOOLEAN, TY_CLASS, TY_DELAYED, TY_ENUM, TY_FUNC, TY_IFACE, TY_INTERSECTION, TY_LIT, TY_MACHINE, TY_NEVER, TY_OBJECT, TY_TPARAM,
  TY_TUPLE, TY_UNION, TY_UNKNOWN,
} from "../../../hir/types/type-tags.ts";
import type { Type } from "../checker.gen.ts";
import type { Segment } from "./segment.ts";

export interface Param { readonly name: string; readonly type: number; readonly optional: boolean; readonly rest: boolean }
export interface TypeParam { readonly name: string; readonly id: number; readonly constraint: number; readonly fallback: number }
export interface Signature {
  readonly typeParams: readonly TypeParam[];
  readonly params: readonly Param[];
  readonly result: number;
  /** The declared `this: T`; 0 without one or for `this: void` */
  readonly receiver: number;
}
/** `symbol` is the SYM_* of a member with a well-known symbol as its key, else 0. */
export interface Member { readonly name: string; readonly type: number; readonly flags: number; readonly symbol: number }
export interface TupleElement { readonly kind: number; readonly type: number; readonly label: string }
export interface EnumMember { readonly name: string; readonly value: string | number }

const bits = new DataView(new ArrayBuffer(8));
/** The two words of a double. NaN is always the canonical one. */
export function doubleWords(v: number): readonly [number, number] {
  if (v !== v) return [0, 0x7ff80000];
  bits.setFloat64(0, v, true);
  return [bits.getInt32(0, true), bits.getInt32(4, true)];
}
const ascending = (a: number, b: number): number => a - b;
const setOf = (members: readonly number[]): number[] => [...new Set(members)].sort(ascending);

/** The string keys of an object type: their value and whether they are readonly */
export interface StringIndex { readonly value: number; readonly readonly: boolean }

export class TypeWords {
  private readonly seg: Segment;
  /** The words of each entry; entry 0 is none, an entry without words a slot that is not filled yet */
  readonly entries: (readonly number[])[] = [[]];
  private readonly buckets = new Map<number, number[]>();
  readonly memo = new Map<Type, number>();
  private readonly order: Type[] = [];
  private readonly signatures = new Map<number, readonly Signature[]>();
  /** The types being mapped, outermost first */
  readonly active = new Set<Type>();
  private readonly slots = new Map<Type, { readonly id: number; readonly mark: number }>();
  private readonly open = new Set<number>();
  /** Entries that passed the rank check: 1 from the top, 2 inside a signature */
  private readonly checked = new Map<number, number>();

  constructor(seg: Segment) { this.seg = seg; }

  private bucket(words: readonly number[]): number[] {
    let hash = 0x811c9dc5;
    for (const w of words) hash = Math.imul(hash ^ w, 0x01000193) ^ hash >>> 15;
    let b = this.buckets.get(hash);
    if (b === undefined) this.buckets.set(hash, b = []);
    return b;
  }
  add(words: readonly number[]): number {
    const bucket = this.bucket(words);
    for (const id of bucket) {
      const have = this.entries[id]!;
      if (have.length === words.length && have.every((w, i) => w === words[i])) return id;
    }
    const id = this.entries.push(words) - 1;
    bucket.push(id);
    return id;
  }
  /** 0 for a slot that is not filled yet */
  tag(id: number): number { return this.entries[id]![0] ?? 0; }
  words(): Int32Array {
    const all = this.entries.slice(1), length = all.reduce((sum, e) => sum + e.length, 0), out = new Int32Array(4 + length);
    out.set([TYPE_WORDS_MAGIC, 0, all.length, length]);
    let at = 4;
    for (const e of all) {
      out.set(e, at);
      at += e.length;
    }
    return out;
  }

  // ---- entries

  prim(tag: number): number { return this.add([tag]); }
  string(v: string): number { return this.add([TY_LIT, LIT_STRING, this.seg.str(v)]); }
  number(v: number): number { return this.add([TY_LIT, LIT_NUMBER, ...doubleWords(v)]); }
  bigint(v: string): number { return this.add([TY_LIT, LIT_BIGINT, this.seg.str(v)]); }
  boolean(v: boolean): number { return this.add([TY_LIT, LIT_BOOLEAN, v ? 1 : 0]); }
  machine(kind: number): number { return this.add([TY_MACHINE, kind]); }
  classOf(def: string, args: readonly number[]): number { return this.add([TY_CLASS, this.seg.str(def), args.length, ...args]); }
  iface(def: string, args: readonly number[], admits: number): number { return this.add([TY_IFACE, this.seg.str(def), args.length, ...args, admits]); }
  /** `view` is the interface of the library that extends the array. */
  array(element: number, readonly: boolean, view = ""): number {
    return this.add(view === "" ? [TY_ARRAY, element, readonly ? 1 : 0] : [TY_ARRAY, element, readonly ? 3 : 2, this.seg.str(view)]);
  }
  tuple(elements: readonly TupleElement[], readonly: boolean): number {
    return this.add([TY_TUPLE, readonly ? 1 : 0, elements.length, ...elements.flatMap((e) => [e.kind, e.type, this.seg.str(e.label)])]);
  }
  typeParam(owner: string, index: number, name: string, constraint: number, fallback: number): number {
    return this.add([TY_TPARAM, this.seg.str(owner), index, this.seg.str(name), constraint, fallback]);
  }
  delayed(op: number, ...operands: readonly number[]): number { return this.add([TY_DELAYED, op, 0, ...operands]); }
  /** `object[key]`, which is `is`. */
  indexed(object: number, key: number, is: number): number { return this.add([TY_DELAYED, DELAYED_INDEX_ACCESS, is, object, key]); }
  /** `member` is "" for the whole enum. */
  enumeration(def: string, member: string, members: readonly EnumMember[]): number {
    const words = [TY_ENUM, this.seg.str(def), this.seg.str(member), members.length];
    for (const m of members) {
      words.push(this.seg.str(m.name));
      if (typeof m.value === "number") words.push(LIT_NUMBER, ...doubleWords(m.value));
      else words.push(LIT_STRING, this.seg.str(m.value));
    }
    return this.add(words);
  }

  private pushSignatures(words: number[], all: readonly Signature[]): number[] {
    words.push(all.length);
    for (const s of all) {
      words.push(s.typeParams.length);
      for (const p of s.typeParams) words.push(this.seg.str(p.name), p.id, p.constraint, p.fallback);
      words.push(s.params.length);
      for (const p of s.params) words.push(this.seg.str(p.name), p.type, (p.optional ? 1 : 0) | (p.rest ? 2 : 0));
      words.push(s.result, s.receiver);
    }
    return words;
  }
  func(all: readonly Signature[]): number {
    const id = this.add(this.pushSignatures([TY_FUNC], all));
    this.signatures.set(id, all);
    return id;
  }
  /** The function type with another receiver for each signature; any other type unchanged */
  withReceiver(id: number, receiver: number): number {
    const all = this.signatures.get(id);
    return all === undefined || this.tag(id) !== TY_FUNC ? id : this.func(all.map((s) => ({ ...s, receiver })));
  }
  object(members: readonly Member[], calls: readonly Signature[], constructs: readonly Signature[], flags: number, index?: StringIndex): number {
    const words = [TY_OBJECT, constructs.length > 0 ? flags | OBJ_FLAG_HAS_CTORS : flags];
    if (index === undefined) words.push(0);
    else words.push(index.readonly ? 3 : 1, index.value);
    words.push(members.length);
    for (const m of members) words.push(this.seg.str(m.name), m.type, m.flags, m.symbol);
    this.pushSignatures(words, calls);
    if (constructs.length > 0) this.pushSignatures(words, constructs);
    return this.add(words);
  }

  /** `of` is the type whose slot takes the union when it has one: its recursive edges already refer to it. */
  union(members: readonly number[], of?: Type): number {
    let flat: number[] = [], yes = false, no = false;
    for (const m of members) {
      const e = this.entries[m]!;
      if (e[0] === TY_NEVER) continue;
      if (e[0] === TY_UNION) flat.push(...e.slice(2));
      else flat.push(m);
    }
    const isBoolean = (m: number): boolean => { const e = this.entries[m]!; return e[0] === TY_BOOLEAN || e[0] === TY_LIT && e[1] === LIT_BOOLEAN; };
    for (const m of flat) if (isBoolean(m)) {
      const e = this.entries[m]!;
      yes ||= e[0] === TY_BOOLEAN || e[2] === 1;
      no ||= e[0] === TY_BOOLEAN || e[2] === 0;
    }
    if (yes && no) flat = [this.prim(TY_BOOLEAN), ...flat.filter((m) => !isBoolean(m))]; // the checker's boolean is `true | false`
    const set = setOf(flat);
    if (set.length === 0) return this.prim(TY_NEVER);
    if (set.length === 1) return set[0]!;
    const words = [TY_UNION, set.length, ...set], slot = of === undefined ? undefined : this.slots.get(of);
    if (slot === undefined) return this.add(words);
    this.entries[slot.id] = words;
    this.bucket(words).push(slot.id);
    return slot.id;
  }
  intersection(members: readonly number[]): number {
    const set = setOf(members);
    return set.length === 1 ? set[0]! : this.add([TY_INTERSECTION, set.length, ...set]);
  }

  // ---- recursion

  reserve(t: Type): number {
    let slot = this.slots.get(t);
    if (slot === undefined) {
      this.slots.set(t, slot = { id: this.entries.push([]) - 1, mark: this.order.length });
      this.open.add(slot.id);
    }
    return slot.id;
  }
  private take(t: Type): { readonly id: number; readonly mark: number } | undefined {
    const slot = this.slots.get(t);
    if (slot !== undefined) {
      this.slots.delete(t);
      this.open.delete(slot.id);
    }
    return slot;
  }
  /** `t` is mapped to `built`: a slot that was reserved for it takes the words and becomes the type. */
  settle(t: Type, built: number): number {
    const slot = this.take(t);
    if (slot !== undefined && built !== slot.id) this.entries[slot.id] = this.entries[built]!;
    const id = slot?.id ?? built;
    this.memo.set(t, id);
    this.order.push(t);
    return id;
  }
  /** The mapping of `t` failed: nothing that may refer to its slot can be reached again. */
  abandon(t: Type): void {
    const slot = this.take(t);
    if (slot === undefined) return;
    for (const m of this.order.splice(slot.mark)) this.memo.delete(m);
    this.entries[slot.id] = [TY_UNKNOWN];
  }

  // ---- rank 1: a generic signature is the type of a value (a binding, an expression, a member) or the result of a signature, never
  // inside a parameter, an element, a type argument, a bound or the signature of such a result (types.ts checkModelRec).

  isFunc(id: number): boolean { return id > 0 && this.tag(id) === TY_FUNC; }
  /** The generic signature that stands where none may, as text; undefined when there is none. `inside` a signature or another container */
  higherRank(id: number, inside: boolean): string | undefined {
    const bit = inside ? 2 : 1;
    if (((this.checked.get(id) ?? 0) & bit) !== 0 || this.open.has(id)) return undefined;
    const seen = new Set<number>(), bad = this.findRank(id, inside, seen);
    if (bad !== 0) return this.describeGeneric(bad);
    this.checked.set(id, (this.checked.get(id) ?? 0) | bit);
    if (this.open.size === 0) for (const key of seen) this.checked.set(key >> 1, (this.checked.get(key >> 1) ?? 0) | 1 + (key & 1));
    return undefined;
  }
  /** Each entry is walked once inside a container and once outside. */
  private findRank(id: number, inside: boolean, seen: Set<number>): number {
    const key = id * 2 + (inside ? 1 : 0);
    if (id <= 0 || seen.has(key) || ((this.checked.get(id) ?? 0) & (inside ? 2 : 1)) !== 0) return 0;
    const w = this.entries[id]!;
    if (w.length === 0) return 0;
    seen.add(key);
    const first = (ids: readonly number[], within: boolean): number => {
      for (const c of ids) {
        const bad = this.findRank(c, within, seen);
        if (bad !== 0) return bad;
      }
      return 0;
    };
    switch (w[0]) {
      case TY_CLASS: case TY_IFACE: return first(w.slice(3, 3 + w[2]!), true);
      case TY_DELAYED: return first(w.slice(3), inside);
      case TY_ARRAY: return first(w.slice(1, 2), true);
      case TY_TUPLE: return first(w.filter((_, i) => i > 3 && (i - 3) % 3 === 1), true);
      case TY_UNION: return first(w.slice(2), inside);
      case TY_TPARAM: return first(w.slice(4, 6), true);
      case TY_FUNC: return this.rankOfSignatures(id, w, 1, 1, inside, seen);
      case TY_OBJECT: {
        const [at, count] = this.memberRow(w), types: number[] = w[2] !== 0 ? [w[3]!] : [];
        for (let k = 0; k < count; k++) types.push(w[at + 4 * k + 1]!);
        return first(types, inside) || this.rankOfSignatures(id, w, at + 4 * count, (w[1]! & OBJ_FLAG_HAS_CTORS) !== 0 ? 2 : 1, inside, seen);
      }
      default: return 0;
    }
  }
  /** Where the members of an object entry start, and how many there are */
  private memberRow(w: readonly number[]): readonly [number, number] { const at = w[2] === 0 ? 3 : 4; return [at + 1, w[at]!]; }
  /** Calls `visit` with the row of each signature of `lists` lists from `at`: the count of its type parameters is there. */
  private eachSignature(w: readonly number[], at: number, lists: number, visit: (at: number, list: number) => boolean): void {
    for (let list = 0, i = at; list < lists; list++) {
      for (let n = w[i++]!; n > 0; n--) {
        if (visit(i, list)) return;
        i += 1 + 4 * w[i]!;
        i += 1 + 3 * w[i]! + 2;
      }
    }
  }
  private rankOfSignatures(id: number, w: readonly number[], at: number, lists: number, inside: boolean, seen: Set<number>): number {
    let bad = 0, list = -1;
    let results: number[] = [], within: number[] = [];
    // A result may be a generic function itself: its type parameters are instantiated at each call of the returned value.
    const close = (): number => {
      for (const c of within) if ((bad ||= this.findRank(c, true, seen)) !== 0) return bad;
      for (const r of results) if ((bad ||= this.findRank(r, !this.isFunc(r), seen)) !== 0) return bad;
      results = [];
      within = [];
      return 0;
    };
    this.eachSignature(w, at, lists, (from, of) => {
      if (of !== list && close() !== 0) return true;
      list = of;
      let i = from;
      const generic = w[i++]!;
      if (inside && generic > 0) { bad = id; return true; }
      for (let k = 0; k < generic; k++, i += 4) within.push(w[i + 2]!, w[i + 3]!);
      for (let n = w[i++]!; n > 0; n--, i += 3) within.push(w[i + 1]!);
      results.push(w[i]!);
      within.push(w[i + 1]!);
      return false;
    });
    return bad !== 0 ? bad : close();
  }
  private describeGeneric(id: number): string {
    const w = this.entries[id]!, row = w[0] === TY_OBJECT ? this.memberRow(w) : undefined;
    let found = "a generic signature";
    this.eachSignature(w, row === undefined ? 1 : row[0] + 4 * row[1], row !== undefined && (w[1]! & OBJ_FLAG_HAS_CTORS) !== 0 ? 2 : 1, (from, list) => {
      const generic = w[from]!, params = from + 1 + 4 * generic;
      if (generic === 0) return false;
      const names = (at: number, count: number, stride: number): string => Array.from({ length: count }, (_, k) => this.seg.text(w[at + stride * k]!)).join(", ");
      found = `${list === 1 ? "new " : ""}<${names(from + 1, generic, 4)}>(${names(params + 1, w[params]!, 3)}) => …`;
      return true;
    });
    return found;
  }
}
