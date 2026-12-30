import { arr, big, const as abi, is, meta, str, f64 } from "lith:internal:core";
// Helpers that the compiler calls by name on the uniform (`unknown`) representation,
// plus String()/Number()/Boolean() conversions.
//
// Inside these helpers we never use `===`, `typeof`, truthiness or template literals on
// `unknown` values: the compiler lowers those to the very helpers defined here. Values are first
// classified with the __isX intrinsics and then cast to their static type.

import { Error, RangeError, TypeError, __errorToString } from "./errors.js";
import { __stringToNumber } from "../numbers/numconv.js";
import { numberToString, objectClassName, objectGetProperty, objectHasProperty, opaqueClassName } from "lith:internal:runtime";

export function __rt_typeof(x: unknown): string {
  if (is.number(x)) return "number";
  if (is.string(x)) return "string";
  if (is.boolean(x)) return "boolean";
  if (is.undefined(x)) return "undefined";
  if (is.function(x)) return "function";
  if (is.bigint(x)) return "bigint";
  return "object";
}

export function __rt_truthy(x: unknown): boolean {
  if (is.boolean(x)) return x as boolean;
  if (is.number(x)) {
    const n = x as number;
    return n === n && n !== 0;
  }
  if (is.string(x)) return str.len(x as string) > 0;
  if (is.undefined(x) || is.null(x)) return false;
  if (is.bigint(x)) return big.toNumber(x as bigint) !== 0;
  return true;
}

export function BooleanCtor$call(x?: unknown): boolean {
  return __rt_truthy(x);
}

// Boolean.prototype.toString / valueOf: declared in lib.es5.d.ts so the checker sees a boolean's members as JS has them
// (weak types like `{ a?: T }` then admit no boolean, `{ toString(): string }` admits booleans).
export function Boolean$toString(self: boolean): string {
  return self ? "true" : "false";
}

export function Boolean$valueOf(self: boolean): boolean {
  return self;
}

// The longest string in UTF-16 units, as in V8. The runtime makes no longer one; this gives the error its text.
export function __checkStringLength(length: number): void {
  if (length > 536870888) throw new RangeError("Invalid string length");
}

// Generic: the caller passes its array with its own type; it is only read here
export function __arrayJoin<T>(a: T[], sep: string, n = arr.len(a)): string {
  if (n === 0 || (activeArrays !== null && isActive(a as unknown[]))) return "";
  // A prefix of primitive strings needs no conversion. Snapshot it before the first
  // non-string conversion, which may run user code and mutate the input array.
  let parts: unknown[] = a;
  let copied = false;
  const sepLen = str.len(sep);
  let total = sepLen * (n - 1);
  let ascii = sepLen === 0 || str.isAscii(sep);
  let depth = -1;
  try {
    for (let i = 0; i < n; i++) {
      const v = arr.get(a, i);
      let s: string;
      if (is.string(v)) {
        s = v as string;
      } else {
        if (!copied && n > 1) {
          parts = arr.alloc(n);
          for (let j = 0; j < i; j++) arr.set(parts, j, arr.get(a, j));
          copied = true;
        }
        if (depth < 0 && !__isPrimitive(v)) {
          const chain = activeArrays ??= [];
          depth = arr.len(chain);
          arr.push(chain, a);
        }
        s = is.undefined(v) || is.null(v) ? "" : __rt_toString(v);
      }
      if (n === 1) return s;
      if (copied) arr.set(parts, i, s);
      total += str.len(s);
      if (ascii && !str.isAscii(s)) ascii = false;
    }
  } finally {
    if (depth >= 0) {
      arr.setLen(activeArrays!, depth);
      if (depth === 0) activeArrays = null;
    }
  }
  // Straight into a string of the final length (P-B): no byte buffer, no second copy. Nothing between the allocation
  // and the last write allocates or reads the result (the conversions above are done).
  if (total === 0) return "";
  __checkStringLength(total);
  const out = ascii ? str.allocAscii(total) : str.allocUnits(total);
  let p = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0 && sepLen > 0) {
      if (ascii) str.writeAscii(out, p, sep, 0, sepLen);
      else str.writeUnits(out, p, sep, 0, sepLen);
      p += sepLen;
    }
    const s = arr.get(parts, i) as string;
    const len = str.len(s);
    if (ascii) str.writeAscii(out, p, s, 0, len);
    else str.writeUnits(out, p, s, 0, len);
    p += len;
  }
  return out;
}

export function __isTypedArray(x: unknown): boolean {
  return meta.stdBrand(x) === abi.BRAND_TYPED_ARRAY;
}
type NumericView = Int8Array | Uint8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array;
export function __typedElementGet(x: unknown, i: number): unknown {
  return (x as NumericView)[i];
}
export function __typedElementSet(x: unknown, i: number, v: unknown): void {
  (x as NumericView)[i] = __toNumber(v);
}
export function __weakBrand(x: unknown): string | null {
  const b = meta.stdBrand(x);
  return b === abi.BRAND_WEAK_MAP ? "WeakMap" : b === abi.BRAND_WEAK_SET ? "WeakSet" : null;
}
export function __dateString(x: unknown, inspect: boolean): string | null {
  if (meta.stdBrand(x) !== abi.BRAND_DATE) return null;
  if (inspect) {
    const getTime = (x as { getTime: (this: unknown) => number }).getTime;
    const t = getTime.call(x);
    if (t !== t) return "Invalid Date";
  }
  const date = x as { toISOString: (this: unknown) => string; toString: (this: unknown) => string };
  const method = inspect ? date.toISOString : date.toString;
  return method.call(x);
}
export function __regexpInspect(x: unknown): string | null {
  if (meta.stdBrand(x) !== abi.BRAND_REGEXP) return null;
  return "/" + (objectGetProperty(x, "source") as string) + "/" + (objectGetProperty(x, "flags") as string);
}
// [the type name, the first `limit` elements, the length]
export function __typedArrayInspect(x: unknown, limit: number): unknown[] | null {
  if (!__isTypedArray(x)) return null;
  const length = objectGetProperty(x, "length") as number;
  const at = (x as { at: (this: unknown, index: number) => unknown }).at;
  const count = length < limit ? length : limit;
  const values = arr.alloc(count) as unknown[];
  for (let i = 0; i < count; i++) arr.set(values, i, at.call(x, i));
  return [objectGetProperty(x, "@\x01toStringTag"), values, length];
}

export function __rt_toString(x: unknown): string {
  if (is.string(x)) return x as string;
  if (is.number(x)) return numberToString(x as number, 10);
  if (is.boolean(x)) return (x as boolean) ? "true" : "false";
  if (is.undefined(x)) return "undefined";
  if (is.null(x)) return "null";
  if (is.bigint(x)) return big.toString(x as bigint, 10);
  const method = objectGetProperty(x, "@\x01toPrimitive");
  if (!(is.null(method) || is.undefined(method))) return __rt_toString(callPrimitiveMethod(x, method, "string"));
  return ordinaryString(x);
}

/** What is reported of an uncaught value: its text, and for an error the frames of its `stack` below. */
export function __rt_uncaughtText(x: unknown): string {
  const text = __rt_toString(x);
  if (!(x instanceof Error)) return text;
  try {
    const stack = x.stack;
    return stack === undefined ? text : withFrames(text, stack);
  } catch { return text; } // an accessor of the program
}

function withFrames(text: string, stack: string): string {
  const at = str.indexOf(stack, "\n    at ", 0);
  return at < 0 ? text : str.concat(text, str.slice(stack, at, str.len(stack)));
}

function ordinaryString(x: unknown): string {
  if (is.array(x)) return __arrayJoin(x as unknown[], ",");
  if (is.function(x)) return "function () { [native code] }";
  const name = opaqueClassName(x);
  if (is.string(name)) return name as string;
  // the ToPrimitive method probe (S1): the runtime looks the name up in TypeInfo.members (a class's methods included) and
  // the object's ext table, without allocating; a getter runs once
  if (objectHasProperty(x, "toString")) {
    const method = objectGetProperty(x, "toString");
    if (is.function(method)) {
      const own = (method as (this: unknown) => unknown).call(x);
      if (__isPrimitive(own)) return __rt_toString(own);
    }
    // OrdinaryToPrimitive(x, string): a toString that is not callable, or answers with an object, leaves it to valueOf
    const value = objectGetProperty(x, "valueOf");
    if (is.function(value)) {
      const v = (value as (this: unknown) => unknown).call(x);
      if (__isPrimitive(v)) return __rt_toString(v);
    }
    throw new TypeError("Cannot convert object to primitive value");
  }
  return defaultObjectToString(x);
}

// ES6+ built-in tags (Map, Set, Promise, …) act as inherited @@toStringTag and fall back to "Object" when
// shadowed by a non-string @@toStringTag on a subclass; Date and RegExp are true ECMA-262 §20.1.3.6 builtinTags.
export function __brandObjectTag(x: unknown, hasTag: boolean): string {
  const b = meta.stdBrand(x);
  if (b === abi.BRAND_DATE) return "[object Date]";
  if (b === abi.BRAND_REGEXP) return "[object RegExp]";
  if (!hasTag) {
    switch (b) {
      case abi.BRAND_PROMISE: return "[object Promise]";
      case abi.BRAND_WEAK_MAP: return "[object WeakMap]";
      case abi.BRAND_WEAK_REF: return "[object WeakRef]";
      case abi.BRAND_FINALIZATION_REGISTRY: return "[object FinalizationRegistry]";
      case abi.BRAND_ARRAY_BUFFER: return "[object ArrayBuffer]";
      case abi.BRAND_MAP: return "[object Map]";
      case abi.BRAND_SET: return "[object Set]";
      case abi.BRAND_WEAK_SET: return "[object WeakSet]";
      case abi.BRAND_SHARED_ARRAY_BUFFER: return "[object SharedArrayBuffer]";
      case abi.BRAND_DATA_VIEW: return "[object DataView]";
    }
  }
  return "[object Object]";
}

// The inherited default, without looking up or invoking an overridden toString again.
// Numeric OrdinaryToPrimitive uses this only when the property is absent.
function defaultObjectToString(x: unknown): string {
  if (is.array(x)) return __arrayJoin(x as unknown[], ",", arr.len(x as unknown[]));
  if (is.function(x)) return "function () { [native code] }";
  if (x instanceof Error) return __errorToString(x);
  const hasTag = objectHasProperty(x, "@\x01toStringTag");
  if (hasTag) {
    const tag = objectGetProperty(x, "@\x01toStringTag");
    if (is.string(tag)) return str.concat(str.concat("[object ", tag as string), "]");
  }
  return __brandObjectTag(x, hasTag);
}

// The arrays whose elements are being converted to strings: one of them met again inside itself is "" (as V8). A join or
// encode call made by a user conversion must see the arrays already active in the outer conversion.
let activeArrays: unknown[] | null = null;

function isActive(a: unknown[]): boolean {
  const chain = activeArrays!;
  for (let i = 0; i < arr.len(chain); i++) if (arr.get(chain, i) === a) return true;
  return false;
}

// Local string-hint conversion for encoding APIs; global String conversion is unchanged.
export function __textEncoderString(x: unknown, fallback: (value: unknown) => unknown[]): string {
  if (__isPrimitive(x)) return __rt_toString(x);
  const method = objectGetProperty(x, "@\x01toPrimitive");
  if (!(is.null(method) || is.undefined(method))) return __rt_toString(callPrimitiveMethod(x, method, "string"));
  if (!objectHasProperty(x, "toString")) {
    if (is.array(x)) {
      const array = x as unknown[];
      const chain = activeArrays ??= [];
      if (isActive(array)) return "";
      const depth = arr.len(chain);
      arr.push(chain, x);
      try {
        let result = "";
        const length = arr.len(array);
        for (let i = 0; i < length; i++) {
          if (i > 0) result = str.concat(result, ",");
          const element = arr.get(array, i);
          if (!(is.null(element) || is.undefined(element))) result = str.concat(result, __textEncoderString(element, fallback));
        }
        return result;
      } finally {
        arr.setLen(chain, depth);
        if (depth === 0) activeArrays = null;
      }
    }
    // The fallback reports whether it supplied an inherited default toString result.
    // undefined is a valid primitive result; objects continue to valueOf below.
    const special = fallback(x);
    if (!(arr.get(special, 0) as boolean)) return defaultObjectToString(x);
    const result = arr.get(special, 1);
    if (__isPrimitive(result)) return __rt_toString(result);
  } else {
    const string = objectGetProperty(x, "toString");
    if (is.function(string)) {
      const result = (string as (this: unknown) => unknown).call(x);
      if (__isPrimitive(result)) return __rt_toString(result);
    }
  }
  const value = objectGetProperty(x, "valueOf");
  if (is.function(value)) {
    const result = (value as (this: unknown) => unknown).call(x);
    if (__isPrimitive(result)) return __rt_toString(result);
  }
  throw new TypeError("Cannot convert object to primitive value");
}

// String() is "", String(undefined) "undefined": the rest parameter shows the arity.
export function StringCtor$call(...args: unknown[]): string {
  if (arr.len(args) === 0) return "";
  return __rt_toString(arr.get(args, 0));
}

// ToNumber on the uniform representation.
export function __toNumber(x: unknown): number {
  if (is.number(x)) return x as number;
  if (is.string(x)) return __stringToNumber(x as string);
  if (is.boolean(x)) return (x as boolean) ? 1 : 0;
  if (is.undefined(x)) return 0 / 0;
  if (is.null(x)) return 0;
  if (is.bigint(x)) throw new TypeError("Cannot convert a BigInt value to a number");
  return __toNumber(numericPrimitive(x));
}

// The class name of an object for display ("" for object literals, shapes and builtin objects): the runtime reads it
// from the object's type row (S1). By class name rather than instanceof: an instanceof test would keep the classes in
// every program.
export function __className(x: unknown): string {
  const n = objectClassName(x);
  return is.string(n) ? n as string : "";
}

/** ToPrimitive(x, number) of an object (BigInt() converts objects through it). */
export function __toPrimitiveNumber(x: unknown): unknown {
  return __isPrimitive(x) ? x : numericPrimitive(x);
}

/** String concatenation uses the default hint before converting the primitive to a string. */
export function __rt_toPrimitiveDefault(x: unknown): string {
  if (__isPrimitive(x)) return __rt_toString(x);
  return __rt_toString(numericPrimitive(x, "default"));
}

// A missing method differs from an explicitly undefined / noncallable property (objectHasProperty); the methods are
// called with the object as `this` (`.call(x)`: a class method's entry checks its receiver).
function numericPrimitive(x: unknown, hint: "number" | "default" = "number"): unknown {
  const method = objectGetProperty(x, "@\x01toPrimitive");
  if (!(is.null(method) || is.undefined(method))) return callPrimitiveMethod(x, method, hint);
  if (hint === "default" && meta.stdBrand(x) === abi.BRAND_DATE) return ordinaryString(x);
  // The absent Object.prototype.valueOf returns the receiver, so cannot finish.
  const value = objectGetProperty(x, "valueOf");
  if (is.function(value)) {
    const result = (value as (this: unknown) => unknown).call(x);
    if (__isPrimitive(result)) return result;
  }
  if (!objectHasProperty(x, "toString")) return defaultObjectToString(x);
  const string = objectGetProperty(x, "toString");
  if (is.function(string)) {
    const result = (string as (this: unknown) => unknown).call(x);
    if (__isPrimitive(result)) return result;
  }
  throw new TypeError("Cannot convert object to primitive value");
}

function callPrimitiveMethod(x: unknown, method: unknown, hint: string): unknown {
  if (!is.function(method)) throw new TypeError("Symbol.toPrimitive is not a function");
  const result = (method as (this: unknown, hint: string) => unknown).call(x, hint);
  if (!__isPrimitive(result)) throw new TypeError("Cannot convert object to primitive value");
  return result;
}

// Number() is 0, Number(undefined) NaN: the rest parameter shows the arity. Kept small so it inlines
// and the rest array folds away at every call site: numbers and strings go straight to ToNumber,
// everything else to the out-of-line numberOfValue.
export function NumberCtor$call(...args: unknown[]): number {
  if (arr.len(args) === 0) return 0;
  const v = arr.get(args, 0);
  if (is.number(v) || is.string(v)) return __toNumber(v);
  return numberOfValue(v);
}

export { NumberCtor$call as __lib_call_Number, NumberCtor$call as __lib_Number };

// Number(x) converts a BigInt (ToNumeric, then the BigInt's mathematical value rounded), unlike ToNumber.
// Objects and bigints only; out of line so the inlined fast path stays small.
function numberOfValue(x: unknown): number {
  const v = __isPrimitive(x) ? x : numericPrimitive(x);
  if (is.bigint(v)) return big.toNumber(v as bigint);
  return __toNumber(v);
}

function isArrayIndex(i: number, len: number): boolean {
  return i >= 0 && i < len && f64.trunc(i) === i;
}

export function __arrayGet(a: unknown[], i: number): unknown {
  if (isArrayIndex(i, arr.len(a))) return arr.get(a, i);
  return undefined;
}

// `a.length = n` of user code: the length must be a legal array length (JS throws RangeError). When growing, the new slots are
// holes (read as undefined). The f64 storage of number[] cannot hold undefined, so it first tries "append one undefined":
// reference storage works, f64 storage throws TypeError before the length changes.
// noGrow: when the static type at the assignment is number[] (1) / boolean[] (2), growth is refused by type, so the result does not vary with storage:
// an empty-literal boolean[] and slice / filter copies that do not keep storage (array-keep-storage off or unproven) are eqref storage,
// where the probe write would not fail; the message is the same as for the probe write on f64 / i32 storage
export function __rt_arraySetLength(a: unknown[], n: number, noGrow: number): void {
  if (n !== n >>> 0) throw new RangeError("Invalid array length");
  const len = arr.len(a);
  if (n > len) {
    if (noGrow === 1) throw new TypeError("value is not a number");
    if (noGrow === 2) throw new TypeError("value is not a boolean");
    // Probe write: the slot must exist first (else reference storage traps out of bounds at len); restore the length when f64 / boolean storage throws TypeError
    arr.setLen(a, len + 1);
    try {
      arr.set(a, len, undefined);
    } catch (e) {
      arr.setLen(a, len);
      throw e;
    }
  }
  arr.setLen(a, n);
}

export function __arraySet(a: unknown[], i: number, v: unknown): void {
  const len = arr.len(a);
  if (isArrayIndex(i, len)) {
    arr.set(a, i, v);
    return;
  }
  if (i === len) {
    arr.push(a, v);
    return;
  }
  throw new RangeError(
    str.concat(
      str.concat(str.concat("Array index ", numberToString(i, 10)), " out of range for length "),
      numberToString(len, 10),
    ),
  );
}

export function __errorMessage(e: unknown): string {
  if (e instanceof Error) return __errorToString(e);
  return __rt_toString(e);
}

export {
  BooleanCtor$call as __lib_Boolean,
  BooleanCtor$call as __lib_call_Boolean,
  Boolean$toString as __lib_Boolean$prototype$toString,
  Boolean$valueOf as __lib_Boolean$prototype$valueOf,
  StringCtor$call as __lib_String,
  StringCtor$call as __lib_call_String,
};

export { __toNumber as __rt_toNumber };

// IsLessThan (ECMA-262 §7.2.13) as an ordering of x and y: -1 / 0 / 1, NaN when they are unordered (a NaN, or a string
// StringToBigInt rejects next to a bigint). The front end lowers `a OP b` for OP in < <= > >= to `compare(a, b) OP 0`
// when an operand may hold a bigint beyond the pairs it compares directly. ToPrimitive (hint number) runs on
// x first, then y; two strings compare by UTF-16 code units, every other pair by ToNumeric.
export function __rt_compare(x: unknown, y: unknown): number {
  const px = __toPrimitiveNumber(x), py = __toPrimitiveNumber(y);
  if (is.string(px) && is.string(py)) {
    const a = px as string, b = py as string;
    return a < b ? -1 : b < a ? 1 : 0;
  }
  if (is.bigint(px) && is.string(py)) return compareBigString(px as bigint, py as string, 1);
  if (is.string(px) && is.bigint(py)) return compareBigString(py as bigint, px as string, -1);
  const nx: unknown = is.bigint(px) ? px : __toNumber(px), ny: unknown = is.bigint(py) ? py : __toNumber(py);
  if (is.bigint(nx)) {
    if (is.bigint(ny)) return big.lt(nx as bigint, ny as bigint) ? -1 : big.lt(ny as bigint, nx as bigint) ? 1 : 0;
    return big.cmpNum(nx as bigint, ny as number);
  }
  if (is.bigint(ny)) return 0 - big.cmpNum(ny as bigint, nx as number);
  const a = nx as number, b = ny as number;
  return a < b ? -1 : b < a ? 1 : a === b ? 0 : 0 / 0;
}

// The ordering of bigint n against string s (sign 1) or of s against n (sign -1).
function compareBigString(n: bigint, s: string, sign: number): number {
  const parsed = big.tryParse(s);
  if (!is.bigint(parsed)) return 0 / 0;
  const m = parsed as bigint;
  return big.lt(n, m) ? 0 - sign : big.lt(m, n) ? sign : 0;
}

export function __isPrimitive(x: unknown): boolean {
  return is.number(x) || is.string(x) || is.boolean(x) || is.undefined(x) || is.null(x) || is.bigint(x);
}

export function __isPlainObject(o: unknown): boolean {
  return meta.isPlainObject(o);
}
