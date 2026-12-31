import { atCaller, batched as batchedMacro, cached as cachedMacro, tracked as trackedMacro } from '#macros';
import { signal, computed, batch, untracked } from './core.js';
import type { Signal, ReadonlySignal } from './core.js';
import { TrackedArray, TrackedMap, TrackedSet, shallowEqual } from './collections.js';
export type { TrackedArray, ReadonlyTrackedArray, ReadonlyTrackedMap, ReadonlyTrackedSet, ReconcileByOptions } from './collections.js';
export type { TrackedMap, TrackedSet } from './collections.js';

export interface TrackedOptions<V> {
  readonly equals?: ((a: V, b: V) => boolean) | undefined;
}

function validateOptions<V>(value: unknown): TrackedOptions<V> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('tracked/cached options must be an object');
  }
  for (const k of Object.keys(value)) {
    if (k !== 'equals') throw new TypeError('Unknown tracked/cached option: ' + k);
  }
  const eq = (value as TrackedOptions<V>).equals;
  if (eq !== undefined && typeof eq !== 'function') throw new TypeError('equals must be a function');
  return value as TrackedOptions<V>;
}

function applyTracked<This extends object, V>(
  _target: ClassAccessorDecoratorTarget<This, V>,
  context: ClassAccessorDecoratorContext<This, V>,
  options?: TrackedOptions<V>,
): ClassAccessorDecoratorResult<This, V> {
  if (context.kind !== 'accessor') throw new TypeError('tracked requires an accessor');
  const cells = new WeakMap<This, Signal<V>>();
  const eq = options?.equals;
  const opts = eq !== undefined ? { equals: eq } : undefined;
  return {
    init: function(this: This, value: V): V { cells.set(this, signal(value, opts)); return value; },
    get: function(this: This): V { return cells.get(this)!.value; },
    set: function(this: This, value: V): void { cells.get(this)!.value = value; },
  };
}

export function tracked<This extends object, V>(
  target: ClassAccessorDecoratorTarget<This, V>,
  context: ClassAccessorDecoratorContext<This, V>,
): ClassAccessorDecoratorResult<This, V>;
export function tracked<V>(
  options: TrackedOptions<V>,
): <This extends object>(
  target: ClassAccessorDecoratorTarget<This, V>,
  context: ClassAccessorDecoratorContext<This, V>,
) => ClassAccessorDecoratorResult<This, V>;
export function tracked<This extends object, V>(
  targetOrOptions: ClassAccessorDecoratorTarget<This, V> | TrackedOptions<V>,
  context?: ClassAccessorDecoratorContext<This, V>,
): unknown {
  if (atCaller) return trackedMacro(targetOrOptions, context);
  if (context !== undefined) {
    return applyTracked(targetOrOptions as ClassAccessorDecoratorTarget<This, V>, context);
  }
  const opts = validateOptions<V>(targetOrOptions);
  return <T extends object>(
    target: ClassAccessorDecoratorTarget<T, V>,
    ctx: ClassAccessorDecoratorContext<T, V>,
  ): ClassAccessorDecoratorResult<T, V> => applyTracked(target, ctx, opts);
}
tracked.Array = <T>(items?: Iterable<T>): TrackedArray<T> => new TrackedArray(items);
tracked.Map = <K, V>(entries?: Iterable<readonly [K, V]>): TrackedMap<K, V> => new TrackedMap(entries);
tracked.Set = <T>(values?: Iterable<T>): TrackedSet<T> => new TrackedSet(values);
tracked.shallowEqual = shallowEqual;

function applyCached<This extends object, V>(
  getter: (this: This) => V,
  context: ClassGetterDecoratorContext<This, V>,
  options?: TrackedOptions<V>,
): (this: This) => V {
  if (context.kind !== 'getter') throw new TypeError('cached requires a getter');
  const cells = new WeakMap<This, ReadonlySignal<V>>();
  const eq = options?.equals;
  const opts = eq !== undefined ? { equals: eq } : undefined;
  context.addInitializer?.(function(this: This) {
    if (!cells.has(this)) cells.set(this, computed(() => getter.call(this), opts));
  });
  return function(this: This): V {
    let cell = cells.get(this);
    if (cell === undefined) { cell = computed(() => getter.call(this), opts); cells.set(this, cell); }
    return cell.value;
  };
}

export function cached<This extends object, V>(
  getter: (this: This) => V,
  context: ClassGetterDecoratorContext<This, V>,
): (this: This) => V;
export function cached<V>(
  options: TrackedOptions<V>,
): <This extends object>(
  getter: (this: This) => V,
  context: ClassGetterDecoratorContext<This, V>,
) => (this: This) => V;
export function cached<This extends object, V>(
  getterOrOptions: ((this: This) => V) | TrackedOptions<V>,
  context?: ClassGetterDecoratorContext<This, V>,
): unknown {
  if (atCaller) return cachedMacro(getterOrOptions, context);
  if (context !== undefined) {
    return applyCached(getterOrOptions as (this: This) => V, context);
  }
  const opts = validateOptions<V>(getterOrOptions);
  return <T extends object>(
    getter: (this: T) => V,
    ctx: ClassGetterDecoratorContext<T, V>,
  ): (this: T) => V => applyCached(getter, ctx, opts);
}

export function batched<This, Args extends unknown[], Return>(
  method: (this: This, ...args: Args) => Return,
  context: ClassMethodDecoratorContext<This, (this: This, ...args: Args) => Return>,
): (this: This, ...args: Args) => Return {
  if (atCaller) return batchedMacro(method, context) as (this: This, ...args: Args) => Return;
  if (context.kind !== 'method') throw new TypeError('batched requires a method');
  return function(this: This, ...args: Args): Return {
    return batch(() => untracked(() => method.apply(this, args)));
  };
}
