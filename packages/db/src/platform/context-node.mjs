import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * @template T
 * @returns {AsyncLocalStorage<T>}
 */
export function context() {
  return new AsyncLocalStorage();
}
