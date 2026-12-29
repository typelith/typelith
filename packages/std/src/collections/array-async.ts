import { is, str } from "lith:internal:core";
// Array.fromAsync, in a file of its own: Array.from does not need the async iteration protocol.

import { __arrayLikeToArray } from "./array.js";
import { __isPrimitive } from "../values/core.js";
import { TypeError } from "../values/errors.js";
import { ArrayCtor$from } from "./iter.js";

type Mapper = (this: unknown, v: unknown, i: number) => unknown;
type View = { [Symbol.asyncIterator]: unknown; "@@iterator": unknown; length: unknown };

function iterable(x: unknown): boolean {
  if (is.string(x) || is.array(x)) return true;
  const v = x as View;
  return is.function(v[Symbol.asyncIterator]) || is.function(v["@@iterator"]);
}

// Array.fromAsync(items, mapFn?, thisArg?): the values of an async iterable as they come, those of a sync iterable or an
// array-like awaited one by one, and what mapFn returns awaited too. An error closes the iterator.
export async function ArrayCtor$fromAsync(x: unknown, f?: Mapper, thisArg?: unknown): Promise<unknown[]> {
  if (is.null(x) || is.undefined(x)) throw new TypeError(str.concat(is.null(x) ? "null" : "undefined", " is not iterable"));
  if (f !== undefined && !is.function(f)) throw new TypeError("Array.fromAsync: the mapper is not a function");
  const out: unknown[] = [];
  if (!is.string(x) && (__isPrimitive(x) || is.function(x))) return out;
  let i = 0;
  if (iterable(x)) {
    // a string is not an object that AsyncIterable could name
    for await (const v of (is.string(x) ? ArrayCtor$from(x) : x) as AsyncIterable<unknown>) {
      out.push(f === undefined ? v : await f.call(thisArg, v, i));
      i++;
    }
    return out;
  }
  for (const item of __arrayLikeToArray(x, (x as View).length)) {
    const v = await item;
    out.push(f === undefined ? v : await f.call(thisArg, v, i));
    i++;
  }
  return out;
}

export { ArrayCtor$fromAsync as __lib_Array$fromAsync };
