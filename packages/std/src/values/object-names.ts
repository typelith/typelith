import { is } from "lith:internal:core";
// The own keys that Object.keys leaves out, in a file of its own: few programs ask for them.

import { TypeError } from "./errors.js";
import { ObjectCtor$keys, __arrayKeys, __objHas, __objKeys } from "./object.js";
import { __canonicalIndex } from "./util.js";

/** `keys`, the enumerable own keys of `o`, and those that are not. An object is born with these, so only index keys come before them. */
export function __withHiddenKeys(o: unknown, keys: string[]): string[] {
  const names: string[] = [];
  let i = 0;
  for (; i < keys.length && __canonicalIndex(keys[i]!) >= 0; i++) names.push(keys[i]!);
  if (is.function(o)) {
    for (const name of ["length", "name"]) if (!keys.includes(name)) names.push(name);
    if (__objHas(o, "prototype")) names.push("prototype");
  } else {
    // the own properties of the library's objects that are not enumerable (`@nonEnumerable`, and those of an Error)
    for (const name of ["stack", "message", "cause", "errors", "error", "suppressed", "lastIndex"]) if (__objHas(o, name) && !keys.includes(name)) names.push(name);
  }
  for (; i < keys.length; i++) names.push(keys[i]!);
  return names;
}

// The own string keys of o in JS order, the non-enumerable ones too: `length` of an array or a string, `lastIndex` of a
// RegExp, what an Error was made with. A function has no such list here (the static methods of a class are not listed),
// so asking for one is an error and not a shorter answer.
export function ObjectCtor$getOwnPropertyNames(o: unknown): string[] {
  if (is.null(o) || is.undefined(o)) throw new TypeError("Cannot convert undefined or null to object");
  if (is.function(o)) throw new TypeError("Object.getOwnPropertyNames of a function is not supported");
  if (is.array(o)) return __arrayKeys(o as unknown[], true);
  if (is.string(o)) return [...ObjectCtor$keys(o), "length"];
  return __withHiddenKeys(o, __objKeys(o));
}

export { ObjectCtor$getOwnPropertyNames as __lib_Object$getOwnPropertyNames };
