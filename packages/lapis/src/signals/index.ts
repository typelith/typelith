import { computed as computedSync } from './core.js';
import type { ReadonlySignal } from './core.js';
import { asyncComputed } from './async.js';
export { signal, effect, scope, defer, batch, untracked, Scope } from './core.js';
export type { Signal, ReadonlySignal, Effect, Subscription } from './core.js';
export * from './tracked.js';
export { action, Action } from './async.js';
export type { AsyncComputed, Concurrency } from './async.js';
export function computed<T>(fn: (prev: T | undefined) => T, opts?: { equals?: (a: T, b: T) => boolean }): ReadonlySignal<T> {
  return computedSync(fn, opts);
}
// All hosts share the same public callable and async factory.
computed.async = asyncComputed;
