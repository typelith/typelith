// AsyncContext (TC39 proposal: Variable / Snapshot) and the AsyncLocalStorage shell.
//
// The current context is an immutable linked list (__AcFrame: variable → value, next is the outer one) held in the module global __acCurrent of promise.ts (this file has no module
// state and so no module initializer); the empty context is null.
// Variable.run prepends a node, calls, and restores; get returns the first node from the head that belongs to this variable.
//
// Propagation (promise.ts, timers etc.): the current context is recorded at registration, installed before the run and restored after:
//   - then / await: __performThen writes __Job.__qctx when registering the reaction (or coroutine); queueMicrotask and PromiseResolveThenableJob write it when the job is created;
//     __runMicrotasks installs each job's __qctx around it (a coroutine resumes only in JOB_AWAIT, so the coroutine frame does not store the context).
//   - Generators follow Node's ALS: nothing is captured at creation and the body runs in the context of each next(); queued requests of async generators record it at next().

import { internalFields } from "lith:internal:core";
import { __ac_current, __ac_enter, __ac_leave } from "./promise.js";

class __AcFrame {
  key: unknown;
  value: unknown;
  next: __AcFrame | null;
  constructor(key: unknown, value: unknown, next: __AcFrame | null) {
    this.key = key;
    this.value = value;
    this.next = next;
  }
}

function lookup(key: unknown): __AcFrame | null {
  for (let f = __ac_current() as __AcFrame | null; f !== null; f = f.next) if (f.key === key) return f;
  return null;
}

export interface __VariableOptions<T> {
  name?: string;
  defaultValue?: T;
}

@internalFields
export class Variable<T> {
  __name: string;
  __default: T | undefined;
  constructor(options?: __VariableOptions<T>) {
    this.__name = options === undefined || options.name === undefined ? "" : options.name;
    this.__default = options === undefined ? undefined : options.defaultValue;
  }

  get name(): string {
    return this.__name;
  }

  run<R>(value: T, fn: () => R): R {
    const prev = __ac_enter(new __AcFrame(this, value, __ac_current() as __AcFrame | null));
    try {
      return fn();
    } finally {
      __ac_leave(prev);
    }
  }

  get(): T | undefined {
    const f = lookup(this);
    return f === null ? this.__default : f.value as T;
  }
}

@internalFields
export class Snapshot {
  __ctx: __AcFrame | null;
  constructor() {
    this.__ctx = __ac_current() as __AcFrame | null;
  }

  run<R>(fn: () => R): R {
    const prev = __ac_enter(this.__ctx);
    try {
      return fn();
    } finally {
      __ac_leave(prev);
    }
  }

  static wrap<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    const saved = __ac_current();
    return (...args: A): R => {
      const prev = __ac_enter(saved);
      try {
        return fn(...args);
      } finally {
        __ac_leave(prev);
      }
    };
  }
}

// Subset of Node's AsyncLocalStorage (node:async_hooks): run / getStore / exit / snapshot / bind / name; no enterWith / disable.
// It is a global here, no import needed. exit as in Node 26 (AsyncContextFrame): run(undefined, …).
export class AsyncLocalStorage<T> extends Variable<T> {
  constructor(options?: __VariableOptions<T>) {
    super(options);
  }

  getStore(): T | undefined {
    return this.get();
  }

  exit<R>(fn: () => R): R {
    return this.run(undefined as T, fn);
  }

  // The lib type is the generic function value `<R>(fn: () => R) => R` (rank 2, outside the type model); the
  // implementation's result is the same function with R erased.
  static snapshot(): (fn: () => unknown) => unknown {
    const saved = __ac_current();
    return (fn: () => unknown): unknown => {
      const prev = __ac_enter(saved);
      try {
        return fn();
      } finally {
        __ac_leave(prev);
      }
    };
  }

  static bind<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    return Snapshot.wrap(fn);
  }
}

export { Variable as __lib_AsyncContext$Variable, Snapshot as __lib_AsyncContext$Snapshot };

export {
  AsyncLocalStorage as __lib_AsyncLocalStorage,
};
