import { is } from "lith:internal:core";
// Object.getOwnPropertyNames, in a file of its own: Object.keys does not need the names that are not enumerable.

import { Error, TypeError } from "./errors.js";
import { ObjectCtor$keys, __arrayKeys, __objHas, __objKeys } from "./object.js";
import { RegExp } from "../text/regexp.js";

// The own string keys of o in JS order, the non-enumerable ones too: `length` of an array or a string, `lastIndex` of a
// RegExp, what an Error was made with. A function has no such list here (its `prototype` and static methods are not
// properties), so asking for one is an error and not a shorter answer.
export function ObjectCtor$getOwnPropertyNames(o: unknown): string[] {
  if (is.null(o) || is.undefined(o)) throw new TypeError("Cannot convert undefined or null to object");
  if (is.function(o)) throw new TypeError("Object.getOwnPropertyNames of a function is not supported");
  if (is.array(o)) return __arrayKeys(o as unknown[], true);
  if (is.string(o)) return [...ObjectCtor$keys(o), "length"];
  if (o instanceof RegExp) return ["lastIndex"];
  const keys = __objKeys(o);
  if (!(o instanceof Error)) return keys;
  const names: string[] = [];
  for (const name of ["message", "cause", "errors", "error", "suppressed"]) if (__objHas(o, name) && !keys.includes(name)) names.push(name);
  return names.concat(keys);
}

export { ObjectCtor$getOwnPropertyNames as __lib_Object$getOwnPropertyNames };
