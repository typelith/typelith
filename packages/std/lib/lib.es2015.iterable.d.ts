// Typelith standard library: the part of ECMAScript lib 'es2015.iterable' that Typelith supports (adapted from TypeScript's lib.es2015.iterable.d.ts, Copyright (c) Microsoft Corporation, Apache-2.0: licenses/typescript.txt).
// Only the API the subset supports; the implementations are in packages/std/src (bound by the frontend's naming convention).
// Every lib file is in every program (the runtime needs them all); a user's 'lib' only decides what user code may see
// (TSS0005).

/// <reference no-default-lib="true"/>

// Iteration protocol (packages/std/src/collections/iter.ts). `Symbol.iterator` works only as a member name
// (`[Symbol.iterator]()`, named "@@iterator" in the IR) and as `x[Symbol.iterator]`; `Symbol()` stays forbidden.
interface SymbolConstructor {
  readonly iterator: unique symbol;
}

interface IteratorYieldResult<TYield> { done?: false; value: TYield }

interface IteratorReturnResult<TReturn> { done: true; value: TReturn }

type IteratorResult<T, TReturn = undefined> = IteratorYieldResult<T> | IteratorReturnResult<TReturn>;

interface Iterator<T, TReturn = void, TNext = unknown> {
  next(value?: TNext): IteratorResult<T, TReturn>;
  return?(value?: TReturn): IteratorResult<T, TReturn>;
  throw?(e?: unknown): IteratorResult<T, TReturn>;
}

interface Iterable<T, TReturn = void, TNext = unknown> {
  [Symbol.iterator](): Iterator<T, TReturn, TNext>;
}

interface IterableIterator<T, TReturn = void, TNext = unknown> extends Iterator<T, TReturn, TNext> {
  [Symbol.iterator](): IterableIterator<T, TReturn, TNext>;
}

interface IteratorObject<T, TReturn = unknown, TNext = unknown> extends Iterator<T, TReturn, TNext> {
  [Symbol.iterator](): IteratorObject<T, TReturn, TNext>;
  map<U>(callbackfn: (value: T, index: number) => U): IteratorObject<U, undefined, unknown>;
  filter<S extends T>(predicate: (value: T, index: number) => value is S): IteratorObject<S, undefined, unknown>;
  filter(predicate: (value: T, index: number) => unknown): IteratorObject<T, undefined, unknown>;
  take(limit: number): IteratorObject<T, undefined, unknown>;
  drop(count: number): IteratorObject<T, undefined, unknown>;
  flatMap<U>(callback: (value: T, index: number) => Iterator<U, unknown, undefined> | Iterable<U, unknown, undefined>): IteratorObject<U, undefined, unknown>;
  reduce(callbackfn: (previousValue: T, currentValue: T, currentIndex: number) => T): T;
  reduce(callbackfn: (previousValue: T, currentValue: T, currentIndex: number) => T, initialValue: T): T;
  reduce<U>(callbackfn: (previousValue: U, currentValue: T, currentIndex: number) => U, initialValue: U): U;
  toArray(): T[];
  forEach(callbackfn: (value: T, index: number) => void): void;
  some(predicate: (value: T, index: number) => unknown): boolean;
  every(predicate: (value: T, index: number) => unknown): boolean;
  find<S extends T>(predicate: (value: T, index: number) => value is S): S | undefined;
  find(predicate: (value: T, index: number) => unknown): T | undefined;
}

// The protocol Iterator remains structural. Only built-in iterator objects inherit helpers.
interface IteratorConstructor {
  from<T>(value: Iterator<T, unknown, undefined> | Iterable<T, unknown, undefined>): IteratorObject<T, undefined, unknown>;
}
declare var Iterator: IteratorConstructor;

type BuiltinIteratorReturn = undefined;

interface ArrayIterator<T> extends IteratorObject<T, BuiltinIteratorReturn, unknown> {
  [Symbol.iterator](): ArrayIterator<T>;
}

interface StringIterator<T> extends IteratorObject<T, BuiltinIteratorReturn, unknown> {
  [Symbol.iterator](): StringIterator<T>;
}

interface MapIterator<T> extends IteratorObject<T, BuiltinIteratorReturn, unknown> {
  [Symbol.iterator](): MapIterator<T>;
}

interface SetIterator<T> extends IteratorObject<T, BuiltinIteratorReturn, unknown> {
  [Symbol.iterator](): SetIterator<T>;
}

interface ReadonlyArray<T> {
  [Symbol.iterator](): ArrayIterator<T>;
  keys(): ArrayIterator<number>;
  values(): ArrayIterator<T>;
  entries(): ArrayIterator<[number, T]>;
}

interface Array<T> {
  [Symbol.iterator](): ArrayIterator<T>;
  keys(): ArrayIterator<number>;
  values(): ArrayIterator<T>;
  entries(): ArrayIterator<[number, T]>;
}

interface String {
  [Symbol.iterator](): StringIterator<string>;
}

interface ReadonlyMap<K, V> {
  keys(): MapIterator<K>;
  values(): MapIterator<V>;
  entries(): MapIterator<[K, V]>;
  [Symbol.iterator](): MapIterator<[K, V]>;
}

interface ReadonlySet<T> {
  values(): SetIterator<T>;
  keys(): SetIterator<T>;
  entries(): SetIterator<[T, T]>;
  [Symbol.iterator](): SetIterator<T>;
}

// A callable property matches the runtime's shared identity getter. Keeping this
// scoped avoids changing the existing generic ArrayIterator method-dispatch protocol.
interface TypedArrayIterator<T> extends IteratorObject<T, undefined, unknown> {
  [Symbol.iterator]: () => TypedArrayIterator<T>;
}

// Merge the iterable protocol into the eight numeric classes. Uint8Array
// carries its own codec and receiver-specific result declarations.
interface IterableNumericTypedArray extends NumericTypedArray {
  values(): TypedArrayIterator<number>;
  keys(): TypedArrayIterator<number>;
  entries(): TypedArrayIterator<[number, number]>;
  [Symbol.iterator](): IterableIterator<number, undefined>;
}
interface Int8Array extends IterableNumericTypedArray {}
interface Uint8ClampedArray extends IterableNumericTypedArray {}
interface Int16Array extends IterableNumericTypedArray {}
interface Uint16Array extends IterableNumericTypedArray {}
interface Int32Array extends IterableNumericTypedArray {}
interface Uint32Array extends IterableNumericTypedArray {}
interface Float32Array extends IterableNumericTypedArray {}
interface Float64Array extends IterableNumericTypedArray {}
