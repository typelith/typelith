import { objectOwnKeys, objectGetOwn } from "lith:internal:runtime";
import { arr, const as abi, is, meta, str } from "lith:internal:core";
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
//   - everything else throws DOMException "DataCloneError": functions (also class values), Promise, WeakMap, WeakSet
//     and the platform objects of the runtime that are not serializable in JS (streams, AbortSignal, TextEncoder …,
//     identified by internal brands and nominal platform types).
// Not here: the `transfer` option (accepted and ignored only when empty), ImageData, boxed
// primitives, symbols (none of them exist in the runtime).

import { DOMException, Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError } from "./errors.js";
import { Map, Set, __isMap, __isSet } from "../collections/collections.js";
import { Blob, FormData } from "../binary/blob.js";
import { Date } from "../time/date.js";
import { RegExp } from "../text/regexp.js";
import { __newObject, __objKeys, __objSet, __objValue } from "./object.js";
import { AbortController, AbortSignal } from "../streams/abort.js";
import { ReadableStream, ReadableStreamDefaultReader } from "../streams/readable.js";
import { WritableStream, WritableStreamDefaultWriter } from "../streams/writable.js";
import { TransformStream } from "../streams/transform.js";
import { TextEncoderStream, TextDecoderStream } from "../streams/text.js";
import { TextEncoder, TextDecoder } from "../text/text-encoding.js";
import { Headers } from "../web/headers.js";
import { Request, Response } from "../web/fetch.js";
import { URL } from "../url/url.js";
import { URLSearchParams } from "../url/url-search-params.js";
import { Event, EventTarget } from "../async/events.js";
import { ArrayBuffer, DataView, SharedArrayBuffer, __TypedArray, __sharedAlias, type __BufferLike } from "../binary/buffer.js";
import { typedView } from "../binary/buffer-codec.js";
import { __rt_toString } from "./core.js";

// Platform classes without an ABI brand have nominal identity, including their subclasses.
function uncloneable(v: unknown): boolean {
  const b = meta.stdBrand(v);
  return b === abi.BRAND_PROMISE || b === abi.BRAND_WEAK_MAP || b === abi.BRAND_WEAK_SET ||
    b === abi.BRAND_WEAK_REF || b === abi.BRAND_FINALIZATION_REGISTRY ||
    v instanceof ReadableStream || v instanceof WritableStream || v instanceof TransformStream ||
    v instanceof ReadableStreamDefaultReader || v instanceof WritableStreamDefaultWriter ||
    v instanceof AbortSignal || v instanceof AbortController || v instanceof TextEncoder || v instanceof TextDecoder ||
    v instanceof TextEncoderStream || v instanceof TextDecoderStream || v instanceof Headers ||
    v instanceof Request || v instanceof Response || v instanceof URL || v instanceof URLSearchParams ||
    v instanceof EventTarget || v instanceof Event || v instanceof FormData;
}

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
      const extra = objectOwnKeys(v);
      for (let i = 0; i < arr.len(extra); i++) {
        const key = arr.get(extra, i) as string;
        __objSet(out, key, this.clone(objectGetOwn(v, key)));
      }
      return out;
    }
    if (v instanceof Date) return this.done(v, new Date((v as Date).getTime()));
    if (v instanceof RegExp) {
      const re = v as RegExp;
      return this.done(v, new RegExp(re));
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
    if (v instanceof Blob) {
      const copy = v.__clone();
      if (copy === null) cannotClone(v);
      return this.done(v, copy);
    }
    if (v instanceof DOMException) return this.done(v, new DOMException(v.message, v.name));
    if (v instanceof Error) return this.error(v as Error);
    if (uncloneable(v)) cannotClone(v);
    // object literals, dictionaries, class instances: a plain object of the own enumerable properties
    const out = __newObject();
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
    const name = e.name;
    const msg = e.message;
    let out: Error;
    if (str.equals(name, "TypeError")) out = new TypeError(msg);
    else if (str.equals(name, "RangeError")) out = new RangeError(msg);
    else if (str.equals(name, "SyntaxError")) out = new SyntaxError(msg);
    else if (str.equals(name, "ReferenceError")) out = new ReferenceError(msg);
    else if (str.equals(name, "EvalError")) out = new EvalError(msg);
    else if (str.equals(name, "URIError")) out = new URIError(msg);
    else out = new Error(msg);
    this.memo.set(e, out);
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

export {
  structuredClone as __lib_structuredClone,
};
