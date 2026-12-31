import { is } from "lith:internal:core";
// The own keys that Object.keys leaves out, in a file of its own: few programs ask for them.

import { TypeError } from "./errors.js";
import { ObjectCtor$keys, __arrayKeys, __ownKeys } from "./object.js";

// The own string keys of o in JS order, the non-enumerable ones too: `length` of an array or a string, `lastIndex` of a
// RegExp, what an Error was made with. A function has no such list here (the static methods of a class are not listed),
// so asking for one is an error and not a shorter answer.
export function ObjectCtor$getOwnPropertyNames(o: unknown): string[] {
  if (is.null(o) || is.undefined(o)) throw new TypeError("Cannot convert undefined or null to object");
  if (is.function(o)) throw new TypeError("Object.getOwnPropertyNames of a function is not supported");
  if (is.array(o)) return __arrayKeys(o as unknown[], true);
  if (is.string(o)) return [...ObjectCtor$keys(o), "length"];
  return is.number(o) || is.boolean(o) || is.bigint(o) ? [] : __ownKeys(o, false, true);
}

export { ObjectCtor$getOwnPropertyNames as __lib_Object$getOwnPropertyNames };
