import { signal, batch, untracked, own, dispatch, tracking, Slot } from './core.js';
import type { EventSource, Signal, Subscription } from './core.js';

function sameValueZero(a: unknown, b: unknown): boolean {
  return a === b || (a !== a && b !== b);
}

function normKey(k: unknown): unknown {
  return k === 0 ? 0 : k;
}

/** Shallow equality for primitives, arrays and plain data records (SameValueZero per element/own key). */
export function shallowEqual<T>(a: T, b: T): boolean {
  if (sameValueZero(a, b)) return true;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false;
  const aArr = Array.isArray(a);
  if (aArr !== Array.isArray(b)) return false;
  if (aArr) {
    const la = a as readonly unknown[], lb = b as readonly unknown[];
    if (la.length !== lb.length) return false;
    for (let i = 0; i < la.length; ++i) if (!sameValueZero(la[i], lb[i])) return false;
    return true;
  }
  if (a instanceof Date || b instanceof Date || a instanceof RegExp || b instanceof RegExp
      || a instanceof Map || b instanceof Map || a instanceof Set || b instanceof Set) {
    return false;
  }
  const ra = a as Record<string, unknown>, rb = b as Record<string, unknown>;
  const keysA = Object.keys(ra), keysB = Object.keys(rb);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; ++i) {
    const k = keysA[i]!;
    if (!Object.hasOwn(rb, k) || !sameValueZero(ra[k], rb[k])) return false;
  }
  return true;
}

export interface ReconcileByOptions<T, S, K = unknown> {
  readonly key: (item: T) => K;
  readonly sourceKey: (source: S) => K;
  readonly create: (source: S) => T;
  readonly update?: (item: T, source: S) => void;
}

/** The tracked read of one key: its slot, made on the first read and dropped with the last reader. */
function slotOf<K, V>(slots: Map<K, Slot<V>>, key: K, read: () => V): Slot<V> {
  let slot = slots.get(key);
  if (slot === undefined) {
    slot = new Slot(read, () => { slots.delete(key); }, () => slotOf(slots, key, read));
    slots.set(key, slot);
  }
  return slot;
}

interface ArrayChange<T> { index: number; removed: readonly T[]; added: readonly T[] }
export interface SetChange<T> { removed: readonly T[]; added: readonly T[] }
export interface MapChange<K, V> { removed: readonly [K, V][]; added: readonly [K, V][] }
class Listener<S, C> implements Subscription, EventSource {
  active = true;
  lastEpoch = 0;
  reruns = 0;
  constructor(readonly fn: (self: S, change?: C) => void, readonly remove: () => void) {}
  unsubscribe(): void { if (this.active) { this.active = false; this.remove(); } }
  [Symbol.dispose](): void { this.unsubscribe(); }
}
class Changes<S, C> {
  private listeners: Listener<S, C>[] = [];
  subscribe(self: S, fn: (self: S, change?: C) => void): Subscription {
    const listener = new Listener(fn, () => {
      this.listeners.splice(this.listeners.indexOf(listener), 1);
      release();
    });
    this.listeners.push(listener);
    const release = own(() => listener.unsubscribe());
    try { untracked(() => fn(self)); }
    catch (error) { listener.unsubscribe(); throw error; }
    return listener;
  }
  emit(self: S, change: C): void {
    for (const listener of this.listeners) {
      dispatch(() => { if (listener.active) listener.fn(self, change); }, listener);
    }
  }
}
/** Deterministic work counter for scaling tests: array elements a TrackedArray mutation copied or moved. */
export class ArrayWork { copied = 0 }
export const arrayWork = new ArrayWork();
function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; ++i) if (a[i] !== b[i]) return false;
  return true;
}
function sameRange<T>(items: readonly T[], index: number, count: number, added: readonly T[]): boolean {
  if (count !== added.length) return false;
  for (let k = 0; k < count; ++k) if (items[index + k] !== added[k]) return false;
  return true;
}
/** `items.splice(index, count, ...added)` in place without spreading `added`: moves only the tail after the range. */
function replaceRange<T>(items: T[], index: number, count: number, added: readonly T[]): void {
  const length = items.length, tail = index + count, delta = added.length - count;
  if (delta > 0) {
    for (let k = 0; k < delta; ++k) items.push(added[0]!);
    for (let i = length - 1; i >= tail; --i) items[i + delta] = items[i]!;
  } else if (delta < 0) {
    for (let i = tail; i < length; ++i) items[i + delta] = items[i]!;
    for (let k = delta; k < 0; ++k) items.pop();
  }
  for (let k = 0; k < added.length; ++k) items[index + k] = added[k]!;
  arrayWork.copied += (delta === 0 ? 0 : length - tail) + added.length;
}
function integer(value: number): number { return Number.isNaN(value) ? 0 : Math.trunc(value); }
function startIndex(index: number, length: number): number {
  const n = integer(index);
  return n < 0 ? Math.max(0, length + n) : Math.min(n, length);
}
export class TrackedArray<T> implements Iterable<T> {
  private items: T[];
  private readonly slots = new Map<number, Slot<T | undefined>>();
  private readonly count: Signal<number>;
  private readonly structure = signal(0);
  private revision = 0;
  private readonly changes = new Changes<TrackedArray<T>, ArrayChange<T>>();
  constructor(items?: Iterable<T>) {
    this.items = items === undefined ? [] : Array.from(items);
    this.count = signal(this.items.length);
  }
  get version(): number { return this.revision; }
  get length(): number { return this.count.value; }
  at(index: number): T | undefined {
    let i = integer(index);
    if (i < 0) i += this.length;
    return tracking() ? slotOf(this.slots, i, () => this.items[i]).value : this.items[i];
  }
  private scan(): T[] { this.structure.value; return this.items; }
  /** Publishes a change already applied to the backing array, which keeps its identity: existing iterators remain live. */
  private commit(change: ArrayChange<T>): void {
    ++this.revision;
    const items = this.items;
    for (const [i, slot] of this.slots) slot.value = items[i];
    this.count.value = items.length;
    this.structure.value = this.structure.peek() + 1;
    this.changes.emit(this, change);
  }
  /** `splice` with a resolved start and the added items in an array this class owns (never spread again). */
  private edit(start: number, deleteCount: number | undefined, added: T[]): T[] {
    return batch(() => {
      const items = this.items, index = startIndex(start, items.length);
      const count = deleteCount === undefined ? items.length - index : Math.min(Math.max(integer(deleteCount), 0), items.length - index);
      const removed = items.slice(index, index + count);
      arrayWork.copied += count;
      if (sameRange(items, index, count, added)) return removed;
      replaceRange(items, index, count, added);
      arrayWork.copied += count;
      this.commit({ index, removed: removed.slice(), added });
      return removed;
    });
  }
  set(index: number, value: T): void {
    if (!Number.isInteger(index) || index < 0 || index > this.items.length) throw new RangeError('Invalid tracked array index');
    this.edit(index, index === this.items.length ? 0 : 1, [value]);
  }
  push(...items: T[]): number { this.edit(this.items.length, 0, items); return this.items.length; }
  pop(): T | undefined { return this.edit(Math.max(0, this.items.length - 1), 1, [])[0]; }
  shift(): T | undefined { return this.edit(0, 1, [])[0]; }
  unshift(...items: T[]): number { this.edit(0, 0, items); return this.items.length; }
  splice(start: number): T[];
  splice(start: number, deleteCount: number | undefined, ...items: T[]): T[];
  splice(start: number, ...args: unknown[]): T[] {
    if (args.length === 0) return this.edit(start, undefined, []);
    const items: T[] = [];
    for (let i = 1; i < args.length; ++i) items.push(args[i] as T);
    return this.edit(start, (args[0] as number | undefined) ?? 0, items);
  }
  /** Same-length reorders and fills: computed on a copy (a throwing comparator leaves the array untouched), then swapped in. */
  private replacement(fn: (next: T[]) => void): this {
    return batch(() => {
      const items = this.items, next = items.slice();
      fn(next);
      arrayWork.copied += items.length;
      if (sameItems(items, next)) return this;
      // After the swap `next` holds the old contents: it is the change's `removed`.
      for (let i = 0; i < items.length; ++i) { const old = items[i]!; items[i] = next[i]!; next[i] = old; }
      arrayWork.copied += 3 * items.length;
      this.commit({ index: 0, removed: next, added: items.slice() });
      return this;
    });
  }
  sort(compareFn?: (a: T, b: T) => number): this { return this.replacement(next => { next.sort(compareFn); }); }
  reverse(): this { return this.replacement(next => { next.reverse(); }); }
  fill(value: T, start?: number, end?: number): this { return this.replacement(next => { next.fill(value, start, end); }); }
  clear(): void { this.splice(0); }
  replace(items: Iterable<T>): void {
    batch(() => {
      const next = Array.from(items), current = this.items;
      arrayWork.copied += next.length;
      if (sameItems(current, next)) return;
      const removed = current.slice();
      replaceRange(current, 0, current.length, next);
      arrayWork.copied += removed.length;
      this.commit({ index: 0, removed, added: next });
    });
  }
  private applyResolved(resolved: T[]): this {
    const current = this.items, oldLen = current.length, newLen = resolved.length;
    const minLen = oldLen < newLen ? oldLen : newLen;
    let start = 0;
    while (start < minLen && current[start] === resolved[start]) ++start;
    if (start === oldLen && start === newLen) return this;
    let suffix = 0;
    const rem = minLen - start;
    while (suffix < rem && current[oldLen - 1 - suffix] === resolved[newLen - 1 - suffix]) ++suffix;
    this.edit(start, oldLen - start - suffix, resolved.slice(start, newLen - suffix));
    return this;
  }
  /** Keyed reconciliation for immutable snapshots: keeps existing object references when equal and emits minimal range splices. */
  reconcile(items: Iterable<T>, key: (item: T) => unknown, equals: (a: T, b: T) => boolean = shallowEqual): this {
    return batch(() => {
      const buckets = new Map<unknown, { list: T[]; pos: number }>();
      for (let i = 0; i < this.items.length; ++i) {
        const old = this.items[i]!;
        const k = normKey(key(old));
        const bucket = buckets.get(k);
        if (bucket !== undefined) bucket.list.push(old);
        else buckets.set(k, { list: [old], pos: 0 });
      }
      const resolved: T[] = [];
      for (const next of items) {
        const bucket = buckets.get(normKey(key(next)));
        const old = bucket !== undefined && bucket.pos < bucket.list.length ? bucket.list[bucket.pos++] : undefined;
        resolved.push(old !== undefined && (old === next || equals(old, next)) ? old : next);
      }
      return this.applyResolved(resolved);
    });
  }
  /** Keyed projection from external DTO snapshots into stable `@tracked` model instances, updating surviving instances in place. */
  reconcileBy<S, K = unknown>(sources: Iterable<S>, options: ReconcileByOptions<T, S, K>): this {
    return batch(() => {
      const buckets = new Map<unknown, { list: T[]; pos: number }>();
      for (let i = 0; i < this.items.length; ++i) {
        const old = this.items[i]!;
        const k = normKey(options.key(old));
        const bucket = buckets.get(k);
        if (bucket !== undefined) bucket.list.push(old);
        else buckets.set(k, { list: [old], pos: 0 });
      }
      const resolved: T[] = [];
      for (const src of sources) {
        const bucket = buckets.get(normKey(options.sourceKey(src)));
        const existing = bucket !== undefined && bucket.pos < bucket.list.length ? bucket.list[bucket.pos++] : undefined;
        if (existing !== undefined) {
          options.update?.(existing, src);
          resolved.push(existing);
        } else {
          resolved.push(options.create(src));
        }
      }
      return this.applyResolved(resolved);
    });
  }
  [Symbol.iterator](): ArrayIterator<T> { return this.values(); }
  values(): ArrayIterator<T> { return this.scan().values(); }
  keys(): ArrayIterator<number> { return this.scan().keys(); }
  entries(): ArrayIterator<[number, T]> { return this.scan().entries(); }
  indexOf(value: T, fromIndex?: number): number { return this.scan().indexOf(value, fromIndex); }
  includes(value: T, fromIndex?: number): boolean { return this.scan().includes(value, fromIndex); }
  find<S extends T>(fn: (value: T, index: number, array: TrackedArray<T>) => value is S, thisArg?: unknown): S | undefined;
  find(fn: (value: T, index: number, array: TrackedArray<T>) => unknown, thisArg?: unknown): T | undefined;
  find(fn: (value: T, index: number, array: TrackedArray<T>) => unknown, thisArg?: unknown): T | undefined { return this.scan().find((v, i) => fn.call(thisArg, v, i, this)); }
  findIndex(fn: (value: T, index: number, array: TrackedArray<T>) => unknown, thisArg?: unknown): number { return this.scan().findIndex((v, i) => fn.call(thisArg, v, i, this)); }
  findLast<S extends T>(fn: (value: T, index: number, array: TrackedArray<T>) => value is S, thisArg?: unknown): S | undefined;
  findLast(fn: (value: T, index: number, array: TrackedArray<T>) => unknown, thisArg?: unknown): T | undefined;
  findLast(fn: (value: T, index: number, array: TrackedArray<T>) => unknown, thisArg?: unknown): T | undefined { return this.scan().findLast((v, i) => fn.call(thisArg, v, i, this)); }
  some(fn: (value: T, index: number, array: TrackedArray<T>) => unknown, thisArg?: unknown): boolean { return this.scan().some((v, i) => fn.call(thisArg, v, i, this)); }
  every(fn: (value: T, index: number, array: TrackedArray<T>) => unknown, thisArg?: unknown): boolean { return this.scan().every((v, i) => fn.call(thisArg, v, i, this)); }
  forEach(fn: (value: T, index: number, array: TrackedArray<T>) => void, thisArg?: unknown): void { this.scan().forEach((v, i) => fn.call(thisArg, v, i, this)); }
  map<U>(fn: (value: T, index: number, array: TrackedArray<T>) => U, thisArg?: unknown): U[] { return this.scan().map((v, i) => fn.call(thisArg, v, i, this)); }
  filter<S extends T>(fn: (value: T, index: number, array: TrackedArray<T>) => value is S, thisArg?: unknown): S[];
  filter(fn: (value: T, index: number, array: TrackedArray<T>) => unknown, thisArg?: unknown): T[];
  filter(fn: (value: T, index: number, array: TrackedArray<T>) => unknown, thisArg?: unknown): T[] { return this.scan().filter((v, i) => fn.call(thisArg, v, i, this)); }
  reduce(fn: (previous: T, value: T, index: number, array: TrackedArray<T>) => T): T;
  reduce<U>(fn: (previous: U, value: T, index: number, array: TrackedArray<T>) => U, initial: U): U;
  reduce<U>(fn: (previous: U, value: T, index: number, array: TrackedArray<T>) => U, ...initial: [U?]): U {
    const items = this.scan();
    if (initial.length > 0) return items.reduce((a, v, i) => fn(a, v, i, this), initial[0] as U);
    return items.reduce((a, v, i) => fn(a as unknown as U, v, i, this) as unknown as T) as unknown as U;
  }
  slice(start?: number, end?: number): T[] { return this.scan().slice(start, end); }
  join(separator?: string): string { return this.scan().join(separator); }
  toSorted(compareFn?: (a: T, b: T) => number): T[] { return this.toArray().sort(compareFn); }
  toReversed(): T[] { return this.toArray().reverse(); }
  toArray(): T[] { return this.scan().slice(); }
  toJSON(): T[] { return this.toArray(); }
  subscribe(fn: (self: TrackedArray<T>, change?: ArrayChange<T>) => void): Subscription { return this.changes.subscribe(this, fn); }
}
export class TrackedMap<K, V> {
  readonly [Symbol.toStringTag] = 'Map';
  private readonly items: Map<K, V>;
  private readonly valuesByKey = new Map<K, Slot<V | undefined>>();
  private readonly presence = new Map<K, Slot<boolean>>();
  private readonly count: Signal<number>;
  private readonly structure = signal(0);
  private readonly changes = new Changes<TrackedMap<K, V>, MapChange<K, V>>();
  constructor(entries?: Iterable<readonly [K, V]>) { this.items = new Map(entries); this.count = signal(this.items.size); }
  get size(): number { return this.count.value; }
  get(key: K): V | undefined {
    return tracking() ? slotOf(this.valuesByKey, key, () => this.items.get(key)).value : this.items.get(key);
  }
  has(key: K): boolean {
    return tracking() ? slotOf(this.presence, key, () => this.items.has(key)).value : this.items.has(key);
  }
  private notify(key: K): void {
    const value = this.valuesByKey.get(key);
    if (value !== undefined) value.value = this.items.get(key);
    const present = this.presence.get(key);
    if (present !== undefined) present.value = this.items.has(key);
  }
  private emit(change: MapChange<K, V>): void {
    this.count.value = this.items.size;
    this.structure.value = this.structure.peek() + 1;
    this.changes.emit(this, change);
  }
  set(key: K, value: V): this {
    return batch(() => {
      const had = this.items.has(key);
      const old = this.items.get(key);
      if (had && old === value) return this;
      // Native Map canonicalizes -0 keys to +0.
      this.items.set(key, value);
      const canonical = (key === 0 ? 0 : key) as K;
      this.notify(key);
      this.emit({ removed: had ? [[canonical, old as V]] : [], added: [[canonical, value]] });
      return this;
    });
  }
  delete(key: K): boolean {
    return batch(() => {
      if (!this.items.has(key)) return false;
      const old = this.items.get(key) as V;
      this.items.delete(key);
      this.notify(key);
      this.emit({ removed: [[(key === 0 ? 0 : key) as K, old]], added: [] });
      return true;
    });
  }
  clear(): void {
    batch(() => {
      if (this.items.size === 0) return;
      const removed = Array.from(this.items.entries());
      this.items.clear();
      for (const [key] of removed) this.notify(key);
      this.emit({ removed, added: [] });
    });
  }
  private scan(): Map<K, V> { this.structure.value; return this.items; }
  entries(): MapIterator<[K, V]> { return this.scan().entries(); }
  keys(): MapIterator<K> { return this.scan().keys(); }
  values(): MapIterator<V> { return this.scan().values(); }
  [Symbol.iterator](): MapIterator<[K, V]> { return this.entries(); }
  forEach(fn: (value: V, key: K, map: TrackedMap<K, V>) => void, thisArg?: unknown): void {
    this.scan().forEach((value, key) => fn.call(thisArg, value, key, this));
  }
  subscribe(fn: (self: TrackedMap<K, V>, change?: MapChange<K, V>) => void): Subscription { return this.changes.subscribe(this, fn); }
}
export class TrackedSet<T> {
  readonly [Symbol.toStringTag] = 'Set';
  private readonly items: Set<T>;
  private readonly presence = new Map<T, Slot<boolean>>();
  private readonly count: Signal<number>;
  private readonly structure = signal(0);
  private readonly changes = new Changes<TrackedSet<T>, SetChange<T>>();
  constructor(values?: Iterable<T>) { this.items = new Set(values); this.count = signal(this.items.size); }
  get size(): number { return this.count.value; }
  has(value: T): boolean {
    return tracking() ? slotOf(this.presence, value, () => this.items.has(value)).value : this.items.has(value);
  }
  private notify(value: T): void {
    const cell = this.presence.get(value);
    if (cell !== undefined) cell.value = this.items.has(value);
  }
  private emit(change: SetChange<T>): void {
    this.count.value = this.items.size;
    this.structure.value = this.structure.peek() + 1;
    this.changes.emit(this, change);
  }
  add(value: T): this {
    return batch(() => {
      if (this.items.has(value)) return this;
      this.items.add(value);
      this.notify(value);
      this.emit({ removed: [], added: [(value === 0 ? 0 : value) as T] });
      return this;
    });
  }
  delete(value: T): boolean {
    return batch(() => {
      if (!this.items.delete(value)) return false;
      this.notify(value);
      this.emit({ removed: [(value === 0 ? 0 : value) as T], added: [] });
      return true;
    });
  }
  clear(): void {
    batch(() => {
      if (this.items.size === 0) return;
      const removed = Array.from(this.items);
      this.items.clear();
      for (const value of removed) this.notify(value);
      this.emit({ removed, added: [] });
    });
  }
  private scan(): Set<T> { this.structure.value; return this.items; }
  entries(): SetIterator<[T, T]> { return this.scan().entries(); }
  keys(): SetIterator<T> { return this.scan().keys(); }
  values(): SetIterator<T> { return this.scan().values(); }
  [Symbol.iterator](): SetIterator<T> { return this.values(); }
  forEach(fn: (value: T, key: T, set: TrackedSet<T>) => void, thisArg?: unknown): void {
    this.scan().forEach(value => fn.call(thisArg, value, value, this));
  }
  subscribe(fn: (self: TrackedSet<T>, change?: SetChange<T>) => void): Subscription { return this.changes.subscribe(this, fn); }
}
export interface ReadonlyTrackedArray<T> extends Iterable<T> {
  readonly version?: number;
  readonly length: number;
  at(index: number): T | undefined;
  values(): ArrayIterator<T>;
  keys(): ArrayIterator<number>;
  entries(): ArrayIterator<[number, T]>;
  indexOf(value: T, fromIndex?: number): number;
  includes(value: T, fromIndex?: number): boolean;
  find<S extends T>(fn: (value: T, index: number, array: ReadonlyTrackedArray<T>) => value is S, thisArg?: unknown): S | undefined;
  find(fn: (value: T, index: number, array: ReadonlyTrackedArray<T>) => unknown, thisArg?: unknown): T | undefined;
  findIndex(fn: (value: T, index: number, array: ReadonlyTrackedArray<T>) => unknown, thisArg?: unknown): number;
  findLast<S extends T>(fn: (value: T, index: number, array: ReadonlyTrackedArray<T>) => value is S, thisArg?: unknown): S | undefined;
  findLast(fn: (value: T, index: number, array: ReadonlyTrackedArray<T>) => unknown, thisArg?: unknown): T | undefined;
  some(fn: (value: T, index: number, array: ReadonlyTrackedArray<T>) => unknown, thisArg?: unknown): boolean;
  every(fn: (value: T, index: number, array: ReadonlyTrackedArray<T>) => unknown, thisArg?: unknown): boolean;
  forEach(fn: (value: T, index: number, array: ReadonlyTrackedArray<T>) => void, thisArg?: unknown): void;
  map<U>(fn: (value: T, index: number, array: ReadonlyTrackedArray<T>) => U, thisArg?: unknown): U[];
  filter<S extends T>(fn: (value: T, index: number, array: ReadonlyTrackedArray<T>) => value is S, thisArg?: unknown): S[];
  filter(fn: (value: T, index: number, array: ReadonlyTrackedArray<T>) => unknown, thisArg?: unknown): T[];
  reduce(fn: (previous: T, value: T, index: number, array: ReadonlyTrackedArray<T>) => T): T;
  reduce<U>(fn: (previous: U, value: T, index: number, array: ReadonlyTrackedArray<T>) => U, initial: U): U;
  slice(start?: number, end?: number): T[];
  join(separator?: string): string;
  toSorted(compareFn?: (a: T, b: T) => number): T[];
  toReversed(): T[];
  toArray(): T[];
  toJSON(): T[];
  subscribe(fn: (self: ReadonlyTrackedArray<T>, change?: ArrayChange<T>) => void): Subscription;
}
export interface ReadonlyTrackedMap<K, V> extends ReadonlyMap<K, V> {
  subscribe(fn: (self: ReadonlyTrackedMap<K, V>, change?: MapChange<K, V>) => void): Subscription;
}
export interface ReadonlyTrackedSet<T> extends ReadonlySet<T> {
  subscribe(fn: (self: ReadonlyTrackedSet<T>, change?: SetChange<T>) => void): Subscription;
}
