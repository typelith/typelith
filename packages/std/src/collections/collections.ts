import { internal, const as abi } from "lith:internal:core";
import { arr, is, str } from "lith:internal:core";
import {
  tableNew, tableGet, tableGetOrInsert, tableHas, tableSet, tableDelete, tableClear, tableSize,
  tableCursor, tableStep, tableNextKey, tableNextValue, valueCanonicalKey,
} from "lith:internal:runtime";
import type { Table } from "lith:internal:runtime";
// Map and Set (packages/std/lib.d.ts): insertion-ordered hash tables with SameValueZero keys.
// `size` is computed from the table (an accessor); keys() / values() / entries() and the
// "@@iterator" method ([Symbol.iterator]) return live iterators (packages/std/src/collections/iter.ts).
//
// Live iteration: an iterator holds a tableStep state (lithrt_table_step): the
// Rust cursor (insertion position, physical index, generation). Compaction
// or clear starts a new generation and the cursor translates its position on the next step.
// There is nothing to deregister.
//
// Keys: number and string keys take the key-specialized entries (the same hash and SameValueZero
// as the Value forms; -0 is stored as +0).

import { __sameValueZero } from "../values/equality.js";
import { __isPrimitive, __rt_truthy, __toNumber } from "../values/core.js";
import { __arrayGet, __rt_toString } from "../values/core.js";
import { __describeTyped } from "../values/util.js";
import { __objSet, __rt_getElement, __rt_shadowed } from "../values/object.js";
import { RangeError, TypeError } from "../values/errors.js";
import { __toIntegerOrInfinity } from "../numbers/numconv.js";
import { SHOWN_LIST, SHOWN_PAIRS, __PlatformObject, __Shown } from "../values/platform.js";
import { __Iter, __iterClose, __iterCloseQuiet, __iterFromObject, __rt_iterOpen, __iterStep, __rt_iterToArray, __mapIter, __setIter, tableParts } from "./iter.js";

function openIterable(x: unknown): __Iter {
  if (is.undefined(x) || is.null(x) || is.number(x) || is.boolean(x) || is.bigint(x)) {
    throw new TypeError(str.concat(__describeTyped(x), " is not iterable (cannot read property Symbol(Symbol.iterator))"));
  }
  return __rt_iterOpen(x);
}

// openIterable for the other built-in constructors (new WeakMap / new WeakSet, weak.ts), which
// step the iterator themselves so that they can close it when an element is rejected.
export function __iterOpenBuiltin(x: unknown): __Iter {
  return openIterable(x);
}

// The elements of an iterable as a fresh array (see openIterable for the error).
export function __iterate(x: unknown): unknown[] {
  return __rt_iterToArray(openIterable(x));
}

// What the set methods (union, intersection, ...) need from their argument (ES2025
// GetSetRecord). Set and Map qualify; keys() returns an iterator.
export interface SetLike<T> {
  readonly size: number;
  has(x: T): boolean;
  keys(): unknown;
}

// GetIteratorFromMethod(other, keys): the object keys() returns is the iterator (it needs no
// @@iterator); callers step it with __iterStep and close it when they stop early. `size`, `has` and `keys` are read
// once, in this order, before anything else happens.
class SetRecord<T> {
  readonly size: number;
  #other: SetLike<T>;
  // null: a Set or Map, whose own methods are called
  #has: ((this: unknown, x: T) => unknown) | null = null;
  #keys: ((this: unknown) => unknown) | null = null;
  constructor(other: SetLike<T>) {
    if (__isPrimitive(other)) throw new TypeError(str.concat(__describeTyped(other), " is not an object"));
    this.#other = other;
    const view = other as unknown as { size: unknown; has: unknown; keys: unknown };
    const size = __toNumber(view.size);
    if (size !== size) throw new TypeError("The 'size' property must be a number");
    this.size = __toIntegerOrInfinity(size);
    if (this.size < 0) throw new RangeError(str.concat(__rt_toString(size), " is an invalid size"));
    const has = view.has;
    if (!is.function(has)) throw new TypeError("The 'has' property must be a function");
    const keys = view.keys;
    if (!is.function(keys)) throw new TypeError("The 'keys' property must be a function");
    if ((__isSet(other) || __isMap(other))
        && !__rt_shadowed(other, "has")
        && !__rt_shadowed(other, "keys")
        && has === other.has
        && keys === other.keys) {
      return;
    }
    this.#has = has as (this: unknown, x: T) => unknown;
    this.#keys = keys as (this: unknown) => unknown;
  }
  has(x: T): boolean {
    const f = this.#has;
    return f === null ? this.#other.has(x) : __rt_truthy(f.call(this.#other, x));
  }
  keys(): __Iter {
    const f = this.#keys;
    return __iterFromObject(f === null ? this.#other.keys() : f.call(this.#other));
  }
}

export class Map<K, V> extends __PlatformObject {
  @internal table: Table;
  get "@@toStringTag"(): string { return "Map"; }
  @internal override __shown(limit: number): __Shown { return new __Shown(SHOWN_PAIRS, tableParts(this.table, tableCursor(), limit, true, true), this.size); }

  get size(): number {
    return tableSize(this.table);
  }

  // new Map(entries?): entries is an iterable of [key, value] arrays, or null / undefined. Each entry goes through
  // this.set, so a subclass's override sees it (AddEntriesFromIterable calls the adder); an adder that throws closes the
  // iterator (IfAbruptCloseIterator: an error from return() is dropped) and the error propagates
  constructor(entries?: unknown, keyRep: number = 0, valRep: number = 0) {
    super();
    this.table = tableNew(abi.TABLE_KIND_DEFAULT);
    if (is.undefined(entries) || is.null(entries)) return;
    const it = openIterable(entries);
    while (__iterStep(it)) {
      const e = it.value;
      if (is.array(e)) {
        try { this.set(__arrayGet(e as unknown[], 0) as K, __arrayGet(e as unknown[], 1) as V); } catch (err) { __iterCloseQuiet(it); throw err; }
      } else if (is.number(e) || is.string(e) || is.boolean(e) || is.undefined(e) || is.null(e) || is.bigint(e)) {
        __iterCloseQuiet(it);
        const text = __rt_toString(e);
        throw new TypeError(str.concat(str.concat("Iterator value ", text), " is not an entry object"));
      } else {
        // an entry object that is not an array (`{ 0: k, 1: v }`, a typed array): key = Get(entry, "0"), value = Get(entry, "1"),
        // a getter that throws closes the iterator like the adder does
        try { this.set(__rt_getElement(e, 0) as K, __rt_getElement(e, 1) as V); } catch (err) { __iterCloseQuiet(it); throw err; }
      }
    }
  }

  // The public lib declarations constrain K and V. These erased runtime arguments
  // let monomorphic sends inline without assuming a type for a boxed key.
  get(k: unknown): V | undefined {
    return tableGet(this.table, k) as V | undefined;
  }

  set(k: unknown, v: unknown): Map<K, V> {
    tableSet(this.table, k, v);
    return this;
  }

  has(k: unknown): boolean {
    return tableHas(this.table, k);
  }

  delete(k: unknown): boolean {
    return tableDelete(this.table, k);
  }

  clear(): void {
    tableClear(this.table);
  }

  // ES2026 upsert: the value for k, inserting v first when k is absent
  getOrInsert(k: unknown, v: unknown): V {
    return tableGetOrInsert(this.table, k, v) as V;
  }

  // ES2026 upsert: the value for k, inserting f(k) first when k is absent (f may mutate the
  // map; its result then overwrites whatever it stored under k)
  getOrInsertComputed(k: unknown, f: (k: K) => V): V {
    if (tableHas(this.table, k)) return tableGet(this.table, k) as V;
    const v = f(valueCanonicalKey(k) as K);
    tableSet(this.table, k, v);
    return v;
  }

  forEach(f: (this: unknown, v: V, k: K, m: Map<K, V>) => void, thisArg?: unknown): void {
    const st = tableCursor();
    while (tableStep(this.table, st)) f.call(thisArg, tableNextValue(this.table, st) as V, tableNextKey(this.table, st) as K, this);
  }

  keys(): __Iter {
    return __mapIter(this as Map<unknown, unknown>, 0);
  }

  values(): __Iter {
    return __mapIter(this as Map<unknown, unknown>, 1);
  }

  entries(): __Iter {
    return __mapIter(this as Map<unknown, unknown>, 2);
  }

  "@@iterator"(): __Iter {
    return __mapIter(this as Map<unknown, unknown>, 2);
  }

  // Map.groupBy(items, f): the items grouped by f(item, index), groups in first-seen order
  static groupBy<K, T>(items: unknown, f: (x: T, i: number) => K): Map<K, T[]> {
    const it = openIterable(items);
    const m = new Map<K, T[]>();
    let i = 0;
    while (__iterStep(it)) {
      const v = it.value as T;
      let k: unknown = undefined;
      try {
        k = f(v, i);
      } catch (e) {
        __iterCloseQuiet(it);
        throw e;
      }
      i++;
      let g = m.get(k as K);
      if (g === undefined) {
        g = arr.alloc(0) as T[];
        m.set(k as K, g);
      }
      arr.push(g, v);
    }
    return m;
  }
}

// `x instanceof Map` / `x instanceof Set` as guards. Narrowing an `unknown` by `instanceof` gives the class `any`
// type arguments (`Map<any, any>`), which the subset rejects (TSS1001); the guards narrow to `unknown` ones.
export function __isMap(x: unknown): x is Map<unknown, unknown> {
  return x instanceof Map;
}
export function __isSet(x: unknown): x is Set<unknown> {
  return x instanceof Set;
}

export class Set<T> extends __PlatformObject {
  @internal table: Table;
  get "@@toStringTag"(): string { return "Set"; }
  @internal override __shown(limit: number): __Shown { return new __Shown(SHOWN_LIST, tableParts(this.table, tableCursor(), limit, true, false), this.size); }

  get size(): number {
    return tableSize(this.table);
  }

  // new Set(values?): values is an iterable, or null / undefined; each value goes through this.add (see new Map)
  constructor(values?: unknown, keyRep: number = 0) {
    super();
    this.table = tableNew(abi.TABLE_KIND_SET);
    if (is.undefined(values) || is.null(values)) return;
    const it = openIterable(values);
    while (__iterStep(it)) {
      const x = it.value;
      try { this.add(x as T); } catch (err) { __iterCloseQuiet(it); throw err; }
    }
  }

  add(x: unknown): Set<T> {
    tableSet(this.table, x, undefined);
    return this;
  }

  has(x: unknown): boolean {
    return tableHas(this.table, x);
  }

  delete(x: unknown): boolean {
    return tableDelete(this.table, x);
  }

  clear(): void {
    tableClear(this.table);
  }

  forEach(f: (this: unknown, x: T, x2: T, s: Set<T>) => void, thisArg?: unknown): void {
    const st = tableCursor();
    while (tableStep(this.table, st)) {
      const key = tableNextKey(this.table, st) as T;
      f.call(thisArg, key, key, this);
    }
  }

  values(): __Iter {
    return __setIter(this as Set<unknown>, false);
  }

  keys(): __Iter {
    return __setIter(this as Set<unknown>, false);
  }

  entries(): __Iter {
    return __setIter(this as Set<unknown>, true);
  }

  "@@iterator"(): __Iter {
    return __setIter(this as Set<unknown>, false);
  }

  // ---- ES2025 set methods (other: a Set, a Map or another set-like object) ----------

  private copyKeys<U>(): Set<T | U> {
    const result = new Set<T | U>();
    const cursor = tableCursor();
    while (tableStep(this.table, cursor)) tableSet(result.table, tableNextKey(this.table, cursor), undefined);
    return result;
  }

  union<U>(other: SetLike<U>): Set<T | U> {
    const set = new SetRecord<U>(other);
    const ks = set.keys(); // may change this set, which is copied afterwards
    const r = this.copyKeys<U>();
    while (__iterStep(ks)) tableSet(r.table, ks.value, undefined);
    return r;
  }

  // Every element of the result is an element of this set, so it is a Set<T> (lib: Set<T & U>, an intersection
  // type the type model does not have yet).
  intersection<U>(other: SetLike<U>): Set<T> {
    const set = new SetRecord<U>(other);
    const r = new Set<T>();
    if (this.size <= set.size) {
      // this is walked live: set.has may delete or add elements
      const it = __setIter(this as Set<unknown>, false);
      while (__iterStep(it)) {
        const v = it.value;
        if (set.has(v as U)) tableSet(r.table, v, undefined);
      }
    } else {
      const ks = set.keys();
      while (__iterStep(ks)) {
        const k = ks.value;
        if (tableHas(this.table, k)) tableSet(r.table, k, undefined);
      }
    }
    return r;
  }

  difference<U>(other: SetLike<U>): Set<T> {
    const set = new SetRecord<U>(other);
    // One snapshot: it is the copy of this set's elements, and the list the has() branch walks (the spec
    // walks the copy, so has() deleting from this set does not change what is visited).
    const vs = liveKeys(this.table);
    const r = new Set<T>(vs);
    if (this.size <= set.size) {
      const n = arr.len(vs);
      for (let i = 0; i < n; i++) {
        const v = arr.get(vs, i);
        if (set.has(v as U)) tableDelete(r.table, v);
      }
    } else {
      const ks = set.keys();
      while (__iterStep(ks)) tableDelete(r.table, ks.value);
    }
    return r;
  }

  symmetricDifference<U>(other: SetLike<U>): Set<T | U> {
    const set = new SetRecord<U>(other);
    const ks = set.keys();
    const r = this.copyKeys<U>();
    while (__iterStep(ks)) {
      const k = ks.value;
      if (tableHas(this.table, k)) tableDelete(r.table, k);
      else tableSet(r.table, k, undefined);
    }
    return r;
  }

  isSubsetOf<U>(other: SetLike<U>): boolean {
    const set = new SetRecord<U>(other);
    if (this.size > set.size) return false;
    const it = __setIter(this as Set<unknown>, false);
    while (__iterStep(it)) {
      if (!set.has(it.value as U)) {
        __iterClose(it);
        return false;
      }
    }
    return true;
  }

  isSupersetOf<U>(other: SetLike<U>): boolean {
    const set = new SetRecord<U>(other);
    if (this.size < set.size) return false;
    const ks = set.keys();
    while (__iterStep(ks)) {
      if (!tableHas(this.table, ks.value)) {
        __iterClose(ks);
        return false;
      }
    }
    return true;
  }

  isDisjointFrom<U>(other: SetLike<U>): boolean {
    const set = new SetRecord<U>(other);
    if (this.size <= set.size) {
      const it = __setIter(this as Set<unknown>, false);
      while (__iterStep(it)) {
        if (set.has(it.value as U)) {
          __iterClose(it);
          return false;
        }
      }
    } else {
      const ks = set.keys();
      while (__iterStep(ks)) {
        if (tableHas(this.table, ks.value)) {
          __iterClose(ks);
          return false;
        }
      }
    }
    return true;
  }
}

export function liveKeys(table: Table): unknown[] {
  const st = tableCursor();
  const keys: unknown[] = [];
  while (tableStep(table, st)) keys.push(tableNextKey(table, st));
  return keys;
}

export function liveVals(table: Table): unknown[] {
  const st = tableCursor();
  const vals: unknown[] = [];
  while (tableStep(table, st)) vals.push(tableNextValue(table, st));
  return vals;
}

// Object.groupBy(items, f): the groups of Map.groupBy under their property keys (integer keys come first, as in any object)
// Object.fromEntries: each entry as `new Map(entries)` reads it; a key seen again keeps its place and takes the new value.
export function ObjectCtor$fromEntries<T>(entries: unknown): Record<string, T> {
  const out: Record<string, T> = {};
  const it = openIterable(entries);
  while (__iterStep(it)) {
    const e = it.value;
    try {
      if (__isPrimitive(e)) throw new TypeError(str.concat(str.concat("Iterator value ", __rt_toString(e)), " is not an entry object"));
      const key = __rt_getElement(e, 0);
      const value = __rt_getElement(e, 1);
      __objSet(out, __rt_toString(key), value);
    } catch (err) {
      __iterCloseQuiet(it);
      throw err;
    }
  }
  return out;
}

export function ObjectCtor$groupBy<T>(items: unknown, f: (x: T, i: number) => string | number): Record<string, T[]> {
  const groups = Map.groupBy<string, T>(items, (x, i) => __rt_toString(f(x, i)));
  const out: Record<string, T[]> = {};
  const st = tableCursor();
  while (tableStep(groups.table, st)) __objSet(out, tableNextKey(groups.table, st) as string, tableNextValue(groups.table, st));
  return out;
}

export {
  Map as __lib_Map,
  ObjectCtor$fromEntries as __lib_Object$fromEntries,
  ObjectCtor$groupBy as __lib_Object$groupBy,
  Set as __lib_Set,
};
