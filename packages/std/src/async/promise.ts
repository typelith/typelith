import { is, str, internal, nonEnumerable, ref } from "lith:internal:core";
import { objectGetOwn, errorFramesAwaiting, valueAt } from "lith:internal:runtime";
// Promise, the microtask queue and the async-function driver (ECMAScript §27.2).
//
// The job and reaction structure follows the specification step by step so that the
// number of microtask ticks matches V8 / Node exactly:
//   - PromiseReactionJob for every reaction of a settled promise,
//   - PromiseResolveThenableJob when a promise is resolved with a thenable (native promises
//     included: `resolve(p)` / returning a promise from a `then` callback costs two extra
//     ticks, like in V8),
//   - `await v` = PerformPromiseThen(PromiseResolve(v)) with the async function's
//     continuation as the reaction (one tick for native promises and plain values).
//
// Async functions are lowered by the compiler into a resume closure `step(co, mode, value)` whose own
// environment slots are the coroutine frame; __rt_asyncStart / __rt_asyncAwait / __rt_asyncReturn /
// __rt_asyncThrow below are the only entry points it uses.
//

import { reflect } from "lith:reflect";
import { Error, TypeError, __setAwaitingCallers, type ErrorOptions } from "../values/errors.js";
import { __isPrimitive } from "../values/core.js";
import { __errorMessage } from "../values/core.js";
import { __iterate } from "../collections/collections.js";
import { __Iter, __rt_iterOpen, __iterStep } from "../collections/iter.js";
import { SHOWN_LIST, __PlatformObject, __Shown } from "../values/platform.js";
import { __weakJobEnd } from "../collections/weakref.js";

const P_PENDING = 0;
const P_FULFILLED = 1;
const P_REJECTED = 2;

const JOB_REACTION = 0;
const JOB_THENABLE = 1;
const JOB_CALLBACK = 2;

const JOB_AWAIT = 3;

// Everything that can sit in the microtask queue. The queue and a pending promise's
// reactions are intrusive lists through __qnext: a job is on at most one list at a time, so neither list allocates.
@internal
export class __Job extends __PlatformObject {
  __qkind: number;
  __qnext: __Job | null;
  __qreject: boolean;
  __qarg: unknown;
  // Async context captured when the job was registered.
  __qctx: unknown;
  constructor(kind: number) {
    super();
    this.__qkind = kind;
    this.__qnext = null;
    this.__qreject = false;
    this.__qarg = undefined;
  }

  @internal
  /** What settles when this job is done with what it does now. */
  __result(): Promise<unknown> | null {
    return null;
  }

  @internal
  // The frames of `stack` behind those on the stack, as V8 finds them: a caller is followed while exactly one reaction
  // waits, through `await`, `then` and `Promise.all`.
  __callers(frames: unknown): unknown {
    let p = this.__result();
    // bounded: promises can wait for one another in a ring
    for (let links = 0; links < 64 && p !== null; links++) {
      const r = p.__first;
      if (r === null || r !== p.__last) break;
      if (r.__qkind === JOB_AWAIT) {
        const co = r as __AsyncCo;
        frames = errorFramesAwaiting(frames, co.step, 0);
        p = co.__result();
      } else if (r.__qkind === JOB_REACTION) {
        const reaction = r as __Reaction;
        const all = reaction.__allOf;
        if (all !== null) frames = errorFramesAwaiting(frames, undefined, reaction.__element);
        p = all !== null ? all : reaction.cap;
      } else {
        break;
      }
    }
    return frames;
  }
}

export class __Reaction extends __Job {
  cap: Promise<unknown> | null;
  onFulfilled: ((value: unknown) => unknown) | null;
  onRejected: ((reason: unknown) => unknown) | null;
  @internal
  // For the reaction of `Promise.all` to one of its values: the promise of `all` and the place of the value. The names are
  // private: by a public one (`all`, `index`) reflection would keep whatever a program may look up under it.
  __allOf: Promise<unknown> | null;
  @internal
  __element: number;
  constructor(
    cap: Promise<unknown> | null,
    onFulfilled: ((value: unknown) => unknown) | null,
    onRejected: ((reason: unknown) => unknown) | null,
  ) {
    super(JOB_REACTION);
    this.cap = cap;
    this.onFulfilled = onFulfilled;
    this.onRejected = onRejected;
    this.__allOf = null;
    this.__element = 0;
  }

  @internal
  override __result(): Promise<unknown> | null {
    return this.cap;
  }
}

class __ThenableJob extends __Job {
  promise: Promise<unknown>;
  thenFn: unknown;
  constructor(promise: Promise<unknown>, x: unknown, thenFn: unknown) {
    super(JOB_THENABLE);
    this.promise = promise;
    this.__qarg = x;
    this.thenFn = thenFn;
    // PromiseResolveThenableJob runs in the context of the resolve (as in Node)
    this.__qctx = __ac_current();
  }
}

class __CallbackJob extends __Job {
  cb: () => void;
  constructor(cb: () => void) {
    super(JOB_CALLBACK);
    this.cb = cb;
    // queueMicrotask: the context at the call
    this.__qctx = __ac_current();
  }
}

// The resolve / reject functions handed to an executor share one "already resolved" flag.
export class __Resolvers {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  constructor(resolve: (value: unknown) => void, reject: (reason: unknown) => void) {
    this.resolve = resolve;
    this.reject = reject;
  }
}

// `x instanceof Promise` as a guard: narrowing an `unknown` by `instanceof` gives `Promise<any>`, which the subset
// rejects (TSS1001); the guard narrows to `Promise<unknown>`.
export function __isPromise(x: unknown): x is Promise<unknown> {
  return x instanceof Promise;
}

@internal
export class Promise<T> extends __PlatformObject {
  get "@@toStringTag"(): string { return "Promise"; }
  __state: number;
  __value: unknown;
  // the reactions of a pending promise, in order
  __first: __Job | null;
  __last: __Job | null;
  __handled: boolean;

  constructor(executor?: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) => void) {
    super();
    this.__state = P_PENDING;
    this.__value = undefined;
    this.__first = null;
    this.__last = null;
    this.__handled = false;
    if (executor === undefined) return;
    const r = __makeResolvers(this);
    try {
      executor(r.resolve, r.reject);
    } catch (e) {
      r.reject(e);
    }
  }

  @reflect
  then(
    onFulfilled?: unknown,
    onRejected?: unknown,
  ): Promise<unknown> {
    const cap = new Promise<unknown>();
    // Non-callable handlers are absent reactions, including truthy objects/primitives.
    const fulfilled = is.function(onFulfilled) ? onFulfilled as (value: unknown) => unknown : null;
    const rejected = is.function(onRejected) ? onRejected as (reason: unknown) => unknown : null;
    __performThen(this, new __Reaction(cap, fulfilled, rejected));
    return cap;
  }

  @internal override __shown(): __Shown {
    const pending = this.__state === P_PENDING, rejected = this.__state === P_REJECTED;
    return new __Shown(SHOWN_LIST, pending ? [] : [this.__value], "Promise", undefined, pending ? "<pending>" : rejected ? "<rejected> " : "");
  }

  catch(onRejected?: unknown): Promise<unknown> {
    return this.then(undefined, onRejected);
  }

  finally(onFinally?: unknown): Promise<unknown> {
    if (!is.function(onFinally)) return this.then(undefined, undefined);
    const f = onFinally as () => unknown;
    const thenFinally = (value: unknown): unknown => {
      const p = __promiseResolve(f());
      return p.then((): unknown => value);
    };
    const catchFinally = (reason: unknown): unknown => {
      const p = __promiseResolve(f());
      return p.then((): unknown => {
        throw reason;
      });
    };
    return this.then(thenFinally, catchFinally);
  }

  static resolve(value?: unknown): Promise<unknown> {
    return __promiseResolve(value);
  }

  // Promise.try(f, ...args): preserve the original argument list, including zero
  // arguments and explicit undefined. A callback throw becomes a rejection.
  static try(f: unknown, ...args: unknown[]): Promise<unknown> {
    let v: unknown = undefined;
    try {
      // A non-callable f is an abrupt Call completion: reject with TypeError, never throw.
      if (!is.function(f)) throw new TypeError("Promise.try callback is not a function");
      v = (f as (...args: unknown[]) => unknown)(...args);
    } catch (e) {
      const p = new Promise<unknown>();
      __rejectPromise(p, e);
      return p;
    }
    // Promise.try uses PromiseResolve on a normal completion, preserving the
    // identity (and avoiding assimilation ticks) of an existing native promise.
    return __promiseResolve(v);
  }

  static reject(reason?: unknown): Promise<unknown> {
    const p = new Promise<unknown>();
    __rejectPromise(p, reason);
    return p;
  }

  @reflect
  static withResolvers(): { promise: Promise<unknown>; resolve: (value: unknown) => void; reject: (reason: unknown) => void } {
    const p = new Promise<unknown>();
    const r = __makeResolvers(p);
    return { promise: p, resolve: r.resolve, reject: r.reject };
  }

  static all(values: unknown): Promise<unknown> {
    const c = new __Combination(false);
    return c.end(__promiseEach(values, c.r, (value: unknown, i: number): void => {
      const next = c.add(value);
      next.then((v: unknown): unknown => c.put(i, v), c.r.reject as (reason: unknown) => unknown);
      // the reaction that `then` just added, while it still waits
      const added = next.__last;
      if (added !== null && added.__qkind === JOB_REACTION) {
        const reaction = added as __Reaction;
        reaction.__allOf = c.promise;
        reaction.__element = i;
      }
    }));
  }

  static allSettled(values: unknown): Promise<unknown> {
    const c = new __Combination(false);
    return c.end(__promiseEach(values, c.r, (value: unknown, i: number): void => {
      c.add(value).then(
        (v: unknown): unknown => c.put(i, { status: "fulfilled", value: v }),
        (e: unknown): unknown => c.put(i, { status: "rejected", reason: e }),
      );
    }));
  }

  static race(values: unknown): Promise<unknown> {
    const cap = new Promise<unknown>();
    const r = __makeResolvers(cap);
    __promiseEach(values, r, (value: unknown, i: number): void => {
      __promiseResolve(value).then(r.resolve as (value: unknown) => unknown, r.reject as (reason: unknown) => unknown);
    });
    return cap;
  }

  static any(values: unknown): Promise<unknown> {
    const c = new __Combination(true);
    return c.end(__promiseEach(values, c.r, (value: unknown, i: number): void => {
      c.add(value).then(c.r.resolve as (value: unknown) => unknown, (e: unknown): unknown => c.put(i, e));
    }));
  }
}

export class AggregateError extends Error {
  @nonEnumerable errors: unknown[];
  constructor(errors: unknown, message?: string, options?: ErrorOptions) {
    super(message, options);
    this.errors = __iterate(errors);
  }
}

export class __Counter {
  n: number;
  constructor() {
    this.n = 0;
  }
}

// ---- resolution -------------------------------------------------------------------------

// The iteration of Promise.all / allSettled / race / any (GetIterator, IteratorStep): calls
// f(value, index) for every value of the iterable. An abrupt completion of GetIterator or of a
// step rejects the combined promise instead of throwing (IfAbruptRejectPromise) and returns
// false; the iterator is not closed then, as its [[Done]] is already true.
function __promiseEach(values: unknown, r: __Resolvers, f: (value: unknown, i: number) => void): boolean {
  let it: __Iter | null = null;
  try {
    it = __rt_iterOpen(values);
  } catch (e) {
    r.reject(e);
    return false;
  }
  let i = 0;
  while (true) {
    let more = false;
    try {
      more = __iterStep(it);
    } catch (e) {
      r.reject(e);
      return false;
    }
    if (!more) return true;
    f(it.value, i);
    i++;
  }
}

// The state that all, allSettled and any keep: an entry for every value, and how many are missing. The last one resolves
// the promise with the entries, or rejects it with them for any.
class __Combination {
  readonly promise = new Promise<unknown>();
  readonly r: __Resolvers = __makeResolvers(this.promise);
  readonly #any: boolean;
  readonly #entries: unknown[] = [];
  // one more than the values that wait, until all of them are read
  #missing: number = 1;
  constructor(any: boolean) {
    this.#any = any;
  }

  add(value: unknown): Promise<unknown> {
    this.#entries.push(this); // no program has this object, so it marks an entry that is missing
    this.#missing++;
    return __promiseResolve(value);
  }

  /** Only the first call for `i` counts: a thenable may call back more than once. */
  put(i: number, entry: unknown): undefined {
    if (this.#entries[i] !== this) return undefined;
    this.#entries[i] = entry;
    this.#done();
    return undefined;
  }

  end(read: boolean): Promise<unknown> {
    if (read) this.#done();
    return this.promise;
  }

  #done(): void {
    if (--this.#missing !== 0) return;
    if (this.#any) this.r.reject(new AggregateError(this.#entries, "All promises were rejected"));
    else this.r.resolve(this.#entries);
  }
}

// The resolving functions are anonymous (their `name` is ""), so they are created in argument
// position rather than bound to named constants.
function __makeResolvers(p: Promise<unknown>): __Resolvers {
  const done = new __Counter();
  return new __Resolvers(
    (value: unknown): void => {
      if (done.n !== 0) return;
      done.n = 1;
      __resolvePromise(p, value);
    },
    (reason: unknown): void => {
      if (done.n !== 0) return;
      done.n = 1;
      __rejectPromise(p, reason);
    },
  );
}

// PromiseResolve(%Promise%, x): native promises are returned as they are.
function __promiseResolve(x: unknown): Promise<unknown> {
  if (__isPromise(x)) return x;
  const p = new Promise<unknown>();
  __resolvePromise(p, x);
  return p;
}

// The `then` member of a non-Promise object, or undefined when x is not a thenable.
// This is read through a structural view: core's dispatch yields a function-valued field
// of an object literal / class instance, or the (unbound) closure of a class's `then`
// method, which __runJob calls with `this` = x.
type __ThenView = { then: unknown };

function __thenOf(x: unknown): unknown {
  if (__isPrimitive(x)) return undefined;
  const f = is.array(x) ? objectGetOwn(x, "then") : (x as __ThenView).then;
  return is.function(f) ? f : undefined;
}

// The body of a promise resolve function (§27.2.1.3.2) without the "already resolved" flag.
export function __resolvePromise(p: Promise<unknown>, x: unknown): void {
  if (p.__state !== P_PENDING) return;
  if (__isPromise(x)) {
    if (x === p) {
      __rejectPromise(p, new TypeError("Chaining cycle detected for promise #<Promise>"));
      return;
    }
    // Promise cannot be subclassed, so its then is Promise.prototype.then and needs no Get. The
    // PromiseResolveThenableJob stays (two extra ticks, like V8); it adopts x without a dynamic call.
    __enqueue(new __ThenableJob(p, x, undefined));
    return;
  }
  // Get(then) is synchronous; only the call belongs in the later PromiseResolveThenableJob.
  let thenFn: unknown = undefined;
  try {
    thenFn = __thenOf(x);
  } catch (e) {
    // The resolving function has already claimed its one allowed resolution.
    // Reject directly: throwing would escape Promise.resolve or leave an executor's
    // promise pending when its paired reject is suppressed by alreadyResolved.
    __rejectPromise(p, e);
    return;
  }
  if (thenFn === undefined) {
    __fulfill(p, x);
    return;
  }
  __enqueue(new __ThenableJob(p, x, thenFn));
}

function __fulfill(p: Promise<unknown>, value: unknown): void {
  if (p.__state !== P_PENDING) return;
  const r = p.__first;
  p.__state = P_FULFILLED;
  p.__value = value;
  p.__first = null;
  p.__last = null;
  __enqueueReactions(r, false, value);
}

export function __rejectPromise(p: Promise<unknown>, reason: unknown): void {
  if (p.__state !== P_PENDING) return;
  const r = p.__first;
  p.__state = P_REJECTED;
  p.__value = reason;
  p.__first = null;
  p.__last = null;
  if (!p.__handled) __trackRejection(p);
  __enqueueReactions(r, true, reason);
}

// Internal spec-owned promises (e.g. reader.closed) are handled without adding
// a reaction job. Marking them must not perturb observable microtask order.
export function __markPromiseHandled(p: Promise<unknown>): void {
  if (p.__handled) return;
  if (p.__state === P_REJECTED) __handleRejection(p);
  else p.__handled = true;
}

// PerformPromiseThen with the reaction (a __Reaction, or the coroutine itself for `await`).
function __performThen(p: Promise<unknown>, r: __Job): void {
  // then / await: the context at registration (A creates, B calls then, C resolves → the callback sees B)
  r.__qctx = __ac_current();
  if (p.__state === P_PENDING) {
    const last = p.__last;
    if (last === null) p.__first = r;
    else last.__qnext = r;
    p.__last = r;
  } else if (p.__state === P_FULFILLED) {
    __enqueueReaction(r, false, p.__value);
  } else {
    if (!p.__handled) __handleRejection(p);
    __enqueueReaction(r, true, p.__value);
  }
  p.__handled = true;
}

// ---- async context (packages/std/src/async/asynccontext.ts) ----------------------------------------

// The current async context: an opaque __AcFrame chain (null = empty). It lives here, not in async/asynccontext.ts, so that
// that file has no module state (no module initializer in programs that do not use it).
let __acCurrent: unknown = null;

export function __ac_current(): unknown {
  return __acCurrent;
}

/** Switch to context c; returns the previous one (for __ac_leave). */
export function __ac_enter(c: unknown): unknown {
  const prev = __acCurrent;
  __acCurrent = c;
  return prev;
}

export function __ac_leave(prev: unknown): void {
  __acCurrent = prev;
}

// ---- microtask queue ----------------------------------------------------------------------

let __qfirst: __Job | null = null;
let __qlast: __Job | null = null;

function __enqueue(j: __Job): void {
  const last = __qlast;
  if (last === null) __qfirst = j;
  else last.__qnext = j;
  __qlast = j;
}

function __enqueueReaction(r: __Job, isReject: boolean, arg: unknown): void {
  r.__qreject = isReject;
  r.__qarg = arg;
  __enqueue(r);
}

function __enqueueReactions(first: __Job | null, isReject: boolean, arg: unknown): void {
  let r = first;
  while (r !== null) {
    const next = r.__qnext;
    r.__qnext = null;
    __enqueueReaction(r, isReject, arg);
    r = next;
  }
}

export function __queueMicrotask(cb: () => void): void {
  __enqueue(new __CallbackJob(cb));
}

function __runJob(j: __Job): void {
  const kind = j.__qkind;
  const arg = j.__qarg;
  j.__qarg = undefined;
  if (kind === JOB_AWAIT) {
    (j as __AsyncCo).resume(j.__qreject ? 1 : 0, arg);
  } else if (kind === JOB_REACTION) {
    __runReaction(j as __Reaction, j.__qreject, arg);
  } else if (kind === JOB_THENABLE) {
    const t = j as __ThenableJob;
    const p = t.promise;
    // a native promise: Promise.prototype.then(resolve, reject) with p itself as the capability (V8 does the same)
    if (__isPromise(arg)) {
      __performThen(arg, new __Reaction(p, null, null));
      return;
    }
    const r = __makeResolvers(p);
    try {
      // `then` was read from arg: call it with arg as `this` (a method value is not bound; a method that uses `this`
      // checks its receiver)
      const f = t.thenFn as (this: unknown, resolve: (value: unknown) => void, reject: (reason: unknown) => void) => unknown;
      f.call(arg, r.resolve, r.reject);
    } catch (e) {
      r.reject(e);
    }
  } else {
    const cb = (j as __CallbackJob).cb;
    cb();
  }
}

function __runReaction(r: __Reaction, isReject: boolean, arg: unknown): void {
  const cap = r.cap;
  const h = isReject ? r.onRejected : r.onFulfilled;
  if (h === null) {
    if (cap !== null) {
      if (isReject) __rejectPromise(cap, arg);
      else __resolvePromise(cap, arg);
    }
    return;
  }
  let result: unknown = undefined;
  try {
    result = h(arg);
  } catch (e) {
    if (cap !== null) __rejectPromise(cap, e);
    return;
  }
  if (cap !== null) __resolvePromise(cap, result);
}

// The job that runs, as its address (ref.address), 0 between drains. A module variable: one for each isolate, so a worker
// has its own. The job runner writes it and keeps the job alive; the number does not.
let __running: number = 0;

__setAwaitingCallers((frames) => __running === 0 ? frames : (valueAt(__running) as __Job).__callers(frames));

function __runMicrotasks(): void {
  // a job can drain the queue itself: it is the one that runs again afterwards
  const outer = __running;
  try {
    for (;;) {
      const j = __qfirst;
      if (j === null) return;
      const next = j.__qnext;
      __qfirst = next;
      if (next === null) __qlast = null;
      j.__qnext = null;
      __running = ref.address(j);
      __runJobIn(j);
      // The queue has let go of j, so only this local owns it while `__running` has its address, and without this a local ends at its last use.
      ref.keep(j);
    }
  } finally {
    __running = outer;
  }
}

// Runs a job in the context captured at registration, then restores
function __runJobIn(j: __Job): void {
  const prev = __ac_enter(j.__qctx);
  try {
    __runJob(j);
  } finally {
    __ac_leave(prev);
  }
}

// ---- uncaught exceptions ---------------------------------------------------------------------

// The program's callback (lith:process setUncaughtExceptionCaptureCallback) and, under it, one a host of windows puts there.
let __captureApp: ((error: unknown) => void) | null = null;
let __captureFallback: ((error: unknown) => void) | null = null;

export function __setCapture(fn: ((error: unknown) => void) | null): void { __captureApp = fn; }
export function __hasCapture(): boolean { return __captureApp !== null; }
export function __setCaptureFallback(fn: ((error: unknown) => void) | null): void { __captureFallback = fn; }
/** Who takes an uncaught exception; null: it ends the program. */
export function __capture(): ((error: unknown) => void) | null { return __captureApp ?? __captureFallback; }

// ---- unhandled rejections -----------------------------------------------------------------

// Promises rejected without a handler, in rejection order. A promise that gets a handler later stays in
// the list (the checkpoint skips it: p.__handled); `handled` counts those, and the list is compacted once
// they are at least half of it. Each promise costs amortized O(1), and the list holds O(unhandled) entries
// even when a long microtask chain rejects and handles promises without reaching a checkpoint.
class __Rejections {
  list: Promise<unknown>[] = [];
  handled: number = 0;
  // What listeners threw. Node throws it again on the next tick: before the jobs of a task, and after those of the entry
  // module, whose evaluation is a job itself.
  reported: unknown[] = [];
  readonly entry: boolean;
  // The promise of an entry module with a top-level await
  body: Promise<unknown> | null;
  constructor(entry: boolean, body: Promise<unknown> | null = null) {
    this.entry = entry;
    this.body = body;
  }
}

let __pendingRejections: __Rejections = new __Rejections(true);

function __trackRejection(p: Promise<unknown>): void {
  __pendingRejections.list.push(p);
}

// p was rejected while unhandled and gets its first handler now.
function __handleRejection(p: Promise<unknown>): void {
  p.__handled = true;
  const r = __pendingRejections;
  r.handled++;
  if (r.handled < 32 || r.handled * 2 < r.list.length) return;
  const list = r.list;
  const kept: Promise<unknown>[] = [];
  for (let i = 0; i < list.length; i++) {
    const q = list[i]!;
    if (!q.__handled) kept.push(q);
  }
  r.list = kept;
  r.handled = 0;
}

function __rejectionMessage(reason: unknown): string {
  if (reason instanceof Error) return __errorMessage(reason);
  return str.concat("(in promise) ", __errorMessage(reason));
}

// ---- checkpoints ---------------------------------------------------

export function __reportError(error: unknown): void {
  __pendingRejections.reported.push(error);
}

function __throwUncaught(error: unknown): void {
  const capture = __capture();
  if (capture === null) throw error;
  capture(error); // one that throws ends the program, as in Node
}

function __throwReported(): void {
  const { reported } = __pendingRejections;
  while (reported.length > 0) __throwUncaught(reported.shift());
}

export function __rt_rustCheckpoint(): void {
  const now = __pendingRejections;
  if (!now.entry) __throwReported();
  // Each cleanup is a job of its own. What a job throws ends the program there, as in Node: neither the jobs behind it
  // nor the rejections that nobody handles are looked at any more.
  let more = true;
  while (more) {
    try {
      __runMicrotasks();
      more = __weakJobEnd();
    } catch (error) {
      __throwUncaught(error);
      continue;
    }
    if (!more && now.reported.length > 0) {
      __throwReported();
      more = true;
    }
  }
  const { list } = now;
  if (list.length === 0 && !now.entry) return;
  __pendingRejections = new __Rejections(false, now.body);
  for (let i = 0; i < list.length; i++) {
    const p = list[i]!;
    if (p.__handled) continue;
    const capture = __capture();
    if (capture !== null) {
      capture(p.__value instanceof Error ? p.__value : new Error(__rejectionMessage(p.__value)));
      continue;
    }
    // Keep the original Error (and its throw site) through the checkpoint.
    if (p.__value instanceof Error) throw p.__value;
    throw __rejectionMessage(p.__value);
  }
}

// ---- async functions ------------------------------------------------------------------------

@internal
export class __AsyncCo extends __Job {
  // The lowered body: a closure whose own environment slots are the coroutine frame.
  readonly step: (co: __AsyncCo, mode: number, value: unknown) => void;
  promise: Promise<unknown>;
  constructor(step: (co: __AsyncCo, mode: number, value: unknown) => void, promise: Promise<unknown>) {
    super(JOB_AWAIT);
    this.step = step;
    this.promise = promise;
  }

  @internal
  override __result(): Promise<unknown> | null {
    return this.promise;
  }

  // One step of the state machine. Async generators (packages/std/src/async/async-iter.ts) override this
  // with their request-queue driver, so `await` inside them resumes through it.
  resume(mode: number, value: unknown): void {
    this.step(this, mode, value);
  }
}

/** Runs the body of an entry module with a top-level await; false while its promise is not settled. */
export function __startEntry(step: (co: __AsyncCo, mode: number, value: unknown) => void): boolean {
  __pendingRejections.body = __rt_asyncStart(step);
  return __entrySettled();
}

export function __entrySettled(): boolean {
  const { body } = __pendingRejections;
  return body === null || body.__state !== P_PENDING;
}

// Creates the async function's promise and runs its body up to the first await.
export function __rt_asyncStart(step: (co: __AsyncCo, mode: number, value: unknown) => void): Promise<unknown> {
  const p = new Promise<unknown>();
  const co = new __AsyncCo(step, p);
  co.resume(0, undefined);
  return p;
}

// `await v`: the continuation runs as a reaction of PromiseResolve(v). A suspended coroutine awaits one promise,
// so the coroutine object is that reaction and an await allocates nothing beyond PromiseResolve.
export function __rt_asyncAwait(co: __AsyncCo, v: unknown): void {
  if (__isPrimitive(v)) {
    co.__qctx = __ac_current();
    __enqueueReaction(co, false, v);
  } else {
    __performThen(__promiseResolve(v), co);
  }
}

export function __rt_asyncReturn(co: __AsyncCo, v: unknown): void {
  __resolvePromise(co.promise, v);
}

export function __rt_asyncThrow(co: __AsyncCo, e: unknown): void {
  __rejectPromise(co.promise, e);
}

// ---- internal entry points for async iteration and streams (async-iter.ts, streams/) ---------

// PromiseResolve(%Promise%, x)
export function resolvePromiseValue(x: unknown): Promise<unknown> {
  return __promiseResolve(x);
}

// `import("./m")` (argument is a string constant): the module is already initialized at program start, so this gives a Promise fulfilled with the namespace object
export function __rt_importResolved(ns: unknown): Promise<unknown> {
  return __promiseResolve(ns);
}

// PerformPromiseThen(p, onFulfilled, onRejected, resultCapability); `cap` may be null (no derived
// promise is created, as in the specification's internal uses). Marks p as handled.
export function __promiseThen(
  p: Promise<unknown>,
  onFulfilled: ((value: unknown) => unknown) | null,
  onRejected: ((reason: unknown) => unknown) | null,
  cap: Promise<unknown> | null,
): void {
  __performThen(p, new __Reaction(cap, onFulfilled, onRejected));
}

export {
  AggregateError as __lib_AggregateError,
  Promise as __lib_Promise,
};

// The native ONCE receiver holds the promise as a counted root. All three
// arguments and the result use the direct entry's Value representation.
export function __rt_nativeCompletion(p: unknown, value: unknown, rejected: unknown): unknown {
  if (p === undefined) return new Promise<unknown>();
  if (rejected === true) __rejectPromise(p as Promise<unknown>, value);
  else __resolvePromise(p as Promise<unknown>, value);
  return undefined;
}
