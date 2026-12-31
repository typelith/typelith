import { arr, const as abi, is, str } from "lith:internal:core";
// Object reflection on top of the runtime's own-property entries (object/ext.rs; TypeInfo.members is the single
// source): Object.keys / values / entries, and the shared "own enumerable properties" view used by console.log and
// JSON.stringify.
//
// What counts as own enumerable string-keyed properties (as in JS):
//   - object literals and class instances (the unified Object): the static keys of the compiled layout (literal
//     members in JS key order; class fields in layout order, base class fields first) that were not deleted, then the
//     keys added later (the object's ext table, insertion order); canonical array indices first, ascending
//     (lithrt_object_own_keys). A class's methods and accessors are on the prototype in JS: not own,
//   - arrays: the index strings "0".."n-1", then named extensions in insertion order,
//   - Map, Promise and the other classes of the library: the keys a program added, and the fields of its subclass. What such a class
//     keeps for itself has no member row; an Error's own properties are the ones written (`message` / `cause` are not enumerable),
//   - primitives and functions: none.

import { Error, ReferenceError, TypeError, __rt_throwTypeError } from "./errors.js";
import { __isPlainObject, __isPrimitive } from "./core.js";
import { __objectTag, __className, __isTypedArray, __typedElementGet, __typedElementSet, __rt_toString } from "./core.js";
import { __numberToString } from "../numbers/numconv.js";
import { __TypedArray } from "../binary/buffer.js";
import { Object$hasOwn } from "./reflect.js";
import { __strictEquals } from "./equality.js";
import { __canonicalIndex, __isPrimitiveOrFunction } from "./util.js";

import { objectExtGet, objectSpreadSet, objectHasProperty, objectHasWritableProperty, objectDelete, objectFreeze, objectIsFrozen, objectGetOwn, objectGetProperty, objectOwnEntries, objectOwnKeys, objectOwnKind, objectSet, objectShadowsAny, reflectGet, reflectSet } from "lith:internal:runtime";

// A new plain object (`{}`: no static slots; every key goes to its ext table) — what JSON.parse, structuredClone
// and the Intl resolvedOptions build key by key.
export function __newObject(): Record<string, unknown> {
  return {};
}

const NO_KEYS: string[] = [];

// Array length was created before any named property and is non-enumerable.
export function __arrayKeys(o: unknown[], includeLength: boolean): string[] {
  const n = arr.len(o);
  const extra = objectOwnKeys(o, false, false);
  const start = includeLength ? n + 1 : n;
  const r = arr.alloc(start + arr.len(extra)) as string[];
  for (let i = 0; i < n; i++) arr.set(r, i, __numberToString(i));
  if (includeLength) arr.set(r, n, "length");
  for (let i = 0; i < arr.len(extra); i++) arr.set(r, start + i, arr.get(extra, i));
  return r;
}

// A TypedArray's element count is its internal [[ArrayLength]] (0 once detached), never a public "length" lookup: a subclass
// getter or an own "length" property must not change which indices are own keys.
export function typedLength(o: unknown): number {
  return __TypedArray.__length(o as __TypedArray);
}

// TypedArrays expose their integer indices "0".."length-1" as own enumerable keys, then their named ext keys.
function typedArrayKeys(o: unknown, extra: string[]): string[] {
  const n = typedLength(o);
  const r = arr.alloc(n + arr.len(extra)) as string[];
  for (let i = 0; i < n; i++) arr.set(r, i, __numberToString(i));
  for (let i = 0; i < arr.len(extra); i++) arr.set(r, n + i, arr.get(extra, i));
  return r;
}

// Own enumerable property names in JS order (a new array).
export function __objKeys(o: unknown): string[] {
  if (__isPrimitive(o)) return NO_KEYS;
  return is.array(o) ? __arrayKeys(o as unknown[], false) : __ownKeys(o, false, false);
}

/** The own keys of an object that is no array, with the well-known symbols (`symbols`) and those that are not enumerable (`hidden`). */
export function __ownKeys(o: unknown, symbols: boolean, hidden: boolean): string[] {
  const keys = objectOwnKeys(o, symbols, hidden) as string[];
  return __isTypedArray(o) ? typedArrayKeys(o, keys) : keys;
}

// The value of own property keys[i], keys = __objKeys(o).
export function __objValue(o: unknown, keys: string[], i: number): unknown {
  if (is.array(o) && i < arr.len(o as unknown[])) return arr.get(o as unknown[], i);
  if (__isTypedArray(o) && i < typedLength(o)) return __typedElementGet(o, i);
  return objectGetOwn(o, arr.get(keys, i) as string);
}

// Own property `key` (undefined when absent): an object's static slot, ext key, object literal method, or what its
// getter returns (lithrt_object_get_own); an array's or typed array's index or named key.
export function __objGet(o: unknown, key: string): unknown {
  if (is.array(o)) {
    if (str.equals(key, "length")) return arr.len(o as unknown[]);
    const i = __canonicalIndex(key);
    if (i >= 0) return i < arr.len(o as unknown[]) ? arr.get(o as unknown[], i) : undefined;
  } else if (__isTypedArray(o)) {
    const i = __canonicalIndex(key);
    if (i >= 0) return i < typedLength(o) ? __typedElementGet(o, i) : undefined;
  }
  return objectGetOwn(o, key);
}

// Only `in` includes the built-in Error defaults. Neither probe runs a getter.
function hasKey(o: unknown, key: string, includeInherited: boolean): boolean {
  if (is.array(o)) {
    if (str.equals(key, "length")) return true;
    const i = __canonicalIndex(key);
    if (i >= 0) return i < arr.len(o as unknown[]);
  } else if (__isTypedArray(o)) {
    const i = __canonicalIndex(key);
    if (i >= 0) return i < typedLength(o);
  }
  const kind = objectOwnKind(o, key);
  return kind !== abi.OWN_ABSENT && kind !== abi.OWN_NOT_OBJECT && (includeInherited || kind !== abi.OWN_INHERITED);
}

export function __objHas(o: unknown, key: string): boolean {
  return hasKey(o, key, false);
}

// Own property `key` as console.log shows an accessor: 1 = [Getter], 2 = [Setter],
// 3 = [Getter/Setter]; 0 for a data property. Never runs a getter.
export function __objAccessor(o: unknown, key: string): number {
  if (is.array(o)) return 0;
  const kind = objectOwnKind(o, key);
  return kind === abi.OWN_NOT_OBJECT ? 0 : (kind & (abi.OWN_GETTER | abi.OWN_SETTER)) >> 1;
}

// Constructor name for display: "" for plain objects (literals, JSON.parse's objects), the class name
// for class instances.
export function __objClassName(o: unknown): string {
  if (__isPrimitiveOrFunction(o) || is.array(o)) return "";
  return __className(o);
}

// Strings have their indices as own enumerable keys (and characters as values); other
// primitives have none.
function stringKeys(s: string): string[] {
  const n = str.len(s);
  const r = arr.alloc(n) as string[];
  for (let i = 0; i < n; i++) arr.set(r, i, __numberToString(i));
  return r;
}

export function ObjectCtor$keys(o: unknown): string[] {
  if (is.string(o)) return stringKeys(o as string);
  // __objKeys gives a new array, except the shared empty one
  const keys = __objKeys(o);
  return keys === NO_KEYS ? arr.alloc(0) as string[] : keys;
}

// An object with member rows: [k0, v0, k1, v1, …] from one runtime call (lithrt_object_own_entries: no lookup
// per key); undefined where __objKeys answers itself (primitives, arrays).
export function __ownEntriesFlat(o: unknown): unknown[] | undefined {
  if (__isPrimitive(o) || is.array(o) || __isTypedArray(o)) return undefined;
  return objectOwnEntries(o);
}

// Compact the fresh runtime snapshot in place. Each write is behind the next unread key.
// Indexed elements precede named array properties and need no intermediate key array.
function ownItems(o: unknown, pairs: boolean): unknown[] {
  const text = is.string(o);
  const array = is.array(o);
  const typed = __isTypedArray(o);
  const n = text ? str.len(o as string) : array ? arr.len(o as unknown[]) : typed ? typedLength(o) : 0;
  const flat = array || typed ? objectOwnEntries(o) : __ownEntriesFlat(o);
  const count = flat === undefined ? 0 : arr.len(flat) / 2;
  const out = n === 0 && flat !== undefined ? flat : arr.alloc(n + count);
  for (let i = 0; i < n; i++) {
    const value = text ? str.slice(o as string, i, i + 1) : typed ? __typedElementGet(o, i) : arr.get(o as unknown[], i);
    arr.set(out, i, pairs ? [__numberToString(i), value] : value);
  }
  if (flat !== undefined) {
    for (let i = 0; i < count; i++) {
      const value = arr.get(flat, 2 * i + 1);
      arr.set(out, n + i, pairs ? [arr.get(flat, 2 * i), value] : value);
    }
    if (n === 0) arr.setLen(out, count);
  }
  return out;
}

export function ObjectCtor$values(o: unknown): unknown[] {
  return ownItems(o, false);
}

export function ObjectCtor$entries(o: unknown): [string, unknown][] {
  return ownItems(o, true) as [string, unknown][];
}

// `key in o` (o is an object: the frontend only accepts `in` where tsc does). Own properties
// as above, plus an array's `length` and its indices and built-in Error defaults
// (`name` / `message` / `cause`). The methods and accessors of a class, an array and a function are found too, as on JS's prototype chain; Object.prototype's names are not.
export function __rt_in(key: string, o: unknown): boolean {
  if (__isPrimitive(o)) {
    throw new TypeError(str.concat(str.concat(str.concat("Cannot use 'in' operator to search for '", key), "' in "), __rt_toString(o)));
  }
  if (hasKey(o, key, true) || is.function(o) && isFunctionMethod(key)) return true;
  // `constructor` has no row of its own in the table of a class
  return objectHasProperty(o, key) || (key === "constructor" && !is.function(o) && !__isPlainObject(o));
}

// `Object` as a value. It is a function like `Array`, so every read gives the same one; `Object(x)` is not in the declarations.
function ObjectCtor$call(value?: unknown): unknown {
  if (is.undefined(value) || is.null(value)) return {};
  if (__isPrimitive(value)) throw new TypeError("Object() of a primitive value is not supported");
  return value;
}

// Lith's empty dictionary already has no prototype chain. Only the
// null-prototype overload is supported, with no property descriptors.
export function ObjectCtor$create<T>(prototype: null): Record<string, T> {
  if (prototype !== null) throw new TypeError("Only null prototypes are supported");
  return {};
}

export function ObjectCtor$freeze<T>(o: T): T {
  if (__isTypedArray(o) && typedLength(o) > 0) throw new TypeError("Cannot freeze array buffer views with elements");
  objectFreeze(o);
  return o;
}

// Object.isFrozen: whether Object.freeze was called on o, which turns off every write of its own fields, elements and keys
// (not #private ones); what a Map holds can still change. Nothing else makes an object non-extensible.
export function ObjectCtor$isFrozen(o: unknown): boolean {
  return objectIsFrozen(o);
}

// Object.is: SameValue (NaN equals NaN, +0 and -0 differ)
export function ObjectCtor$is(a: unknown, b: unknown): boolean {
  if (is.number(a) && is.number(b)) {
    const x = a as number;
    const y = b as number;
    if (x !== x) return y !== y;
    if (x === 0 && y === 0) return 1 / x === 1 / y;
    return x === y;
  }
  return __strictEquals(a, b);
}

// `delete o[key]` / `delete o.key` (strict mode): true, or a TypeError for a key that cannot be deleted (a method /
// accessor, a field whose type excludes undefined, a number / boolean slot: object/ext.rs own_delete).
export function __rt_deleteProperty(o: unknown, key: string): boolean {
  if (objectDelete(o, key)) return true;
  const cls = __objClassName(o);
  throw new TypeError(str.concat(str.concat(str.concat(str.concat("Cannot delete property '", key), "' of #<"), str.len(cls) > 0 ? cls : "Object"), ">"));
}

// `o[key] = value` for a dynamic key: the unified Object's static slot or ext key; a
// key that cannot be written (a read-only object, a method / accessor, a number / boolean slot given another kind of
// value) throws TypeError.
export function __objSet(o: unknown, key: string, value: unknown): void {
  if (is.array(o)) __rt_rejectMethod(o, key, "Cannot replace the array method '");
  if (!objectSet(o, key, value)) {
    throw new TypeError(str.concat(str.concat(str.concat("Cannot assign to property '", key), "' of "), __rt_toString(o)));
  }
}

// Snapshot keys, then recheck presence and read each value immediately before
// writing it. An earlier getter or target setter can change the next property.
export function __copyKeys(source: unknown): string[] {
  if (is.string(source)) return stringKeys(source as string);
  return __isPrimitive(source) || is.array(source) ? __objKeys(source) : __ownKeys(source, true, false);
}

// A super write can shadow a prototype method or an inherited static. Keep the
// normal compiled lookup as the fallback (including its reachability edges).
export function __rt_shadowed(o: unknown, key: string): boolean {
  // Most programs never shadow a member: the probe is then one flag load (the runtime's inline entry).
  if (!objectShadowsAny()) return false;
  const kind = objectOwnKind(o, key);
  return kind === abi.OWN_INHERITED || kind === abi.OWN_DATA;
}

export function __rt_shadowRead(o: unknown, key: string, fallback: unknown): unknown {
  if (!objectShadowsAny()) return fallback;
  const kind = objectOwnKind(o, key);
  if (kind === abi.OWN_INHERITED) return objectExtGet(o, key);
  return kind === abi.OWN_DATA ? objectGetOwn(o, key) : fallback;
}

// OrdinarySetWithOwnDescriptor for static data. Check the lookup chain before
// defining on the actual receiver (which may already have an own descriptor).
export function __rt_staticDataSet(receiver: unknown, key: string, value: unknown, base: unknown): void {
  if (!objectHasWritableProperty(is.undefined(base) ? receiver : base, key)) {
    throw new TypeError(str.concat("Cannot assign to property ", key));
  }
  __rt_spreadSet(receiver, key, value, -1);
}

export function __rt_spreadSet(target: unknown, key: string, value: unknown, preceding: number): void {
  if (!objectSpreadSet(target, key, value, preceding)) throw new TypeError(str.concat("Cannot define property ", key));
}

export function __rt_copyDataProperties(target: unknown, source: unknown, preceding = -1, excluded?: string[]): void {
  if (is.null(source) || is.undefined(source)) return;
  const keys = __copyKeys(source);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    if (excluded !== undefined && excluded.includes(key)) continue; // not even read: its getter must not run
    if (!is.string(source) && !__objHas(source, key)) continue;
    const value = is.string(source) ? str.slice(source as string, i, i + 1) : __objValue(source, keys, i);
    if (preceding < 0) __objSet(target, key, value);
    else __rt_spreadSet(target, key, value, preceding);
  }
}

// `for (k in o)` on a non-dictionary value: the keys and order of Object.keys (index strings for arrays and strings), in a new array (mutating the object in the loop has no effect);
// null / undefined and other primitives have no keys (JS's for...in does not throw on null / undefined). There is no prototype chain: class methods and accessors are not enumerable anyway.
export function __rt_forInKeys(o: unknown): string[] {
  if (is.null(o) || is.undefined(o)) return arr.alloc(0) as string[];
  return ObjectCtor$keys(o);
}

// Whether a for-in still visits `key`, one of the keys __rt_forInKeys gave: an earlier round may have deleted it. A primitive keeps its keys.
export function __rt_forInHas(key: string, o: unknown): boolean {
  return __isPrimitive(o) || hasKey(o, key, true);
}

// `o[key]` / `o[key] = value` for a dynamic key on an object with a string index signature.
export function __rt_getProperty(o: unknown, key: string): unknown {
  // Class member operations use the same checked trampolines as computed Reflect.get/set.
  if (__isPlainObject(o)) return objectGetOwn(o, key);
  const value = is.array(o) ? __objGet(o, key) : reflectGet(o, key);
  if (is.undefined(value)) {
    if (is.array(o)) __rt_rejectMethod(o, key, UNREADABLE);
    else if (is.function(o) && isFunctionMethod(key) && !objectHasProperty(o, key)) refuseMethod(UNREADABLE, key);
  }
  return value;
}
export function __rt_setProperty(o: unknown, key: string, value: unknown): unknown {
  // A string-indexed dictionary can also be a class instance. Its own data
  // slots and extension keys use the checked data write (readonly, freeze,
  // and slot-type checks), a field that still has its default as well (`name` of an error). Keep methods, accessors and
  // statics on the checked trampolines.
  if (__isPlainObject(o) || is.array(o) || (!is.function(o) &&
      ((objectOwnKind(o, key) & (abi.OWN_DATA | abi.OWN_INHERITED)) !== 0 || !objectHasProperty(o, key)))) __objSet(o, key, value);
  else if (!reflectSet(o, key, value)) throw new TypeError(str.concat("Cannot assign to property ", key));
  return value;
}

// `o[i]` / `o[i] = value` for a dynamic number key on a receiver that is not statically an array or a string
// (`ArrayLike<T>`, numeric index signatures, unions such as `string | string[]` or `number[] | { 0: number }`): an array
// or a string at run time takes the element access (the same as a statically typed `a[i]`: out of range or not an
// integer reads undefined, an array write follows the array write rules, a string's elements are read-only), a typed array the
// typed element access (conversion on write; BUGS6); any other object
// the property named ToString(i), including a class accessor on the prototype.
export function __rt_getElement(o: unknown, i: number): unknown {
  if (is.array(o)) return (o as unknown[])[i];
  if (is.string(o)) return (o as string)[i];
  if (__isTypedArray(o)) return __typedElementGet(o, i);
  return objectGetProperty(o, __rt_toString(i));
}
export function __rt_setElement(o: unknown, i: number, value: unknown): unknown {
  if (is.array(o)) {
    (o as unknown[])[i] = value;
    return value;
  }
  if (is.string(o)) {
    const head = str.concat(str.concat("Cannot assign to read only property '", __numberToString(i)), "' of string '");
    throw new TypeError(str.concat(str.concat(head, o as string), "'"));
  }
  if (__isTypedArray(o)) {
    __typedElementSet(o, i, value);
    return value;
  }
  __objSet(o, __rt_toString(i), value);
  return value;
}

// `const { a, ...rest } = source` when source is not a closed object type: a new plain object with the own enumerable
// keys of source in JS order, except the destructured ones.
export function __rt_objectRest(source: unknown, excluded: string[]): Record<string, unknown> {
  // a literal, not __newObject(): the shadow-write analysis sees the copy's target is fresh
  const result: Record<string, unknown> = {};
  __rt_copyDataProperties(result, source, -1, excluded);
  return result;
}

// The methods of Function.prototype as values: `f.call` on a receiver that is a function only at run time. A call on a function type is lowered in place.
type AnyFunction = (this: unknown, ...args: unknown[]) => unknown;
function Function$call(self: unknown, receiver?: unknown, ...args: unknown[]): unknown {
  return (self as AnyFunction).call(receiver, ...args);
}
function Function$apply(self: unknown, receiver?: unknown, args?: unknown[] | null): unknown {
  return is.undefined(args) || is.null(args) ? (self as AnyFunction).call(receiver) : (self as AnyFunction).apply(receiver, args as unknown[]);
}
function Function$bind(self: unknown, receiver?: unknown, ...args: unknown[]): unknown {
  return (self as AnyFunction).bind(receiver, ...args);
}
export {
  Function$apply as __lib_CallableFunction$prototype$apply,
  Function$bind as __lib_CallableFunction$prototype$bind,
  Function$call as __lib_CallableFunction$prototype$call,
};

/** The methods of every function. Each function has its own row in the table of types, so there is none that could hold them. */
function isFunctionMethod(key: string): boolean { return key === "call" || key === "apply" || key === "bind"; }

const UNREADABLE = "A computed key cannot read the method '";
function refuseMethod(what: string, key: string): never { return __rt_throwTypeError(str.concat(str.concat(what, key), "'")); }

/**
 * Refuses a computed key that names a method of an array. A call `a.pop()` is bound to the library's function, so an own property of that name
 * would be seen by some calls only, and which functions a computed key reads is known too late to keep them in the program.
 */
export function __rt_rejectMethod(o: unknown, key: string, what: string): void {
  if (objectHasProperty(o, key) && objectOwnKind(o, key) !== abi.OWN_DATA) refuseMethod(what, key);
}

export function __objectToString(x: unknown): string {
  if (is.undefined(x)) return "[object Undefined]";
  if (is.null(x)) return "[object Null]";
  if (is.boolean(x)) return "[object Boolean]";
  if (is.number(x)) return "[object Number]";
  if (is.string(x)) return "[object String]";
  if (is.bigint(x)) return "[object BigInt]";
  return __objectTag(x);
}

function toString(this: unknown): string {
  return __objectToString(this);
}

function hasOwnProperty(this: unknown, key: unknown): boolean {
  return Object$hasOwn(this, key);
}

// There is no prototype chain, so only the end of every chain can be asked. An object of `Object.create(null)` is not told from `{}`.
function isPrototypeOf(this: unknown, value: unknown): boolean {
  if (__isPrimitive(value)) return false;
  if (this !== objectPrototype) throw new TypeError("isPrototypeOf works only as a method of Object.prototype");
  return true;
}
function propertyIsEnumerable(this: unknown, key: unknown): boolean {
  return Object$isEnumerable(this, key);
}
function Object$isEnumerable(self: unknown, key: unknown): boolean {
  return Object$hasOwn(self, key) && ObjectCtor$keys(self).includes(__rt_toString(key));
}

/** `this` of a method that Object.prototype has for every object. */
function objectReceiver(value: unknown, name: string): unknown {
  if (__isPrimitive(value)) throw new TypeError("Object.prototype." + name + " of a primitive value is not supported");
  return value;
}

function valueOf(this: unknown): unknown {
  return objectReceiver(this, "valueOf");
}

function toLocaleString(this: unknown): string {
  const value = objectReceiver(this, "toLocaleString"), own = objectGetProperty(value, "toString");
  return __rt_toString(is.function(own) ? (own as AnyFunction).call(value) : value);
}
// One object, which isPrototypeOf knows again
const objectPrototype = ObjectCtor$freeze({ isPrototypeOf, propertyIsEnumerable, toString, toLocaleString, valueOf, hasOwnProperty });

export function __lib_get_Object$prototype(): {
  readonly isPrototypeOf: (this: unknown, value: unknown) => boolean;
  readonly propertyIsEnumerable: (this: unknown, key: unknown) => boolean;
  readonly toLocaleString: (this: unknown) => string;
  readonly valueOf: (this: unknown) => unknown;
  readonly toString: (this: unknown) => string;
  readonly hasOwnProperty: (this: unknown, key: unknown) => boolean;
} {
  return objectPrototype;
}

// The same methods for the tables, which find them for an object at the end of its chain and pass it first.
function Object$hasOwnProperty(self: unknown, key: unknown): boolean { return Object$hasOwn(self, key); }
function Object$toString(self: unknown): string { return __objectToString(self); }
function Object$isPrototypeOf(self: unknown, value: unknown): boolean { return isPrototypeOf.call(self, value); }
function Object$toLocaleString(self: unknown): string { return toLocaleString.call(self); }
function Object$valueOf(self: unknown): unknown { return self; }

export {
  Object$hasOwnProperty as __lib_Object$prototype$hasOwnProperty,
  Object$isEnumerable as __lib_Object$prototype$propertyIsEnumerable,
  Object$isPrototypeOf as __lib_Object$prototype$isPrototypeOf,
  Object$toLocaleString as __lib_Object$prototype$toLocaleString,
  Object$valueOf as __lib_Object$prototype$valueOf,
  Object$toString as __lib_Object$prototype$toString,
  ObjectCtor$call as __lib_Object,
  ObjectCtor$create as __lib_Object$create,
  ObjectCtor$entries as __lib_Object$entries,
  ObjectCtor$freeze as __lib_Object$freeze,
  ObjectCtor$is as __lib_Object$is,
  ObjectCtor$isFrozen as __lib_Object$isFrozen,
  ObjectCtor$keys as __lib_Object$keys,
  ObjectCtor$values as __lib_Object$values,
};

// The module namespace object of module `key` (`import * as M` as a value, `import("./m")`): one per module for the whole
// program, built by `build` on the first use and handed out again afterwards, so `M === M` (BUGS4-4).
// In a cycle of imports the first use can come before the module has set all its exports, and `build`, which reads them, throws;
// `buildLazy` makes the object whose properties are read when they are asked for.
const moduleNamespaces: Record<string, unknown> = {};
export function __rt_moduleNamespace(key: string, build: () => unknown, buildLazy: () => unknown): unknown {
  const hit = __objGet(moduleNamespaces, key);
  if (hit !== undefined) return hit;
  let ns: unknown;
  try {
    ns = build();
  } catch (e) {
    if (!(e instanceof ReferenceError)) throw e;
    ns = buildLazy();
  }
  objectFreeze(ns); // ES: the namespace object is sealed and read-only (writes throw TypeError in strict code)
  __objSet(moduleNamespaces, key, ns);
  return ns;
}

/** Whether `v` is the namespace object of a module, for console.log. */
export function __isModuleNamespace(v: unknown): boolean {
  const keys = __objKeys(moduleNamespaces);
  for (let i = 0; i < arr.len(keys); i++) if (__objGet(moduleNamespaces, arr.get(keys, i) as string) === v) return true;
  return false;
}

export { __isTypedArray as __rt_isTypedArray };
export { ArrayCtor$call as __rt_arrayConstructor } from "../collections/array.js";
