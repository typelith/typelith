// Typelith standard library: the part of ECMAScript lib 'es2015.collection' that Typelith supports (adapted from TypeScript's lib.es2015.collection.d.ts, Copyright (c) Microsoft Corporation, Apache-2.0: licenses/typescript.txt).
// Only the API the subset supports; the implementations are in packages/std/src (bound by the frontend's naming convention).
// Every lib file is in every program (the runtime needs them all); a user's 'lib' only decides what user code may see
// (TSS0005).

/// <reference no-default-lib="true"/>

// Read-only views of Map / Set (no writing members): the escape for TSS1035 on mutable generic
// containers, as `readonly T[]` is for arrays. Map / Set satisfy them structurally.
interface ReadonlyMap<K, V> {
  readonly size: number;
  get(k: K): V | undefined;
  has(k: K): boolean;
  forEach(f: (v: V, k: K, m: ReadonlyMap<K, V>) => void, thisArg?: unknown): void;
}

interface ReadonlySet<T> {
  readonly size: number;
  has(x: T): boolean;
  forEach(f: (x: T, x2: T, s: ReadonlySet<T>) => void, thisArg?: unknown): void;
}

// keys() / values() / entries() return live iterators (packages/std/src/collections/iter.ts).
declare class Map<K = unknown, V = unknown> {
  constructor(entries?: Iterable<readonly [K, V]> | null);
  readonly size: number;
  get(k: K): V | undefined;
  set(k: K, v: V): this;
  has(k: K): boolean;
  delete(k: K): boolean;
  clear(): void;
  getOrInsert(k: K, v: V): V;
  getOrInsertComputed(k: K, f: (k: K) => V): V;
  forEach(f: (v: V, k: K, m: Map<K, V>) => void, thisArg?: unknown): void;
  keys(): MapIterator<K>;
  values(): MapIterator<V>;
  entries(): MapIterator<[K, V]>;
  [Symbol.iterator](): MapIterator<[K, V]>;
  static groupBy<K, T>(items: Iterable<T>, f: (x: T, i: number) => K): Map<K, T[]>;
}

declare class Set<T = unknown> {
  constructor(values?: Iterable<T> | null);
  readonly size: number;
  add(x: T): this;
  has(x: T): boolean;
  delete(x: T): boolean;
  clear(): void;
  forEach(f: (x: T, x2: T, s: Set<T>) => void, thisArg?: unknown): void;
  values(): SetIterator<T>;
  keys(): SetIterator<T>;
  entries(): SetIterator<[T, T]>;
  [Symbol.iterator](): SetIterator<T>;
  union<U>(other: ReadonlySetLike<U>): Set<T | U>;
  intersection<U>(other: ReadonlySetLike<U>): Set<T & U>;
  difference<U>(other: ReadonlySetLike<U>): Set<T>;
  symmetricDifference<U>(other: ReadonlySetLike<U>): Set<T | U>;
  isSubsetOf(other: ReadonlySetLike<unknown>): boolean;
  isSupersetOf(other: ReadonlySetLike<unknown>): boolean;
  isDisjointFrom(other: ReadonlySetLike<unknown>): boolean;
}

declare class WeakMap<K extends WeakKey = WeakKey, V = unknown> {
  constructor(entries?: Iterable<readonly [K, V]> | null);
  get(k: K): V | undefined;
  set(k: K, v: V): this;
  has(k: K): boolean;
  delete(k: K): boolean;
  getOrInsert(k: K, v: V): V;
  getOrInsertComputed(k: K, f: (k: K) => V): V;
}

declare class WeakSet<T extends WeakKey = WeakKey> {
  constructor(values?: Iterable<T> | null);
  add(x: T): this;
  has(x: T): boolean;
  delete(x: T): boolean;
}
