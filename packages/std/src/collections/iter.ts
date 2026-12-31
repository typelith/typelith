import { arr, bytes, is, str, internal } from "lith:internal:core";
import { tableStep, tableCursor, tableNextKey, tableNextValue } from "lith:internal:runtime";
import type { Bytes, Table, TableCursor } from "lith:internal:runtime";
// The iteration protocol (ECMAScript §7.4) and generator objects (§27.5).
//
// The frontend lowers every iteration over a value that is not statically an array or a
// string (for...of, spread, array destructuring, yield*, Array.from) to
//
//   const it = __rt_iterOpen(x);          // GetIterator
//   while (__rt_iterStep(it)) { use it.value }   // IteratorStep + IteratorValue
//   __rt_iterClose(it)                    // IteratorClose on an abrupt exit (break / return / throw)
//
// One class, __Iter, is both that iteration state and the iterator object that
// map.keys() / set.values() / arr.entries() ... return to user code: its `next()` and
// `[Symbol.iterator]()` (the method "@@iterator", see below) make it a proper iterator.
// Arrays, strings, generators, Map / Set tables and __Iter objects are stepped directly
// (no result objects); any other object is iterated through its own "@@iterator" method
// and the `next` / `return` / `throw` methods of the iterator it returns, read through
// structural views (core's dispatch tables resolve them for class instances and object
// literals alike).
//
// Well-known symbol: a member declared as `[Symbol.iterator]` is named "@@iterator" in the IR
// (frontend memberName), so user classes, object literals and the runtime classes below all
// expose it under that name.
//
// Generators: the compiler turns `function*` into a resume closure step(gen, mode, value) whose own
// environment slots are the generator frame (the same state machine as async functions) and the
// function itself into `return __rt_genStart(step)`. mode: 0 next(value), 1 throw(value), 2 return(value).

import { RangeError, TypeError } from "../values/errors.js";
import { __toIntegerOrInfinity } from "../numbers/numconv.js";
import { __isPrimitive, __rt_truthy, __toNumber, __rt_toString, __textEncoderString } from "../values/core.js";
import { Map, Set, __isMap, __isSet } from "./collections.js";
import { __arrayLikeToArray } from "./array.js";
import { SHOWN_ENTRIES, SHOWN_FIELDS, SHOWN_LIST, __PlatformObject, __Shown } from "../values/platform.js";

// ---- iterator results ---------------------------------------------------------------------

export type __IterResult = { value: unknown; done: boolean };

function iterResult(value: unknown, done: boolean): __IterResult {
  return { value: value, done: done };
}

// ---- Iterator helpers (ECMA-262 §27.1) ----------------------------------------------------

const DROP = 0;
const TAKE = 1;
const MAP = 2;
const FILTER = 3;
const FLAT_MAP = 4;
const SOME = 5;
const EVERY = 6;
const FIND = 7;
const FOR_EACH = 8;

type Callback = (value: unknown, index: number) => unknown;
type Reducer = (accumulator: unknown, value: unknown, index: number) => unknown;

// Validation precedes GetIteratorDirect, even on failure: look up return, never next.
function invalid(receiver: unknown, error: unknown): never {
  try { returnIterator(receiver); }
  catch (e) { /* The validation error wins. */ }
  throw error;
}

function callbackSource(receiver: unknown, fn: unknown): __Iter {
  if (!is.function(fn)) invalid(receiver, new TypeError("Iterator callback is not callable"));
  return __iterFromObject(receiver);
}

function limited(receiver: unknown, kind: number, limit: unknown): IteratorHelper {
  let n = 0;
  try { n = __toNumber(limit); }
  catch (e) { invalid(receiver, e); }
  // The finite upper bound is required by the pinned test262 revision.
  if (n !== n || (n > Number.MAX_SAFE_INTEGER && n !== Infinity)) invalid(receiver, new RangeError("Invalid iterator limit"));
  n = __toIntegerOrInfinity(n);
  if (n < 0) invalid(receiver, new RangeError("Invalid iterator limit"));
  return new IteratorHelper(__iterFromObject(receiver), kind, undefined, n);
}

function closeOnThrow(it: __Iter, error: unknown): never {
  __iterCloseQuiet(it);
  throw error;
}

function consume(receiver: unknown, fn: unknown, kind: number): unknown {
  const it = callbackSource(receiver, fn);
  let i = 0;
  while (__iterStep(it)) {
    const value = it.value;
    let result: unknown;
    try { result = (fn as Callback)(value, i++); }
    catch (e) { closeOnThrow(it, e); }
    if (kind === FOR_EACH) continue;
    const matched = __rt_truthy(result);
    if (kind === EVERY ? !matched : matched) {
      __iterClose(it);
      return kind === FIND ? value : kind === SOME;
    }
  }
  return kind === EVERY ? true : kind === SOME ? false : undefined;
}

export class __IteratorBase extends __PlatformObject {
  get "@@toStringTag"(): string { return "Iterator"; }
  /** An iterator that tells nothing about where it stands; those that do override this. */
  @internal override __shown(): __Shown { return plainIterator(this["@@toStringTag"]); }
  drop(count: unknown): IteratorHelper { return limited(this, DROP, count); }
  take(limit: unknown): IteratorHelper { return limited(this, TAKE, limit); }
  map(fn: unknown): IteratorHelper { return new IteratorHelper(callbackSource(this, fn), MAP, fn, 0); }
  filter(fn: unknown): IteratorHelper { return new IteratorHelper(callbackSource(this, fn), FILTER, fn, 0); }
  flatMap(fn: unknown): IteratorHelper { return new IteratorHelper(callbackSource(this, fn), FLAT_MAP, fn, 0); }
  some(fn: unknown): boolean { return consume(this, fn, SOME) as boolean; }
  every(fn: unknown): boolean { return consume(this, fn, EVERY) as boolean; }
  find(fn: unknown): unknown { return consume(this, fn, FIND); }
  forEach(fn: unknown): void { consume(this, fn, FOR_EACH); }
  toArray(): unknown[] {
    const it = __iterFromObject(this);
    const result = arr.alloc(0);
    while (__iterStep(it)) arr.push(result, it.value);
    return result;
  }
  reduce(fn: unknown, ...initial: unknown[]): unknown {
    const it = callbackSource(this, fn);
    let i = 0;
    let accumulator: unknown;
    if (initial.length !== 0) accumulator = initial[0];
    else {
      if (!__iterStep(it)) throw new TypeError("Reduce of empty iterator with no initial value");
      accumulator = it.value;
      i = 1;
    }
    while (__iterStep(it)) {
      try { accumulator = (fn as Reducer)(accumulator, it.value, i++); }
      catch (e) { closeOnThrow(it, e); }
    }
    return accumulator;
  }
}

// ---- generators -----------------------------------------------------------------------------

const GS_START = 0;
const GS_YIELD = 1;
const GS_RUNNING = 2;
const GS_DONE = 3;

@internal
export class __Generator extends __IteratorBase {
  // The lowered body: a closure whose own environment slots are the generator frame.
  readonly step: (co: __Generator, mode: number, value: unknown) => void;
  state: number;
  // the value of the last yield, or the return value once done
  value: unknown;
  // `yield*` over a user iterator: the inner IteratorResult object, handed to the caller of
  // next() / throw() / return() as is (§27.5.3.7 GeneratorYield(innerResult)); null otherwise
  inner: unknown;

  constructor(step: (co: __Generator, mode: number, value: unknown) => void) {
    super();
    this.step = step;
    this.state = GS_START;
    this.value = undefined;
    this.inner = null;
  }

  next(v?: unknown): __IterResult {
    return genResult(this, __genRun(this, 0, v));
  }

  return(v?: unknown): __IterResult {
    return genResult(this, __genRun(this, 2, v));
  }

  throw(e?: unknown): __IterResult {
    return genResult(this, __genRun(this, 1, e));
  }

  "@@iterator"(): __Generator {
    return this;
  }
  override get "@@toStringTag"(): string { return "Generator"; }
}

function genResult(g: __Generator, yielded: boolean): __IterResult {
  const r = g.inner;
  if (yielded && r !== null) {
    g.inner = null;
    return r as __IterResult;
  }
  return iterResult(g.value, !yielded);
}

// Resumes a generator (GeneratorResume / GeneratorResumeAbrupt). Returns true when it
// yielded, false when it completed; the yielded / returned value is in g.value, or, forwarded by yield* from a user
// iterator, in the result object g.inner. A throw
// out of the generator body propagates (the generator is then completed).
function __genRun(g: __Generator, mode: number, v: unknown): boolean {
  const s = g.state;
  if (s === GS_RUNNING) throw new TypeError("Generator is already running");
  if (s === GS_START && mode !== 0) g.state = GS_DONE;
  if (g.state === GS_DONE) {
    if (mode === 1) throw v;
    g.value = mode === 2 ? v : undefined;
    return false;
  }
  g.state = GS_RUNNING;
  g.inner = null;
  g.step(g, mode, v);
  return g.state === GS_YIELD;
}

export function __rt_genStart(step: (co: __Generator, mode: number, value: unknown) => void): __Generator {
  return new __Generator(step);
}

// `yield v`: the step function saves its state and returns right after this call.
export function __rt_genYield(co: __Generator, v: unknown): void {
  co.state = GS_YIELD;
  co.value = v;
}

export function __rt_genReturn(co: __Generator, v: unknown): void {
  co.state = GS_DONE;
  co.value = v;
}

// An exception escaped the generator body: the generator is completed and the exception
// propagates to the caller of next() / throw() / return().
export function __rt_genThrow(co: __Generator, e: unknown): void {
  co.state = GS_DONE;
  co.value = undefined;
  throw e;
}

// One step of `yield* it` with the resumption (mode, v) the delegating generator received.
// 0: the inner iterator is done, the value of the yield* expression is it.value.
// 1: the inner iterator yielded it.value; the generator yields the same value.
// 2: the delegating generator must return it.value (it was resumed with return()).
export function __rt_genDelegate(co: __Generator, it: __Iter, mode: number, v: unknown): number {
  let more = false;
  if (mode === 0) {
    more = __iterResume(it, 0, v, true, true, undefined, true);
  } else if (mode === 1) {
    const method = __iterMethod(it, 1);
    if (it.kind !== IK_GEN && method === undefined) {
      __iterClose(it);
      throw new TypeError("The iterator does not provide a 'throw' method");
    }
    more = __iterResume(it, 1, v, true, true, method, true);
  } else {
    const method = __iterMethod(it, 2);
    if (it.kind !== IK_GEN && method === undefined) {
      it.value = v;
      return 2;
    }
    more = __iterResume(it, 2, v, true, true, method, true);
    if (!more) return 2;
  }
  if (!more) return 0;
  co.state = GS_YIELD;
  co.value = it.value;
  co.inner = it.result;
  return 1;
}

// ---- the iteration state / built-in iterator object ---------------------------------------

const IK_DONE = 0;
const IK_ARRAY_VALUES = 1;
const IK_ARRAY_KEYS = 2;
const IK_ARRAY_ENTRIES = 3;
const IK_STRING = 4;
const IK_GEN = 5;
const IK_TABLE_KEYS = 6;
const IK_TABLE_VALUES = 7;
const IK_TABLE_ENTRIES = 8;
const IK_SET_ENTRIES = 9;
const IK_SET_VALUES = 10;
const IK_OBJ = 11;

// Structural views used to call the protocol methods of arbitrary iterables / iterators.
type __IterableView = { "@@iterator": unknown };
type __NextView = { next: unknown };
type __ReturnView = { return: unknown };
type __ThrowView = { throw: unknown };
type __ResultView = { done: unknown; value: unknown };

@internal
export class __Iter extends __IteratorBase {
  kind: number;
  arr: unknown[] | null;
  str: string;
  gen: __Generator | null;
  table: Table | null;
  // IK_TABLE_* / IK_SET_*: the scalar cursor holds no references to entries
  state: TableCursor | null;
  obj: unknown;
  nextMethod: unknown;
  i: number;
  value: unknown;
  // the last IteratorResult object of a user iterator (IK_OBJ, or one a generator forwards from its yield*)
  result: unknown;

  constructor(kind: number) {
    super();
    this.kind = kind;
    // Only array-kind constructors assign arr before publishing the iterator.
    // Map/Set/string/generator/object iterators never read it.
    this.arr = null;
    this.str = "";
    this.gen = null;
    this.table = null;
    this.state = null;
    this.obj = undefined;
    this.nextMethod = undefined;
    this.i = 0;
    this.value = undefined;
    this.result = null;
  }

  next(...args: unknown[]): __IterResult {
    const v = args.length === 0 ? undefined : args[0];
    if (__iterResume(this, 0, v, args.length !== 0, true, undefined, false)) return iterResult(this.value, false);
    return iterResult(this.kind === IK_DONE ? this.value : undefined, true);
  }

  "@@iterator"(): __Iter {
    return this;
  }
  override get "@@toStringTag"(): string {
    const k = this.kind === IK_DONE ? this.i : this.kind;
    return k === IK_STRING ? "String Iterator" : k < IK_STRING ? "Array Iterator" : k === IK_SET_ENTRIES || k === IK_SET_VALUES ? "Set Iterator" : "Map Iterator";
  }
  @internal override __shown(): __Shown {
    const k = this.kind === IK_DONE ? this.i : this.kind;
    const plain = super.__shown();
    if (k <= IK_STRING) return plain;
    const entries = k === IK_TABLE_ENTRIES || k === IK_SET_ENTRIES, tag = this["@@toStringTag"];
    let parts: unknown[] = [];
    if (this.kind !== IK_DONE) {
      // what is still to come, by a cursor of its own at the same place
      const rest = tableCursor();
      bytes.copy(rest as unknown as Bytes, 0, this.state as unknown as Bytes, 0, bytes.len(rest as unknown as Bytes));
      parts = tableParts(this.table!, rest, Infinity, k !== IK_TABLE_VALUES, k === IK_TABLE_VALUES || k === IK_TABLE_ENTRIES, k === IK_SET_ENTRIES);
    }
    return new __Shown(entries ? SHOWN_ENTRIES : SHOWN_LIST, parts, entries ? k === IK_SET_ENTRIES ? "[Set Entries]" : "[Map Entries]" : str.concat(str.concat("[", tag), "]"), str.concat(str.concat("[", plain.name), "]"));
  }
}

// Web pair iterators re-read the current list at each step and have no return() on early exit.
export class __PairIterator<T> extends __IteratorBase {
  #index = 0;
  #list: () => string[][];
  #select: (pair: string[]) => T;
  #tag: string;
  #told: boolean;
  /** `tag` is what the iterator is called: that of a URLSearchParams tells what is still to come. */
  constructor(list: () => string[][], select: (pair: string[]) => T, tag: string, told: boolean) {
    super();
    this.#tag = tag;
    this.#told = told;
    this.#list = list;
    this.#select = select;
  }
  next(): { value: T | undefined; done: boolean } {
    const list = this.#list();
    if (this.#index >= list.length) return { value: undefined, done: true };
    return { value: this.#select(list[this.#index++]!), done: false };
  }
  "@@iterator"(): __PairIterator<T> { return this; }
  override get "@@toStringTag"(): string { return this.#tag; }
  @internal override __shown(): __Shown {
    if (!this.#told) return super.__shown();
    return new __Shown(SHOWN_LIST, this.#list().slice(this.#index).map(this.#select), this.#tag, "[Object]", "", false);
  }
}

export function plainIterator(tag: string): __Shown {
  return new __Shown(SHOWN_FIELDS, [], str.concat(str.concat("Object [", tag), "]"));
}

/** What is in a table from `cursor` on, at most `limit` entries, for console.log. `twice`: the entries of a set are pairs of its values. */
export function tableParts(table: Table, cursor: TableCursor, limit: number, keys: boolean, values: boolean, twice = false): unknown[] {
  const parts = arr.alloc(0);
  for (let i = 0; i < limit && tableStep(table, cursor); i++) {
    if (keys) arr.push(parts, tableNextKey(table, cursor));
    if (twice) arr.push(parts, tableNextKey(table, cursor));
    if (values) arr.push(parts, tableNextValue(table, cursor));
  }
  return parts;
}

function tableIter(t: Table, kind: number): __Iter {
  const it = new __Iter(kind);
  it.table = t;
  it.state = tableCursor();
  return it;
}

export function __mapIter(m: Map<unknown, unknown>, kind: number): __Iter {
  return tableIter(m.table, kind === 0 ? IK_TABLE_KEYS : kind === 1 ? IK_TABLE_VALUES : IK_TABLE_ENTRIES);
}

export function __setIter(s: Set<unknown>, entries: boolean): __Iter {
  return tableIter(s.table, entries ? IK_SET_ENTRIES : IK_SET_VALUES);
}

// Generic: the caller passes its array with its own type (no implicit mutable widening); the iterator only reads it
export function __arrayIter<T>(a: T[], kind: number): __Iter {
  const it = new __Iter(kind === 0 ? IK_ARRAY_VALUES : kind === 1 ? IK_ARRAY_KEYS : IK_ARRAY_ENTRIES);
  it.arr = a as unknown[];
  return it;
}

function finish(it: __Iter): void {
  it.table = null;
  it.state = null;
  if (it.kind !== IK_DONE) it.i = it.kind; // what it was: its tag stays
  it.kind = IK_DONE;
  it.value = undefined;
}

function describe(x: unknown): string {
  if (is.string(x)) return str.concat(str.concat("\"", x as string), "\"");
  if (__isPrimitive(x)) return __rt_toString(x);
  if (is.function(x)) return "function";
  return "object";
}

// GetIterator(x, sync)
export function __rt_iterOpen(x: unknown): __Iter {
  if (is.array(x)) return __arrayIter(x as unknown[], 0);
  if (is.string(x)) return String$iterator(x as string);
  if (x instanceof __Iter) return x;
  if (x instanceof __Generator) {
    const it = new __Iter(IK_GEN);
    it.gen = x;
    return it;
  }
  if (__isMap(x)) return x["@@iterator"]();
  if (__isSet(x)) return x["@@iterator"]();
  if (__isPrimitive(x) || is.function(x)) throw new TypeError(str.concat(describe(x), " is not iterable"));
  const f = (x as __IterableView)["@@iterator"];
  if (!is.function(f)) throw new TypeError(str.concat(describe(x), " is not iterable"));
  const o = (f as (this: unknown) => unknown).call(x);
  if (o instanceof __Iter) return o;
  if (o instanceof __Generator) {
    const it = new __Iter(IK_GEN);
    it.gen = o;
    return it;
  }
  if (__isPrimitive(o)) throw new TypeError(str.concat(str.concat("Result of the Symbol.iterator method is not an object (", describe(o)), ")"));
  const it = new __Iter(IK_OBJ);
  it.obj = o;
  // GetIterator caches the raw next method; callability is checked only on use.
  it.nextMethod = (o as __NextView).next;
  return it;
}

// An iterator object returned by a method other than @@iterator (GetIteratorFromMethod, e.g.
// a set-like's keys()): used as the iterator itself, without looking for @@iterator.
export function __iterFromObject(o: unknown): __Iter {
  if (o instanceof __Iter) return o;
  if (o instanceof __Generator) {
    const it = new __Iter(IK_GEN);
    it.gen = o;
    return it;
  }
  if (__isPrimitive(o)) throw new TypeError(str.concat(describe(o), " is not an object"));
  const it = new __Iter(IK_OBJ);
  it.obj = o;
  // GetIterator caches the raw next method; callability is checked only on use.
  it.nextMethod = (o as __NextView).next;
  return it;
}

// IteratorStep: true and it.value set when there is a next value, false when exhausted.
export function __iterStep(it: __Iter, readValue: boolean = true): boolean {
  const k = it.kind;
  if (k === IK_ARRAY_VALUES) {
    const i = it.i;
    const arr_ = it.arr!;
    if (i >= arr.len(arr_)) {
      finish(it);
      return false;
    }
    it.value = arr.get(arr_, i);
    it.i = i + 1;
    return true;
  }
  return __iterResume(it, 0, undefined, false, false, undefined, false, readValue);
}

// GetMethod for abrupt delegation: absent and non-callable are distinct, and getters
// must run once per resumption (unlike the next method cached in the iterator record).
function __iterMethod(it: __Iter, mode: number): unknown {
  if (it.kind !== IK_OBJ) return undefined;
  const f = mode === 1 ? (it.obj as __ThrowView).throw : (it.obj as __ReturnView).return;
  if (f === undefined || f === null) return undefined;
  if (!is.function(f)) throw new TypeError("Iterator method is not callable");
  return f;
}

function checkResult(r: unknown): void {
  if (__isPrimitive(r)) throw new TypeError(str.concat(str.concat("Iterator result ", describe(r)), " is not an object"));
}

// IteratorComplete and IteratorValue of a result object.
function takeResult(it: __Iter, r: unknown, readDoneValue: boolean, forwardResult: boolean, readValue: boolean): boolean {
  it.result = r;
  if ((r as __ResultView).done) {
    finish(it);
    if (readDoneValue) it.value = (r as __ResultView).value;
    return false;
  }
  // yield* forwards the original yielded result without consuming its value getter.
  it.value = forwardResult || !readValue ? undefined : (r as __ResultView).value;
  return true;
}

// Resume next (mode 0), throw (1), or return (2). Ordinary IteratorStep has no
// argument and skips done.value; yield* supplies a value and consumes completion
// values, but forwards yielded result objects without reading their value.
function __iterResume(it: __Iter, mode: number, v: unknown, hasValue: boolean, readDoneValue: boolean, method: unknown, forwardResult: boolean, readValue: boolean = true): boolean {
  const k = it.kind;
  // Map / Set iterators first: built-in, no protocol methods, the hottest non-array kind.
  if (k >= IK_TABLE_KEYS && k <= IK_SET_VALUES) {
    const st = it.state!;
    const table = it.table!;
    if (!tableStep(table, st)) { finish(it); return false; }
    if (k === IK_TABLE_VALUES) it.value = tableNextValue(table, st);
    else {
      const key = tableNextKey(table, st);
      it.value = k === IK_TABLE_KEYS || k === IK_SET_VALUES ? key : [key, k === IK_SET_ENTRIES ? key : tableNextValue(table, st)];
    }
    return true;
  }
  if (k === IK_GEN) {
    const g = it.gen!;
    if (__genRun(g, mode, v)) {
      const r = g.inner;
      if (r !== null) {
        g.inner = null;
        return takeResult(it, r, readDoneValue, forwardResult, readValue);
      }
      it.result = null;
      it.value = g.value;
      return true;
    }
    const rv = g.value;
    finish(it);
    if (readDoneValue) it.value = rv;
    return false;
  }
  if (k === IK_OBJ) {
    const o = it.obj;
    const f = mode === 0 ? it.nextMethod : method;
    if (!is.function(f)) throw new TypeError("Iterator method is not callable");
    const r = hasValue
      ? (f as (this: unknown, v: unknown) => unknown).call(o, v)
      : (f as (this: unknown) => unknown).call(o);
    checkResult(r);
    return takeResult(it, r, readDoneValue, forwardResult, readValue);
  }
  if (k === IK_ARRAY_VALUES || k === IK_ARRAY_KEYS || k === IK_ARRAY_ENTRIES) {
    const i = it.i;
    const arr_ = it.arr!;
    if (i >= arr.len(arr_)) {
      finish(it);
      return false;
    }
    it.i = i + 1;
    if (k === IK_ARRAY_VALUES) {
      it.value = arr.get(arr_, i);
    } else if (k === IK_ARRAY_KEYS) {
      it.value = i;
    } else {
      const e = arr.alloc(2);
      arr.set(e, 0, i);
      arr.set(e, 1, arr.get(arr_, i));
      it.value = e;
    }
    return true;
  }
  if (k === IK_STRING) {
    const s = it.str;
    const i = it.i;
    const n = str.len(s);
    if (i >= n) {
      finish(it);
      return false;
    }
    let w = 1;
    const c = str.code(s, i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < n) {
      const d = str.code(s, i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) w = 2;
    }
    it.value = str.slice(s, i, i + w);
    it.i = i + w;
    return true;
  }
  return false;
}

// Async-from-Sync iterators (§27.1.5, packages/std/src/async/async-iter.ts): IteratorNext of the sync
// iterator, reading both `done` and `value` of the result (the value also when done). True when
// not done; the value is in it.value either way.
export function __iterNextFull(it: __Iter, hasValue: boolean, v: unknown): boolean {
  return __iterResume(it, 0, v, hasValue, true, undefined, false);
}

// throw (mode 1) / return (mode 2) of the sync iterator behind an Async-from-Sync iterator:
// -1 when the iterator has no such method (GetMethod is undefined; built-in iterators have
// neither), otherwise 1 (not done) or 0 (done), with the result's value in it.value.
export function __iterResumeAbrupt(it: __Iter, mode: number, v: unknown, hasValue: boolean): number {
  const k = it.kind;
  let method: unknown = undefined;
  if (k === IK_OBJ) {
    method = __iterMethod(it, mode);
    if (method === undefined) return -1;
  } else if (k !== IK_GEN) {
    return -1;
  }
  return __iterResume(it, mode, v, hasValue, true, method, false) ? 1 : 0;
}

function returnIterator(o: unknown): void {
  const f = (o as __ReturnView).return;
  if (is.undefined(f) || is.null(f)) return;
  if (!is.function(f)) throw new TypeError("iterator.return is not a function");
  const r = (f as (this: unknown) => unknown).call(o);
  checkResult(r);
}

// IteratorClose after a break / return (errors from return() propagate). A built-in iterator has no return(): the
// record is the program's own iterator then, and goes on where it stopped.
export function __iterClose(it: __Iter): void {
  const k = it.kind;
  if (k === IK_GEN) {
    const g = it.gen!;
    finish(it);
    __genRun(g, 2, undefined);
    return;
  }
  if (k === IK_OBJ) {
    const o = it.obj;
    finish(it);
    returnIterator(o);
  }
}

// IteratorClose after a throw: errors from return() are dropped (the original exception wins).
export function __iterCloseQuiet(it: __Iter): void {
  try {
    __iterClose(it);
  } catch (e) {
    // ignored
  }
}

// [...x]
export function __rt_iterToArray(x: unknown): unknown[] {
  if (is.array(x)) {
    const a = x as unknown[];
    const n = arr.len(a);
    const r = arr.alloc(n);
    arr.copy(r, 0, a, 0, n);
    return r;
  }
  const it = __rt_iterOpen(x);
  const r = arr.alloc(0);
  let n = 0;
  while (__iterStep(it)) {
    arr.push(r, it.value);
    n++;
  }
  return r;
}

// Array.from(items, mapFn?, thisArg?): iterables, or array-likes (`length` and own index
// keys, packages/std/src/collections/array.ts).
export function ArrayCtor$from(x: unknown, f?: (this: unknown, v: unknown, i: number) => unknown, thisArg?: unknown): unknown[] {
  if (is.null(x) || is.undefined(x)) {
    throw new TypeError(str.concat(is.null(x) ? "object null" : "undefined", " is not iterable (cannot read property Symbol(Symbol.iterator))"));
  }
  // ToObject of a number / boolean / bigint: no iterator, no `length`
  if (is.number(x) || is.boolean(x) || is.bigint(x)) return arr.alloc(0);
  if (!is.array(x) && !is.string(x) && !(x instanceof __Iter) && !(x instanceof __Generator) && !(x instanceof Map) &&
    !(x instanceof Set) && !__isPrimitive(x) && !is.function(x) && !is.function((x as __IterableView)["@@iterator"])) {
    const items = __arrayLikeToArray(x, (x as { length: unknown }).length);
    if (f === undefined) return items;
    const len = arr.len(items);
    for (let i = 0; i < len; i++) arr.set(items, i, f.call(thisArg, arr.get(items, i), i));
    return items;
  }
  const r = arr.alloc(0);
  let n = 0;
  const it = __rt_iterOpen(x);
  while (__iterStep(it)) {
    let v = it.value;
    if (f !== undefined) {
      try {
        v = f.call(thisArg, v, n);
      } catch (e) {
        __iterCloseQuiet(it);
        throw e;
      }
    }
    arr.push(r, v);
    n++;
  }
  return r;
}

export function Array$keys<T>(self: T[]): __Iter {
  return __arrayIter(self, 1);
}

export function Array$values<T>(self: T[]): __Iter {
  return __arrayIter(self, 0);
}

export function String$iterator(self: string): __Iter {
  const it = new __Iter(IK_STRING);
  it.str = self;
  return it;
}

export function Array$entries<T>(self: T[]): __Iter {
  return __arrayIter(self, 2);
}

export {
  ArrayCtor$from as __lib_Array$from,
  Array$values as __lib_Array$prototype$$iterator,
  Array$entries as __lib_Array$prototype$entries,
  Array$keys as __lib_Array$prototype$keys,
  Array$values as __lib_Array$prototype$values,
  String$iterator as __lib_String$prototype$$iterator,
};

// Language items of a for-of whose static type does not fix the iterator (the compiler's t4-loops desugarForOfProtocol):
// GetIterator is __rt_iterOpen above; IteratorStep (the value in it.value) and IteratorClose on an early exit.
export { __iterStep as __rt_iterStep, __iterClose as __rt_iterClose, __iterCloseQuiet as __rt_iterCloseQuiet };

// GetIteratorFlattenable: strings are accepted by from but not by flatMap.
// Read the iterator method only once and preserve identity for built-ins.
function flattenable(x: unknown, strings: boolean): unknown {
  if (is.string(x) && strings) return String$iterator(x as string);
  if (__isPrimitive(x)) throw new TypeError("Expected an iterator or iterable");
  if (is.array(x) || __isMap(x) || __isSet(x)) return __rt_iterOpen(x);
  const method = (x as __IterableView)["@@iterator"];
  if (method === undefined || method === null) return x;
  if (!is.function(method)) throw new TypeError("Iterator method is not callable");
  const result = (method as (this: unknown) => unknown).call(x);
  if (__isPrimitive(result)) throw new TypeError("Invalid iterator");
  return result;
}

// WrapForValidIterator forwards the raw result, including getters, without
// inspecting done or value. Only next is cached, return is read on each call.
@internal
class WrappedIterator extends __IteratorBase {
  readonly source: __Iter;
  constructor(source: __Iter) { super(); this.source = source; }
  "@@iterator"(): WrappedIterator { return this; }
  next(): unknown {
    const f = this.source.nextMethod;
    if (!is.function(f)) throw new TypeError("Iterator method is not callable");
    return (f as (this: unknown) => unknown).call(this.source.obj);
  }
  return(): unknown {
    const f = __iterMethod(this.source, 2);
    if (f === undefined) return iterResult(undefined, true);
    return (f as (this: unknown) => unknown).call(this.source.obj);
  }
}

function iteratorFrom(value: unknown): __IteratorBase {
  const o = flattenable(value, true);
  if (o instanceof __IteratorBase) return o;
  return new WrappedIterator(__iterFromObject(o));
}

export { __IteratorBase as __lib_Iterator, iteratorFrom as __lib_Iterator$from };

@internal
class IteratorHelper extends __IteratorBase {
  readonly source: __Iter;
  readonly kind: number;
  readonly callback: unknown;
  remaining: number;
  #index = 0;
  #inner: __Iter | null = null;
  #running = false;
  #done = false;
  constructor(source: __Iter, kind: number, callback: unknown, remaining: number) {
    super();
    this.source = source;
    this.kind = kind;
    this.callback = callback;
    this.remaining = remaining;
  }
  "@@iterator"(): IteratorHelper { return this; }
  override get "@@toStringTag"(): string { return "Iterator Helper"; }
  return(): __IterResult {
    if (this.#running) throw new TypeError("Iterator helper is already running");
    if (!this.#done) {
      this.#done = true;
      this.#running = true;
      try {
        try { if (this.#inner !== null) __iterClose(this.#inner); }
        catch (e) { closeOnThrow(this.source, e); }
        __iterClose(this.source);
      } finally { this.#running = false; }
    }
    return iterResult(undefined, true);
  }
  next(): __IterResult {
    if (this.#running) throw new TypeError("Iterator helper is already running");
    if (this.#done) return iterResult(undefined, true);
    this.#running = true;
    // Only a yield suspends the helper. Any exception completes it.
    this.#done = true;
    try {
      const source = this.source;
      if (this.kind === TAKE) {
        if (this.remaining === 0) {
          __iterClose(source);
          return iterResult(undefined, true);
        }
        this.remaining--;
      }
      while (this.kind === DROP && this.remaining > 0) {
        if (!__iterStep(source, false)) return iterResult(undefined, true);
        this.remaining--;
      }
      while (true) {
        const inner = this.#inner;
        if (inner !== null) {
          try {
            if (__iterStep(inner)) {
              this.#done = false;
              return iterResult(inner.value, false);
            }
          } catch (e) { closeOnThrow(source, e); }
          this.#inner = null;
        }
        // A throw from the outer next itself must not trigger IteratorClose.
        if (!__iterStep(source)) return iterResult(undefined, true);
        let value = source.value;
        if (this.kind >= MAP) {
          try {
            const fn = this.callback as Callback;
            const result = fn(value, this.#index++);
            if (this.kind === FLAT_MAP) {
              this.#inner = __iterFromObject(flattenable(result, false));
              continue;
            }
            if (this.kind === FILTER && !__rt_truthy(result)) continue;
            if (this.kind === MAP) value = result;
          } catch (e) { closeOnThrow(source, e); }
        }
        this.#done = false;
        return iterResult(value, false);
      }
    } finally { this.#running = false; }
  }
}
