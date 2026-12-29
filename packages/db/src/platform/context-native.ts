/** A value that follows the callback given to `run` across its awaits (AsyncLocalStorage is a global in lith). */
export function context<T>(): AsyncLocalStorage<T> {
  return new AsyncLocalStorage<T>();
}
