import { is, str } from "lith:internal:core";
// Explicit resource management (ES2026 §27.3 DisposableStack, §27.4 AsyncDisposableStack).
//
// A using declaration captures its cleanup method when the resource is acquired.
// The lowering runs the saved callback on scope exit, including abrupt completions.

import { ReferenceError, SuppressedError, TypeError } from "../values/errors.js";
import { __isPrimitive } from "../values/core.js";
import { __rt_toString } from "../values/core.js";
import { Promise as __Promise, resolvePromiseValue, __promiseThen, __rejectPromise, __resolvePromise } from "./promise.js";

type __DisposeView = { [Symbol.dispose]?: unknown };
type __AsyncDisposeView = { [Symbol.asyncDispose]?: unknown };
// Stored callbacks retain the method and its original receiver.
type __Method = () => unknown;

// hint: 0 = sync-dispose, 1 = async-dispose (the values the front end's `using` desugaring passes). Written as literals: this file has no module-level variables
// and so no module initializer (the output of a program that does not use `using` is unchanged).

// GetDisposeMethod(V, hint): take @@asyncDispose first (when async), else @@dispose wrapped in a closure that returns a Promise
function getDisposeMethod(v: unknown, hint: number): __Method {
  if (hint === 1) {
    const am = (v as __AsyncDisposeView)[Symbol.asyncDispose];
    if (am !== undefined && am !== null) {
      if (!is.function(am)) throw new TypeError("Symbol(Symbol.asyncDispose) is not a function");
      return () => (am as (this: unknown) => unknown).call(v);
    }
    const sm = (v as __DisposeView)[Symbol.dispose];
    if (sm === undefined || sm === null || !is.function(sm)) throw new TypeError("Symbol(Symbol.dispose) is not a function");
    const f = sm as (this: unknown) => unknown;
    // §7.5.4 GetDisposeMethod step 1.b: the result of the sync method is dropped and a throw becomes a rejected Promise
    return (): unknown => {
      try {
        f.call(v);
      } catch (e) {
        const rejected = new __Promise<unknown>();
        __rejectPromise(rejected, e);
        return rejected;
      }
      return resolvePromiseValue(undefined);
    };
  }
  const m = (v as __DisposeView)[Symbol.dispose];
  if (m === undefined || m === null || !is.function(m)) throw new TypeError("Symbol(Symbol.dispose) is not a function");
  return () => (m as (this: unknown) => unknown).call(v);
}

// The check of CreateDisposableResource: null / undefined returns undefined (not registered; for `await using` the caller records needsAwait),
// a non-object throws TypeError, and a missing method throws TypeError
export function __rt_disposeMethod(v: unknown, hint: number): unknown {
  if (v === undefined || v === null) return undefined;
  if (__isPrimitive(v)) throw new TypeError("An object is expected with `using` declarations");
  return getDisposeMethod(v, hint);
}

// DisposeResources step 3.e.iii: the new completion when disposal throws d. With an earlier error err it is SuppressedError(d, err)
export function __disposeSuppress(d: unknown, has: boolean, err: unknown): unknown {
  if (!has) return d;
  return new SuppressedError(d, err, "An error was suppressed during disposal");
}

// State machine of AsyncDisposableStack.prototype.disposeAsync: from the top of the stack down, awaiting each asynchronous disposal before the next
class __AsyncDisposal {
  stack: __DisposableResource[];
  i: number;
  cap: __Promise<unknown>;
  has: boolean;
  err: unknown;
  needsAwait: boolean;
  hasAwaited: boolean;
  constructor(stack: __DisposableResource[], cap: __Promise<unknown>) {
    this.stack = stack;
    this.i = stack.length - 1;
    this.cap = cap;
    this.has = false;
    this.err = undefined;
    this.needsAwait = false;
    this.hasAwaited = false;
  }

  step(): void {
    while (this.i >= 0) {
      const r = this.stack[this.i]!;
      this.i--;
      if (r.method === undefined) {
        this.needsAwait = true;
        continue;
      }
      let res: unknown = undefined;
      try {
        res = (r.method as __Method)();
      } catch (d) {
        this.err = __disposeSuppress(d, this.has, this.err);
        this.has = true;
        continue;
      }
      this.hasAwaited = true;
      __promiseThen(resolvePromiseValue(res), (v: unknown): unknown => {
        this.step();
        return undefined;
      }, (d: unknown): unknown => {
        this.err = __disposeSuppress(d, this.has, this.err);
        this.has = true;
        this.step();
        return undefined;
      }, null);
      return;
    }
    if (this.needsAwait && !this.hasAwaited) {
      this.hasAwaited = true;
      __promiseThen(resolvePromiseValue(undefined), (v: unknown): unknown => {
        this.finish();
        return undefined;
      }, null, null);
      return;
    }
    this.finish();
  }

  finish(): void {
    if (this.has) __rejectPromise(this.cap, this.err);
    else __resolvePromise(this.cap, undefined);
  }
}

class __DisposableResource {
  value: unknown;
  method: unknown; // __Method, or undefined (null / undefined registered in an async stack)
  constructor(value: unknown, method: unknown) {
    this.value = value;
    this.method = method;
  }
}

function addResource(stack: __DisposableResource[], v: unknown, hint: number): void {
  if (v === undefined || v === null) {
    if (hint === 1) stack.push(new __DisposableResource(undefined, undefined));
    return;
  }
  if (__isPrimitive(v)) throw new TypeError("An object is expected with `using` declarations");
  stack.push(new __DisposableResource(v, getDisposeMethod(v, hint)));
}

function describeCallee(x: unknown): string {
  if (__isPrimitive(x)) return __rt_toString(x);
  return "object";
}

function requireCallable(f: unknown): void {
  if (!is.function(f)) throw new TypeError(str.concat(describeCallee(f), " is not a function"));
}

export class DisposableStack {
  #disposed: boolean;
  #stack: __DisposableResource[];

  constructor() {
    this.#disposed = false;
    this.#stack = [];
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  #check(method: string): void {
    if (this.#disposed) {
      throw new ReferenceError(str.concat(str.concat("Cannot call DisposableStack.prototype.", method), " on an already-disposed DisposableStack"));
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const stack = this.#stack;
    this.#stack = [];
    let has = false;
    let err: unknown = undefined;
    for (let i = stack.length - 1; i >= 0; i--) {
      const r = stack[i]!;
      try {
        (r.method as __Method)();
      } catch (d) {
        err = __disposeSuppress(d, has, err);
        has = true;
      }
    }
    if (has) throw err;
  }

  use<T>(value: T): T {
    this.#check("use");
    addResource(this.#stack, value as unknown, 0);
    return value;
  }

  adopt<T>(value: T, onDispose: (value: T) => void): T {
    this.#check("adopt");
    requireCallable(onDispose as unknown);
    this.#stack.push(new __DisposableResource(undefined, (): unknown => {
      onDispose(value);
      return undefined;
    }));
    return value;
  }

  defer(onDispose: () => void): void {
    this.#check("defer");
    requireCallable(onDispose as unknown);
    this.#stack.push(new __DisposableResource(undefined, onDispose as unknown));
  }

  move(): DisposableStack {
    this.#check("move");
    const s = new DisposableStack();
    s.#stack = this.#stack;
    this.#stack = [];
    this.#disposed = true;
    return s;
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}

export class AsyncDisposableStack {
  #disposed: boolean;
  #stack: __DisposableResource[];

  constructor() {
    this.#disposed = false;
    this.#stack = [];
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  #check(method: string): void {
    if (this.#disposed) {
      // V8's wording (the second half also says DisposableStack)
      throw new ReferenceError(str.concat(str.concat("Cannot call AsyncDisposableStack.prototype.", method), " on an already-disposed DisposableStack"));
    }
  }

  // DisposeResources (async-dispose): needsAwait / hasAwaited follow the rules of the front end's `await using` desugaring.
  // Each Await is one PerformPromiseThen (__AsyncDisposal), with the same tick count as an async function.
  disposeAsync(): __Promise<unknown> {
    const cap = new __Promise<unknown>();
    if (this.#disposed) {
      __resolvePromise(cap, undefined);
      return cap;
    }
    this.#disposed = true;
    const d = new __AsyncDisposal(this.#stack, cap);
    this.#stack = [];
    d.step();
    return cap;
  }

  use<T>(value: T): T {
    this.#check("use");
    addResource(this.#stack, value as unknown, 1);
    return value;
  }

  adopt<T>(value: T, onDisposeAsync: (value: T) => unknown): T {
    this.#check("adopt");
    requireCallable(onDisposeAsync as unknown);
    this.#stack.push(new __DisposableResource(undefined, (): unknown => onDisposeAsync(value)));
    return value;
  }

  defer(onDisposeAsync: () => unknown): void {
    this.#check("defer");
    requireCallable(onDisposeAsync as unknown);
    this.#stack.push(new __DisposableResource(undefined, onDisposeAsync as unknown));
  }

  move(): AsyncDisposableStack {
    this.#check("move");
    const s = new AsyncDisposableStack();
    s.#stack = this.#stack;
    this.#stack = [];
    this.#disposed = true;
    return s;
  }

  [Symbol.asyncDispose](): __Promise<unknown> {
    return this.disposeAsync();
  }
}

export {
  AsyncDisposableStack as __lib_AsyncDisposableStack,
  DisposableStack as __lib_DisposableStack,
};
