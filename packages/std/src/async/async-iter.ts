import { is, str, internal } from "lith:internal:core";
// Async iteration (ECMAScript §27.1.4–§27.1.5, §27.6 AsyncGenerator objects, §14.7.5.6 for-await,
// §15.5.5 yield* in async generators).
//
// Async generators: the frontend lowers `async function*` with the same state machine as async
// functions and generators. The resume closure step(co, mode, value) gets
// an __AsyncGenerator (a subclass of __AsyncCo, so `await` inside it is the ordinary
// __rt_asyncAwait and resumes through __AsyncGenerator.resume, the request-queue driver below).
// The step function reports how it stopped through `signal`: an await (the default), a yield
// (__rt_agYield), a return (__rt_agReturn) or an escaping exception (__rt_agThrow). `yield v`
// awaits v first and a resumption with return(v) awaits v inside the state machine
// (AsyncGeneratorUnwrapYieldResumption), so the driver only implements the queue:
// AsyncGeneratorEnqueue / Resume / CompleteStep / DrainQueue / AwaitReturn.
//
// for-await and yield*: __rt_asyncIterOpen is GetIterator(x, async). A sync iterable is wrapped
// as an Async-from-Sync iterator (CreateAsyncFromSyncIterator); that object is never visible to
// user code, so it is not materialized: the record itself implements its next / return / throw
// (__afsNext / __afsReturn / __afsThrow) over the runtime's sync iteration state __Iter.
// Async generators of our own are called directly (their methods cannot be replaced).

import { __PlatformObject, type __Shown } from "../values/platform.js";
import { TypeError } from "../values/errors.js";
import { RingQueue } from "../streams/queue.js";
import { __isPrimitive } from "../values/core.js";
import { __rt_toString } from "../values/core.js";
import { Promise, __AsyncCo, resolvePromiseValue, __promiseThen, __rejectPromise, __resolvePromise } from "./promise.js";
import { plainIterator, __Iter, __iterClose, __iterCloseQuiet, __iterNextFull, __rt_iterOpen, __iterResumeAbrupt } from "../collections/iter.js";

// ---- async generator objects (§27.6) --------------------------------------------------------

const AG_START = 0;
const AG_YIELD = 1;
const AG_EXEC = 2;
const AG_DRAIN = 3;
const AG_DONE = 4;

const SIG_AWAIT = 0;
const SIG_YIELD = 1;
const SIG_RETURN = 2;
const SIG_THROW = 3;

// completion types of a request (and resumption modes of the step function)
const M_NEXT = 0;
const M_THROW = 1;
const M_RETURN = 2;

export class __AgRequest {
  mode: number;
  value: unknown;
  cap: Promise<unknown>;
  constructor(mode: number, value: unknown, cap: Promise<unknown>) {
    this.mode = mode;
    this.value = value;
    this.cap = cap;
  }
}

function iterResult(value: unknown, done: boolean): unknown {
  return { value: value, done: done };
}

@internal
export class __AsyncGenerator extends __AsyncCo {
  state: number;
  signal: number;
  // the value of the last yield / return, or the escaping exception
  out: unknown;
  queue: RingQueue<__AgRequest>;

  constructor(step: (co: __AsyncCo, mode: number, value: unknown) => void) {
    super(step, new Promise<unknown>());
    this.state = AG_START;
    this.signal = SIG_AWAIT;
    this.out = undefined;
    this.queue = new RingQueue<__AgRequest>();
  }

  @internal
  override __result(): Promise<unknown> | null {
    const r = this.queue.peek();
    return r === undefined ? null : r.cap;
  }

  override resume(mode: number, value: unknown): void {
    __agResume(this, mode, value);
  }

  next(v?: unknown): Promise<unknown> {
    const cap = new Promise<unknown>();
    const s = this.state;
    if (s === AG_DONE) {
      __resolvePromise(cap, iterResult(undefined, true));
      return cap;
    }
    this.queue.enqueue(new __AgRequest(M_NEXT, v, cap));
    if (s === AG_START || s === AG_YIELD) __agResume(this, M_NEXT, v);
    return cap;
  }

  return(v?: unknown): Promise<unknown> {
    const cap = new Promise<unknown>();
    this.queue.enqueue(new __AgRequest(M_RETURN, v, cap));
    const s = this.state;
    if (s === AG_START || s === AG_DONE) {
      this.state = AG_DRAIN;
      __agAwaitReturn(this);
    } else if (s === AG_YIELD) {
      __agResume(this, M_RETURN, v);
    }
    return cap;
  }

  throw(e?: unknown): Promise<unknown> {
    const cap = new Promise<unknown>();
    let s = this.state;
    if (s === AG_START) {
      this.state = AG_DONE;
      s = AG_DONE;
    }
    if (s === AG_DONE) {
      __rejectPromise(cap, e);
      return cap;
    }
    this.queue.enqueue(new __AgRequest(M_THROW, e, cap));
    if (s === AG_YIELD) __agResume(this, M_THROW, e);
    return cap;
  }

  "@@asyncIterator"(): __AsyncGenerator {
    return this;
  }
  get "@@toStringTag"(): string { return "AsyncGenerator"; }
  @internal override __shown(): __Shown { return plainIterator("AsyncGenerator"); }
}

function __agRequest(r: __AgRequest | undefined): __AgRequest {
  if (r === undefined) throw new TypeError("internal: empty async generator queue");
  return r;
}

// AsyncGeneratorCompleteStep: settles the first request.
function __agCompleteStep(g: __AsyncGenerator, isThrow: boolean, value: unknown, done: boolean): void {
  const r = __agRequest(g.queue.dequeue());
  if (isThrow) __rejectPromise(r.cap, value);
  else __resolvePromise(r.cap, iterResult(value, done));
}

// AsyncGeneratorResume, and the continuation of an `await` inside the body: runs the step
// function until it awaits, suspends at a yield with no request left, or completes.
function __agResume(g: __AsyncGenerator, mode: number, v: unknown): void {
  g.state = AG_EXEC;
  let m = mode;
  let x = v;
  for (;;) {
    g.signal = SIG_AWAIT;
    g.step(g, m, x);
    const s = g.signal;
    if (s === SIG_AWAIT) return;
    if (s === SIG_YIELD) {
      // AsyncGeneratorYield: settle the request; continue at once with the next queued one
      __agCompleteStep(g, false, g.out, false);
      if (g.queue.length > 0) {
        const r = __agRequest(g.queue.peek());
        m = r.mode;
        x = r.value;
        continue;
      }
      g.state = AG_YIELD;
      return;
    }
    // the body completed (return value or exception): AsyncGeneratorStart steps after the body
    g.state = AG_DRAIN;
    __agCompleteStep(g, s === SIG_THROW, g.out, true);
    __agDrain(g);
    return;
  }
}

// AsyncGeneratorDrainQueue
function __agDrain(g: __AsyncGenerator): void {
  while (g.queue.length > 0) {
    const r = __agRequest(g.queue.peek());
    if (r.mode === M_RETURN) {
      __agAwaitReturn(g);
      return;
    }
    __agCompleteStep(g, r.mode === M_THROW, r.mode === M_THROW ? r.value : undefined, true);
  }
  g.state = AG_DONE;
}

// AsyncGeneratorAwaitReturn
function __agAwaitReturn(g: __AsyncGenerator): void {
  const r = __agRequest(g.queue.peek());
  const p = resolvePromiseValue(r.value);
  __promiseThen(
    p,
    (value: unknown): unknown => {
      __agCompleteStep(g, false, value, true);
      __agDrain(g);
      return undefined;
    },
    (reason: unknown): unknown => {
      __agCompleteStep(g, true, reason, true);
      __agDrain(g);
      return undefined;
    },
    null,
  );
}

// ---- entry points of the lowered async generator body ------------------

// The async generator object; the body runs on the first next().
export function __rt_agStart(step: (co: __AsyncCo, mode: number, value: unknown) => void): __AsyncGenerator {
  return new __AsyncGenerator(step);
}

// `yield v` after `await v`: the step function saves its state and returns right after this call.
export function __rt_agYield(co: __AsyncCo, v: unknown): void {
  if (co instanceof __AsyncGenerator) {
    co.signal = SIG_YIELD;
    co.out = v;
  }
}

export function __rt_agReturn(co: __AsyncCo, v: unknown): void {
  if (co instanceof __AsyncGenerator) {
    co.signal = SIG_RETURN;
    co.out = v;
  }
}

// An exception escaped the body: it rejects the current request (it does not propagate).
export function __rt_agThrow(co: __AsyncCo, e: unknown): void {
  if (co instanceof __AsyncGenerator) {
    co.signal = SIG_THROW;
    co.out = e;
  }
}

// ---- async iterator records (GetIterator(x, async)) -------------------------------------------

type __AsyncIterableView = { [Symbol.asyncIterator]: unknown };
type __NextView = { next: unknown };
type __ReturnView = { return: unknown };
type __ThrowView = { throw: unknown };
type __ResultView = { done: unknown; value: unknown };

@internal
export class __AsyncIter extends __PlatformObject {
  // a user async iterator (obj + its cached next method), one of our async generators, or a sync
  // iterator behind an Async-from-Sync iterator
  obj: unknown;
  nextMethod: unknown;
  gen: __AsyncGenerator | null;
  sync: __Iter | null;
  // the value of the last result
  value: unknown;
  // the value to await after __rt_asyncIterReturn / __rt_agDelegateCall
  result: unknown;

  constructor() {
    super();
    this.obj = undefined;
    this.nextMethod = undefined;
    this.gen = null;
    this.sync = null;
    this.value = undefined;
    this.result = undefined;
  }
}

function describe(x: unknown): string {
  if (is.string(x)) return str.concat(str.concat("\"", x as string), "\"");
  if (__isPrimitive(x)) return __rt_toString(x);
  if (is.function(x)) return "function";
  return "object";
}

function fromSync(x: unknown): __AsyncIter {
  const it = new __AsyncIter();
  it.sync = __rt_iterOpen(x);
  return it;
}

function fromAsyncObject(o: unknown): __AsyncIter {
  const it = new __AsyncIter();
  if (o instanceof __AsyncGenerator) {
    it.gen = o;
    return it;
  }
  if (__isPrimitive(o)) throw new TypeError(str.concat(str.concat("Result of the Symbol.asyncIterator method is not an object (", describe(o)), ")"));
  it.obj = o;
  it.nextMethod = (o as __NextView).next;
  return it;
}

// GetIterator(x, async): the @@asyncIterator method, else an Async-from-Sync iterator over the
// @@iterator one.
export function __rt_asyncIterOpen(x: unknown): __AsyncIter {
  if (x instanceof __AsyncGenerator) return fromAsyncObject(x);
  if (is.string(x)) return fromSync(x);
  if (__isPrimitive(x) || is.function(x)) throw new TypeError(str.concat(describe(x), " is not async iterable"));
  const f = (x as __AsyncIterableView)[Symbol.asyncIterator];
  if (is.undefined(f) || is.null(f)) return fromSync(x);
  if (!is.function(f)) throw new TypeError(str.concat(describe(x), " is not async iterable"));
  return fromAsyncObject((f as (this: unknown) => unknown).call(x));
}

function callNext(it: __AsyncIter, hasValue: boolean, v: unknown): unknown {
  const g = it.gen;
  if (g !== null) return g.next(v);
  if (it.sync !== null) return __afsNext(it, hasValue, v);
  const f = it.nextMethod;
  if (!is.function(f)) throw new TypeError(str.concat(describe(f), " is not a function"));
  if (hasValue) return (f as (this: unknown, v: unknown) => unknown).call(it.obj, v);
  return (f as (this: unknown) => unknown).call(it.obj);
}

// for-await: Call(next, iterator) with no argument; the result is awaited by the caller.
export function __asyncIterNext(it: __AsyncIter): unknown {
  return callNext(it, false, undefined);
}

function getMethod(o: unknown, isThrow: boolean): unknown {
  const f = isThrow ? (o as __ThrowView).throw : (o as __ReturnView).return;
  if (is.undefined(f) || is.null(f)) return undefined;
  if (!is.function(f)) throw new TypeError(str.concat(describe(f), " is not a function"));
  return f;
}

// AsyncIteratorClose, after the await of a normal completion's close.
export function __asyncIterCloseCheck(r: unknown): void {
  if (__isPrimitive(r)) throw new TypeError(str.concat(str.concat("Iterator result ", describe(r)), " is not an object"));
}

// ---- yield* in async generators (§15.5.5) ------------------------------------------------------

// One call of the delegation loop for the received completion (mode 0 normal, 1 throw, 2 return):
//   0  it.result is the inner result to await (next / throw);
//   1  it.result is the inner return() result to await; a done result returns from the generator;
//   2  the iterator has no return(): await v and return it;
//   3  the iterator has no throw(): it.result is its return() result (AsyncIteratorClose), to await
//      before the TypeError (__rt_agDelegateNoThrow).
export function __rt_agDelegateCall(it: __AsyncIter, mode: number, v: unknown): number {
  if (mode === M_NEXT) {
    it.result = callNext(it, true, v);
    return 0;
  }
  const g = it.gen;
  if (mode === M_THROW) {
    if (g !== null) {
      it.result = g.throw(v);
      return 0;
    }
    if (it.sync !== null) {
      it.result = __afsThrow(it, v);
      return 0;
    }
    const f = getMethod(it.obj, true);
    if (f === undefined) {
      const rf = getMethod(it.obj, false);
      if (rf === undefined) throw new TypeError("The iterator does not provide a 'throw' method");
      it.result = (rf as (this: unknown) => unknown).call(it.obj);
      return 3;
    }
    it.result = (f as (this: unknown, v: unknown) => unknown).call(it.obj, v);
    return 0;
  }
  if (g !== null) {
    it.result = g.return(v);
    return 1;
  }
  if (it.sync !== null) {
    it.result = __afsReturn(it, true, v);
    return 1;
  }
  const rf = getMethod(it.obj, false);
  if (rf === undefined) return 2;
  it.result = (rf as (this: unknown, v: unknown) => unknown).call(it.obj, v);
  return 1;
}

// After the await: IteratorComplete / IteratorValue of the inner result. True when done; the
// value is in it.value either way.
export function __rt_agDelegateStep(it: __AsyncIter, r: unknown): boolean {
  if (__isPrimitive(r)) throw new TypeError(str.concat(str.concat("Iterator result ", describe(r)), " is not an object"));
  const done = (r as __ResultView).done ? true : false;
  it.value = (r as __ResultView).value;
  return done;
}

// yield* over an iterator without throw(): after AsyncIteratorClose's await.
export function __rt_agDelegateNoThrow(r: unknown): void {
  __asyncIterCloseCheck(r);
  throw new TypeError("The iterator does not provide a 'throw' method");
}

// ---- Async-from-Sync iterators (§27.1.5) -------------------------------------------------------

function syncOf(it: __AsyncIter): __Iter {
  const s = it.sync;
  if (s === null) throw new TypeError("internal: not an async-from-sync iterator");
  return s;
}

// AsyncFromSyncIteratorContinuation(result, promiseCapability, syncIteratorRecord, closeOnRejection)
function __afsContinue(s: __Iter, value: unknown, done: boolean, cap: Promise<unknown>, closeOnRejection: boolean): Promise<unknown> {
  const wrapper = resolvePromiseValue(value);
  const onRejected = done || !closeOnRejection
    ? null
    : (e: unknown): unknown => {
        __iterCloseQuiet(s);
        throw e;
      };
  __promiseThen(wrapper, (x: unknown): unknown => iterResult(x, done), onRejected, cap);
  return cap;
}

function __afsNext(it: __AsyncIter, hasValue: boolean, v: unknown): Promise<unknown> {
  const cap = new Promise<unknown>();
  const s = syncOf(it);
  let more = false;
  try {
    more = __iterNextFull(s, hasValue, v);
  } catch (e) {
    __rejectPromise(cap, e);
    return cap;
  }
  return __afsContinue(s, s.value, !more, cap, true);
}

function __afsReturn(it: __AsyncIter, hasValue: boolean, v: unknown): Promise<unknown> {
  const cap = new Promise<unknown>();
  const s = syncOf(it);
  let r = 0;
  try {
    r = __iterResumeAbrupt(s, M_RETURN, v, hasValue);
  } catch (e) {
    __rejectPromise(cap, e);
    return cap;
  }
  if (r < 0) {
    __resolvePromise(cap, iterResult(v, true));
    return cap;
  }
  return __afsContinue(s, s.value, r === 0, cap, false);
}

function __afsThrow(it: __AsyncIter, v: unknown): Promise<unknown> {
  const cap = new Promise<unknown>();
  const s = syncOf(it);
  let r = 0;
  try {
    r = __iterResumeAbrupt(s, M_THROW, v, true);
  } catch (e) {
    __rejectPromise(cap, e);
    return cap;
  }
  if (r < 0) {
    // no throw(): close the sync iterator, then reject with a TypeError
    try {
      __iterClose(s);
    } catch (e) {
      __rejectPromise(cap, e);
      return cap;
    }
    __rejectPromise(cap, new TypeError("The iterator does not provide a 'throw' method"));
    return cap;
  }
  return __afsContinue(s, s.value, r === 0, cap, true);
}

// Web IDL "close an async iterator with reason" (async sequences, used by ReadableStream.from's
// cancel): GetMethod(iterator, "return"), Call(return, iterator, « reason »), and a TypeError
// unless the result fulfills with an object.
export function __asyncIterCloseWithReason(it: __AsyncIter, reason: unknown): Promise<unknown> {
  let r: unknown = undefined;
  try {
    const g = it.gen;
    if (g !== null) {
      r = g.return(reason);
    } else if (it.sync !== null) {
      r = __afsReturn(it, true, reason);
    } else {
      const f = getMethod(it.obj, false);
      if (f === undefined) return resolvePromiseValue(undefined);
      r = (f as (this: unknown, v: unknown) => unknown).call(it.obj, reason);
    }
  } catch (e) {
    const p = new Promise<unknown>();
    __rejectPromise(p, e);
    return p;
  }
  const cap = new Promise<unknown>();
  __promiseThen(
    resolvePromiseValue(r),
    (x: unknown): unknown => {
      if (__isPrimitive(x)) throw new TypeError("The iterator's return() result is not an object");
      return undefined;
    },
    null,
    cap,
  );
  return cap;
}

export { __asyncIterNext as __rt_asyncIterNext, __asyncIterCloseCheck as __rt_asyncIterCloseCheck };

// IteratorComplete precedes IteratorValue. An exhausted for-await never reads value.
export function __rt_asyncIterStep(it: __AsyncIter, result: unknown): boolean {
  __asyncIterCloseCheck(result);
  if ((result as __ResultView).done) return true;
  it.value = (result as __ResultView).value;
  return false;
}

export function __rt_asyncIterReturn(it: __AsyncIter): boolean {
  const g = it.gen;
  if (g !== null) it.result = g.return();
  else if (it.sync !== null) it.result = __afsReturn(it, false, undefined);
  else {
    const f = getMethod(it.obj, false);
    if (f === undefined) return false;
    it.result = (f as (this: unknown) => unknown).call(it.obj);
  }
  return true;
}
