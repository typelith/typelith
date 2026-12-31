import { arr, internal, is, str } from "lith:internal:core";
import { weakIsKey as isWeakKey, weakHas, weakGet, weakPut as put, weakDelete } from "lith:internal:runtime";
import { TypeError } from "../values/errors.js";
import { __className, __rt_toString } from "../values/core.js";
import { SHOWN_LIST, __PlatformObject, __Shown } from "../values/platform.js";
import { __rt_getElement } from "../values/object.js";
import { __iterOpenBuiltin } from "./collections.js";
import { __iterCloseQuiet, __iterStep } from "./iter.js";

const MAP_KEY_ERROR = "Invalid value used as weak map key";
const SET_VALUE_ERROR = "Invalid value used in weak set";

export class WeakMap<K, V> extends __PlatformObject {
  get "@@toStringTag"(): string { return "WeakMap"; }
  @internal override __shown(): __Shown { return new __Shown(SHOWN_LIST, [], __className(this), undefined, "<items unknown>"); }
  // new WeakMap(entries?): entries is an iterable of [key, value] arrays, or null / undefined.
  // A bad entry or key throws TypeError after closing the iterator (AddEntriesFromIterable).
  constructor(entries?: unknown) {
    super();
    if (is.undefined(entries) || is.null(entries)) return;
    const it = __iterOpenBuiltin(entries);
    while (__iterStep(it)) {
      const e = it.value;
      let k: unknown = undefined;
      let v: unknown = undefined;
      if (is.array(e)) {
        const a = e as unknown[];
        const n = arr.len(a);
        if (n > 0) k = arr.get(a, 0);
        if (n > 1) v = arr.get(a, 1);
      } else if (!isWeakKey(e)) {
        __iterCloseQuiet(it);
        throw new TypeError(str.concat(str.concat("Iterator value ", __rt_toString(e)), " is not an entry object"));
      }
      // through this.set (it rejects a key that cannot be held weakly), so a subclass's override sees the entry; an entry
      // object that is not an array (`{ 0: k, 1: v }`, a typed array) gives Get(entry, "0") / Get(entry, "1"), and a getter
      // that throws closes the iterator like the adder does
      try {
        if (!is.array(e)) {
          k = __rt_getElement(e, 0);
          v = __rt_getElement(e, 1);
        }
        this.set(k as K, v as V);
      } catch (err) { __iterCloseQuiet(it); throw err; }
    }
  }

  get(k: K): V | undefined {
    return weakGet(this, k) as V | undefined;
  }

  set(k: K, v: V): WeakMap<K, V> {
    if (!isWeakKey(k)) throw new TypeError(MAP_KEY_ERROR);
    put(this, k, v);
    return this;
  }

  has(k: K): boolean {
    return weakHas(this, k);
  }

  delete(k: K): boolean {
    return weakDelete(this, k);
  }

  // ES2026 upsert: the value for k, inserting v first when k is absent
  getOrInsert(k: K, v: V): V {
    if (!isWeakKey(k)) throw new TypeError(MAP_KEY_ERROR);
    if (weakHas(this, k)) return weakGet(this, k) as V;
    put(this, k, v);
    return v;
  }

  // ES2026 upsert: the value for k, inserting f(k) first when k is absent (f may mutate the
  // map; its result then overwrites whatever it stored under k)
  getOrInsertComputed(k: K, f: (k: K) => V): V {
    if (!isWeakKey(k)) throw new TypeError(MAP_KEY_ERROR);
    if (!is.function(f)) throw new TypeError("WeakMap.prototype.getOrInsertComputed is not a function");
    if (weakHas(this, k)) return weakGet(this, k) as V;
    const v = f(k);
    put(this, k, v);
    return v;
  }
}

export class WeakSet<T> extends __PlatformObject {
  get "@@toStringTag"(): string { return "WeakSet"; }
  @internal override __shown(): __Shown { return new __Shown(SHOWN_LIST, [], __className(this), undefined, "<items unknown>"); }
  // new WeakSet(values?): values is an iterable, or null / undefined; a value that cannot be
  // held weakly throws TypeError after closing the iterator.
  constructor(values?: unknown) {
    super();
    if (is.undefined(values) || is.null(values)) return;
    const it = __iterOpenBuiltin(values);
    while (__iterStep(it)) {
      const x = it.value;
      try { this.add(x as T); } catch (err) { __iterCloseQuiet(it); throw err; }
    }
  }

  add(x: T): WeakSet<T> {
    if (!isWeakKey(x)) throw new TypeError(SET_VALUE_ERROR);
    put(this, x, true);
    return this;
  }

  has(x: T): boolean {
    return weakHas(this, x);
  }

  delete(x: T): boolean {
    return weakDelete(this, x);
  }
}

export {
  WeakMap as __lib_WeakMap,
  WeakSet as __lib_WeakSet,
};
