import { detachClone, objectOwnKeys, objectGetOwn, workerPostParent, workerThreadId, type Detached } from "lith:internal:runtime";
import { arr, const as abi, is, str } from "lith:internal:core";
// structuredClone (HTML §2.7.3 StructuredSerialize / Deserialize in one pass). The lib declares it
// `structuredClone<T>(value: T): T`; the frontend checks the result against T at the call (like `as T`: a mismatch
// throws a TypeError).
//
// What is cloned (a graph: shared and cyclic references stay shared / cyclic in the copy, through `memo`):
//   - primitives: themselves;
//   - arrays: a new array of the cloned elements and enumerable extension properties;
//   - object literals / shape objects, dictionaries and **class instances**: a plain object (a dictionary)
//     of their own enumerable properties, cloned — as in JS, where the copy of a class instance is an ordinary object
//     without the class's prototype. Under a static type T that is a class the result check at the call then throws a
//     TypeError (classes are nominal; JS returns the plain object and TypeScript's `T` is a lie there);
//   - Date (same time value), RegExp (same pattern and flags, lastIndex 0), Map / Set (entries cloned in order),
//     ArrayBuffer (a copy of the bytes), SharedArrayBuffer (another object over the same memory), DataView and typed arrays (a view of the same kind over the cloned buffer,
//     same offset and length), Error and its standard subclasses (a new error of the same standard kind — the others
//     become Error — with the message, and `cause` when it is not undefined);
//   - Blob and File (the byte source is shared; one that reads a file on disk is refused, as in Node) and DOMException;
//   - everything else throws DOMException "DataCloneError": functions (also class values), promises, weak collections,
//     iterators and the platform objects that HTML does not let serialize (streams, AbortSignal, TextEncoder, URL, Temporal and Intl objects …: __PlatformObject).
// lith:worker sends the same copy (__detach).
// Not here: the `transfer` option (accepted and ignored only when empty), ImageData, boxed
// primitives, symbols (none of them exist in the runtime).

import { DOMException, Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError } from "./errors.js";
import { Map, Set, __isMap, __isSet } from "../collections/collections.js";
import { __PlatformObject } from "./platform.js";
import { __objKeys, __objSet, __objValue, __rt_spreadSet } from "./object.js";
import { ArrayBuffer, DataView, SharedArrayBuffer, __TypedArray, __sharedAlias, type __BufferLike } from "../binary/buffer.js";
import { typedView } from "../binary/buffer-codec.js";
import { __isPrimitive, __rt_toString } from "./core.js";

function cannotClone(v: unknown): never {
  throw new DOMException(__rt_toString(is.function(v) ? "function" : v) + " could not be cloned.", "DataCloneError");
}

class Cloner {
  memo: Map<unknown, unknown> = new Map<unknown, unknown>();

  clone(v: unknown): unknown {
    if (is.undefined(v) || is.null(v) || is.boolean(v) || is.number(v) || is.string(v) || is.bigint(v)) return v;
    if (is.function(v)) cannotClone(v);
    const seen = this.memo.get(v);
    // Only objects are memoized, so undefined always means a miss.
    if (seen !== undefined) return seen;
    if (is.array(v)) {
      const src = v as unknown[];
      const n = arr.len(src);
      const out = arr.alloc(n);
      this.memo.set(v, out);
      for (let i = 0; i < n; i++) arr.set(out, i, this.clone(arr.get(src, i)));
      const extra = objectOwnKeys(v, false, false);
      for (let i = 0; i < arr.len(extra); i++) {
        const key = arr.get(extra, i) as string;
        __objSet(out, key, this.clone(objectGetOwn(v, key)));
      }
      return out;
    }
    if (__isMap(v)) {
      const out = new Map<unknown, unknown>();
      this.memo.set(v, out);
      v.forEach((x: unknown, k: unknown) => {
        out.set(this.clone(k), this.clone(x));
      });
      return out;
    }
    if (__isSet(v)) {
      const out = new Set<unknown>();
      this.memo.set(v, out);
      v.forEach((x: unknown) => {
        out.add(this.clone(x));
      });
      return out;
    }
    if (ArrayBuffer.__stateOf(v) !== null) return this.done(v, (v as ArrayBuffer).slice(0));
    if (SharedArrayBuffer.__stateOf(v) !== null) return this.done(v, __sharedAlias(v as SharedArrayBuffer));
    const dv = DataView.__stateOf(v);
    if (dv !== null) return this.done(v, new DataView(this.clone(dv.buffer) as __BufferLike, dv.start, dv.size));
    const t = __TypedArray.__stateOf(v);
    if (t !== null) return this.done(v, typedView(t.kind, this.clone(t.buffer) as __BufferLike, t.start, t.length));
    if (v instanceof __PlatformObject) {
      const copy = v.__clone();
      if (copy === null) cannotClone(v);
      return this.done(v, copy);
    }
    if (v instanceof DOMException) {
      const copy = new DOMException(v.message, v.name);
      copy.stack = v.stack;
      return this.done(v, copy);
    }
    if (v instanceof Error) return this.error(v as Error);
    // object literals, dictionaries, class instances: a plain object of the own enumerable properties
    const out: Record<string, unknown> = {}; // a literal, not __newObject(): the shadow-write analysis sees that it is fresh
    this.memo.set(v, out);
    const keys = __objKeys(v);
    const n = arr.len(keys);
    for (let i = 0; i < n; i++) __objSet(out, arr.get(keys, i) as string, this.clone(__objValue(v, keys, i)));
    return out;
  }

  done(v: unknown, out: unknown): unknown {
    this.memo.set(v, out);
    return out;
  }

  // The serialization keeps the name only for the standard kinds (others become "Error"), the message and the cause.
  error(e: Error): unknown {
    const out = standardError(e.name, e.message);
    this.memo.set(e, out);
    out.stack = e.stack;
    if (e.cause !== undefined) out.cause = this.clone(e.cause);
    return out;
  }
}

// structuredClone(value, options): `options.transfer` must be absent or empty (nothing is transferable here).
export function structuredClone(value: unknown, options?: unknown): unknown {
  if (options !== undefined && options !== null) {
    const t = (options as { transfer?: unknown[] }).transfer;
    if (t !== undefined && arr.len(t) > 0) throw new DOMException("Transferring is not supported", "DataCloneError");
  }
  return new Cloner().clone(value);
}

/** A structured clone of `value` for another isolate. The runtime copies plain data; the rules are those above. */
export function __detach(value: unknown): Detached {
  const copy = new Cloner().clone(value);
  try {
    return detachClone(copy);
  } catch (e) {
    // A Blob over bytes that only this isolate can read. Running out of memory is a RangeError.
    if (e instanceof TypeError) cannotClone(value);
    throw e;
  }
}

// ---- what nothing caught in a Worker --------------------------------------------------------

/** A new error of a standard kind, with the properties of `own`; the other kinds become Error. */
function standardError(name: string, message: string, own?: Record<string, unknown>): Error {
  switch (name) {
    case "TypeError": return withOwn(new TypeError(message), own);
    case "RangeError": return withOwn(new RangeError(message), own);
    case "SyntaxError": return withOwn(new SyntaxError(message), own);
    case "ReferenceError": return withOwn(new ReferenceError(message), own);
    case "EvalError": return withOwn(new EvalError(message), own);
    case "URIError": return withOwn(new URIError(message), own);
    default: return withOwn(new Error(message), own);
  }
}
/** Each call passes a new object of a known class: so the compiler knows which members these names can hide, though not the names (shadow-writes.ts). */
function withOwn(error: Error, own: Record<string, unknown> | undefined): Error {
  // Defined, not assigned: a name such as toString hides the method, as in the Worker.
  if (own !== undefined) for (const key of __objKeys(own)) __rt_spreadSet(error, key, own[key], -1);
  return error;
}
type ErrorParts = [name: string, message: string, stack: string | undefined, own: Record<string, unknown>];
/** The errors along `cause`, and what the last of them has as its cause; without an error, the value. */
type Uncaught = [errors: ErrorParts[], rest: unknown];

/**
 * What nothing caught, on its way to the parent. An error goes as its parts: an instance of a class does not cross to another program, as from
 * a macro to the compiler. The parts also hold what a class and a program add to an error, which a structured clone drops.
 */
function uncaught(value: unknown): Uncaught {
  const seen: unknown[] = [], errors: ErrorParts[] = [];
  while (value instanceof Error) {
    if (seen.includes(value)) return [errors, undefined]; // a circle ends here
    const own: Record<string, unknown> = {}, keys = __objKeys(value);
    for (let i = 0; i < arr.len(keys); i++) {
      const item = __objValue(value, keys, i);
      if (__isPrimitive(item)) own[arr.get(keys, i) as string] = item;
    }
    seen.push(value);
    errors.push([__rt_toString(value.name), __rt_toString(value.message), value.stack, own]);
    value = value.cause;
  }
  return [errors, value];
}
/** The value that such a message brings. */
export function __uncaughtOf(message: unknown): unknown {
  const [errors, rest] = message as Uncaught;
  let value = rest;
  for (let i = errors.length - 1; i >= 0; i--) {
    const [name, text, stack, own] = errors[i]!;
    const error = standardError(name, text, own);
    if (error.name !== name) error.name = name;
    error.stack = stack;
    if (value !== undefined) error.cause = value;
    value = error;
  }
  return value;
}
/** The backend calls it with what nothing caught, in a program that reaches lith:worker (reportFn). True: the parent gets it, and nothing is printed here. */
export function __rt_workerUncaught(value: unknown): boolean {
  if (workerThreadId() === 0) return false;
  try {
    const message = uncaught(value);
    let copy: Detached;
    try { copy = __detach(message); } catch {
      if (message[0].length === 0) return false; // the parent hears only that the Worker ended
      message[1] = undefined; // a cause that cannot be copied
      copy = __detach(message);
    }
    workerPostParent(abi.STATUS_EXCEPTION, copy);
    return true;
  } catch { return false; } // an accessor of the program throws, or the parent has ended
}

export {
  structuredClone as __lib_structuredClone,
};
