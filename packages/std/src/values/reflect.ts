import { arr, is, str } from "lith:internal:core";
// Reflect (limited support; no Proxy, defineProperty / setPrototypeOf / getPrototypeOf and so on; deleteProperty deletes data properties of uniform objects).
// lib (packages/std/lib/lib.es2015.reflect.d.ts): get<T> / apply<T> must state the result type (type argument or an enclosing `as T`, TSS1063), and the result is checked against T at the call site;
// set / has / ownKeys take no type parameter. Lowering in the front end:
//   - get / set with a constant string or number key on an ordinary object (object literal, class instance, dictionary) equal the typed access
//     `(o as { k?: unknown }).k`: class getters / setters are called, writing a class field is checked against its declared type (mismatch throws TypeError),
//     and writing a key the object does not have throws TypeError (object layout is fixed; a dictionary may gain keys). Arrays, functions, size of Map / Set etc. are handled by the functions below
//     (__rt_reflectSpecial decides).
//   - A non-constant key always goes to Reflect$get / Reflect$set below: own data properties (the Object.keys set), the special cases listed below, and members
//     by reflection metadata on class instances and class values (static members) (crates/lith-runtime/src/isolate/reflection.rs): all data fields can be read;
//     writing a field, calling a getter / setter and taking a method value work only on @reflect members (lith:reflect), else TypeError; writes of @reflect members are checked
//     against the declared type (mismatch throws TypeError). Arrays and dictionaries stay writable; for object literals objectSet checks the slot type.
//   - set on a key without a writable slot (getter-only accessor, frozen object) gives false (as in JS), for constant and computed keys alike.
// Common rule: a non-object receiver (primitives, strings included) throws TypeError (as in JS); a number key becomes a property name by ToString.

import { TypeError } from "./errors.js";
import { Map, Set, __isMap, __isSet } from "../collections/collections.js";
import { __copyKeys, __arrayKeys, __objGet, __objHas, __ownKeys, __rt_getProperty, __rt_rejectMethod } from "./object.js";

import { __isPlainObject, __isTypedArray, __typedElementSet } from "./core.js";
import { __rt_toString } from "./core.js";
import { Function$length, Function$name } from "./function.js";
import { __arraySet, __rt_arraySetLength } from "./core.js";
import { __canonicalIndex } from "./util.js";
import { objectDelete, objectGetProperty, objectHasWritableProperty, objectSet, reflectSet, reflectHas as reflHas } from "lith:internal:runtime";
function requireObject(o: unknown, method: string): void {
  if (is.undefined(o) || is.null(o) || is.boolean(o) || is.number(o) || is.string(o) || is.bigint(o)) {
    throw new TypeError(str.concat(str.concat("Reflect.", method), " called on non-object"));
  }
}

// Reflect.get(o, key): own data properties and special cases; anything else gives undefined
export function Reflect$get(o: unknown, key: unknown, named = false): unknown {
  requireObject(o, "get");
  const k = __rt_toString(key);
  if (is.array(o)) return __rt_getProperty(o, k);
  if (__isTypedArray(o) && __canonicalIndex(k) >= 0) return __objGet(o, k);
  if (is.function(o)) {
    if (str.equals(k, "name")) return Function$name(o);
    if (str.equals(k, "length")) return Function$length(o);
    return __rt_getProperty(o, k); // static members of a class value
  }
  if (str.equals(k, "size")) {
    if (__isMap(o)) return o.size;
    if (__isSet(o)) return o.size;
  }
  if (named) return objectGetProperty(o, k);
  return __rt_getProperty(o, k);
}

// A literal-key write to an instance member uses the compiler's named setter and field type check.
export function __rt_reflectHasMember(o: unknown, key: string): boolean {
  // plain objects (literals, dictionaries) take the generic write in Reflect$set, which answers false for a key that cannot be written;
  // so does a key without a writable slot (a getter-only accessor, a frozen instance: Reflect$set answers false)
  return !is.array(o) && !is.function(o) && !__isPlainObject(o) && objectHasWritableProperty(o, key);
}

// Reflect.set(o, key, value): arrays (index, length; rules of an ordinary write, deviation #3) and dictionaries; other objects are written by the constant-key lowering (see the file header),
// and here (non-constant key) throw TypeError
export function Reflect$set(o: unknown, key: unknown, value: unknown): boolean {
  requireObject(o, "set");
  const k = __rt_toString(key);
  if (is.array(o)) {
    const a = o as unknown[];
    if (str.equals(k, "length")) {
      if (!is.number(value)) throw new TypeError("Invalid array length");
      __rt_arraySetLength(a, value as number, 0);
      return true;
    }
    const i = __canonicalIndex(k);
    if (i >= 0) {
      __arraySet(a, i, value);
      return true;
    }
    __rt_rejectMethod(o, k, "Cannot replace the array method '");
    return objectSet(o, k, value);
  }
  if (is.function(o) && (str.equals(k, "name") || str.equals(k, "length"))) return false;
  // The generic keyed write: false for a key that cannot be written (a frozen object, a getter-only accessor, a method) as ES [[Set]] answers.
  if (__isPlainObject(o)) return objectSet(o, k, value);
  if (str.equals(k, "size") && (o instanceof Map || o instanceof Set)) return false; // only a getter
  if (__isTypedArray(o)) {
    const i = __canonicalIndex(k);
    if (i >= 0) {
      __typedElementSet(o, i, value);
      return true; // an index past the end is ignored
    }
  }
  // The checked entry resolves the write once. A rejected slot returns false;
  // Checked-access violations and setter exceptions propagate through Status.
  return reflectSet(o, k, value);
}

// Reflect.has(o, key): own properties, plus prototype accessors / methods on class instances and static members of class values (reflection metadata, with or without @reflect, like JS `in`;
// the operator `in` is still deviation #2: no prototype chain); length of arrays and name / length of functions count
export function Reflect$has(o: unknown, key: unknown): boolean {
  requireObject(o, "has");
  const k = __rt_toString(key);
  if (is.function(o)) return str.equals(k, "name") || str.equals(k, "length") || reflHas(o, k);
  if ((o instanceof Map || o instanceof Set) && str.equals(k, "size")) return true;
  if (__isTypedArray(o) && __canonicalIndex(k) >= 0) return __objHas(o, k);
  return is.array(o) || __isPlainObject(o) ? __objHas(o, k) : reflHas(o, k);
}

// Reflect.ownKeys(o): the own keys in JS order, those that are not enumerable and the well-known symbols too. Of a class value the static methods and accessors are missing.
export function Reflect$ownKeys(o: unknown): string[] {
  requireObject(o, "ownKeys");
  if (is.array(o)) return __arrayKeys(o as unknown[], true);
  const keys = __ownKeys(o, true, true);
  if (!is.function(o)) return keys;
  // A function is born with these.
  const names = __objHas(o, "prototype") ? ["length", "name", "prototype"] : ["length", "name"];
  let i = 0;
  while (i < keys.length && __canonicalIndex(keys[i]!) >= 0) i++;
  return [...keys.slice(0, i), ...names.filter((name) => name === "prototype" || !keys.includes(name)), ...keys.slice(i)];
}

// Reflect.deleteProperty(o, key): true when there is no such own property (as in JS: class accessors and methods are on the prototype, size of Map / Set is a prototype getter);
// data properties of uniform objects (literals, dictionaries, class instances) are deleted by own_delete of crates/lith-runtime/src/object/ext.rs (the slot gets VAL_HOLE or the ext key is removed); those that cannot be deleted
// (read-only or non-configurable fields, raw scalar slots) give false (as JS Reflect.deleteProperty on non-configurable properties); length of an array gives false (as in JS).
// Arrays are dense without holes, and name / length of functions and static members of class values are fixed slots: deleting these throws TypeError (never silently differ from JS)
export function Reflect$deleteProperty(o: unknown, key: unknown): boolean {
  requireObject(o, "deleteProperty");
  const k = __rt_toString(key);
  if (is.array(o) && str.equals(k, "length")) return false;
  if (!Object$hasOwn(o, k)) return true;
  // Constructor shadows live in the extension table. Fixed function slots still reject deletion.
  if (is.function(o) && !str.equals(k, "length") && !str.equals(k, "name") && objectDelete(o, k)) return true;
  if (!is.function(o) && (!is.array(o) || __canonicalIndex(k) < 0)) return objectDelete(o, k);
  throw new TypeError(str.concat(str.concat("Cannot delete property '", k), "' (arrays are dense and function slots are fixed)"));
}

// Object.hasOwn(o, key): own properties: keys of Object.keys, length of arrays, length / name of functions, and a class value's
// own static members and prototype (class values and `function` declarations / expressions);
// class accessors and methods are on the prototype and do not count (as in JS). null / undefined o throws TypeError; strings have indices and length, other primitives have no own properties
export function Object$hasOwn(o: unknown, key: unknown): boolean {
  if (is.undefined(o) || is.null(o)) throw new TypeError("Cannot convert undefined or null to object");
  const k = __rt_toString(key);
  if (is.string(o)) {
    if (str.equals(k, "length")) return true;
    const i = __canonicalIndex(k);
    return i >= 0 && i < str.len(o as string);
  }
  if (is.boolean(o) || is.number(o) || is.bigint(o)) return false;
  // a class value's own statics and `prototype` (not the inherited statics: they are the parent's), object/ext.rs own_kind
  if (is.function(o)) return str.equals(k, "name") || str.equals(k, "length") || __objHas(o, k);
  return __objHas(o, k);
}

// Reflect.apply(f, thisArg, args): f must be callable and args an array; calls with the actual argument list (as f.apply).
// thisArg is the callee's this (a FLAG_CALL_THIS call; a function that does not use this takes any thisArg, and method values that need a receiver have their type checked at the call site and again at the closure entry)
export function Reflect$apply(f: unknown, thisArg: unknown, args: unknown): unknown {
  if (!is.function(f)) throw new TypeError(str.concat(__rt_toString(f), " is not a function"));
  if (!is.array(args)) throw new TypeError("CreateListFromArrayLike called on non-object");
  return (f as (this: unknown, ...a: unknown[]) => unknown).call(thisArg, ...(args as unknown[]));
}

// Shared dynamic copy for writable reflective targets. The source subset requires direct calls
// (TSS1067), whose fixed-shape fields and accessors are lowered at the call site in t5-containers.
export function __lib_Object$assign<T extends {}>(target: T, ...sources: unknown[]): T {
  requireObject(target, "assign");
  for (const source of sources) {
    if (is.null(source) || is.undefined(source)) continue;
    const keys = __copyKeys(source);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      const value = is.string(source) ? str.slice(source as string, i, i + 1) : Reflect$get(source, key);
      if (!Reflect$set(target, key, value)) throw new TypeError("Object.assign cannot write property " + key);
    }
  }
  return target;
}

export {
  requireObject as __rt_reflectRequireObject,
  Object$hasOwn as __lib_Object$hasOwn,
  Reflect$apply as __lib_Reflect$apply,
  Reflect$deleteProperty as __lib_Reflect$deleteProperty,
  Reflect$get as __lib_Reflect$get,
  Reflect$has as __lib_Reflect$has,
  Reflect$ownKeys as __lib_Reflect$ownKeys,
  Reflect$set as __lib_Reflect$set,
};

class ReflectNamespace {
  get "@@toStringTag"(): string { return "Reflect"; }
  toString(): string { return "[object Reflect]"; }
  get<T>(target: unknown, key: string | number): T { return Reflect$get(target, key) as T; }
  set(target: unknown, key: string | number, value: unknown): boolean { return Reflect$set(target, key, value); }
  has(target: unknown, key: string | number): boolean { return Reflect$has(target, key); }
  deleteProperty(target: unknown, key: string | number): boolean { return Reflect$deleteProperty(target, key); }
  ownKeys(target: unknown): string[] { return Reflect$ownKeys(target); }
  apply<T>(target: unknown, receiver: unknown, args: readonly unknown[]): T { return Reflect$apply(target, receiver, args) as T; }
}
export const __lib_Reflect = new ReflectNamespace();
