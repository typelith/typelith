// Built-in namespace objects used as values: `Array.isArray(Math)`,
// `return JSON`, `f(Math)` with a parameter of type `Math`, `const I = Intl`. The compiler resolves a member of the global itself statically (`Math.floor(x)`
// -> `Math$floor(x)`, `I.NumberFormat` -> the Intl.NumberFormat class through the const alias). Through any other expression the object
// is asked at run time, so it has the functions and constants as members (a program keeps those whose names it reads this way). They are methods and getters of a class because
// the properties of the object are not enumerable. Intl and AsyncContext have only classes, which the object does not carry.
// The object names itself as the built-in does (`String(Math)` is "[object Math]", its Symbol.toStringTag). Every lib namespace with
// values has one (tools/codegen/std-bindings.mjs requires it); Temporal's is in temporal.ts, Reflect's in reflect.ts.

import {
  Math$E, Math$LN10, Math$LN2, Math$LOG10E, Math$LOG2E, Math$PI, Math$SQRT1_2, Math$SQRT2, Math$abs, Math$acos, Math$acosh, Math$asin, Math$asinh,
  Math$atan, Math$atan2, Math$atanh, Math$cbrt, Math$ceil, Math$clz32, Math$cos, Math$cosh, Math$exp, Math$expm1, Math$floor, Math$fround, Math$hypot,
  Math$imul, Math$log, Math$log10, Math$log1p, Math$log2, Math$max, Math$min, Math$pow, Math$random, Math$round, Math$sign, Math$sin, Math$sinh,
  Math$sqrt, Math$tan, Math$tanh, Math$trunc,
} from "../numbers/math.js";
import { JSON$parse, JSON$stringify } from "../serialization/json.js";
import {
  Atomics$add, Atomics$and, Atomics$compareExchange, Atomics$exchange, Atomics$isLockFree, Atomics$load, Atomics$notify, Atomics$or, Atomics$store,
  Atomics$sub, Atomics$wait, Atomics$waitAsync, Atomics$xor,
} from "../collections/atomics.js";

class MathNamespace {
  get "@@toStringTag"(): string { return "Math"; }
  toString(): string { return "[object Math]"; }
  get E(): number { return Math$E; }
  get LN10(): number { return Math$LN10; }
  get LN2(): number { return Math$LN2; }
  get LOG10E(): number { return Math$LOG10E; }
  get LOG2E(): number { return Math$LOG2E; }
  get PI(): number { return Math$PI; }
  get SQRT1_2(): number { return Math$SQRT1_2; }
  get SQRT2(): number { return Math$SQRT2; }
  abs(x: number): number { return Math$abs(x); }
  acos(x: number): number { return Math$acos(x); }
  acosh(x: number): number { return Math$acosh(x); }
  asin(x: number): number { return Math$asin(x); }
  asinh(x: number): number { return Math$asinh(x); }
  atan(x: number): number { return Math$atan(x); }
  atanh(x: number): number { return Math$atanh(x); }
  cbrt(x: number): number { return Math$cbrt(x); }
  ceil(x: number): number { return Math$ceil(x); }
  clz32(x: number): number { return Math$clz32(x); }
  cos(x: number): number { return Math$cos(x); }
  cosh(x: number): number { return Math$cosh(x); }
  exp(x: number): number { return Math$exp(x); }
  expm1(x: number): number { return Math$expm1(x); }
  floor(x: number): number { return Math$floor(x); }
  fround(x: number): number { return Math$fround(x); }
  log(x: number): number { return Math$log(x); }
  log10(x: number): number { return Math$log10(x); }
  log1p(x: number): number { return Math$log1p(x); }
  log2(x: number): number { return Math$log2(x); }
  round(x: number): number { return Math$round(x); }
  sign(x: number): number { return Math$sign(x); }
  sin(x: number): number { return Math$sin(x); }
  sinh(x: number): number { return Math$sinh(x); }
  sqrt(x: number): number { return Math$sqrt(x); }
  tan(x: number): number { return Math$tan(x); }
  tanh(x: number): number { return Math$tanh(x); }
  trunc(x: number): number { return Math$trunc(x); }
  atan2(y: number, x: number): number { return Math$atan2(y, x); }
  hypot(...xs: number[]): number { return Math$hypot(...xs); }
  imul(a: number, b: number): number { return Math$imul(a, b); }
  max(...xs: number[]): number { return Math$max(...xs); }
  min(...xs: number[]): number { return Math$min(...xs); }
  pow(x: number, y: number): number { return Math$pow(x, y); }
  random(): number { return Math$random(); }
}
class JSONNamespace {
  get "@@toStringTag"(): string { return "JSON"; }
  toString(): string { return "[object JSON]"; }
  parse(text: string, reviver?: (this: unknown, key: string, value: unknown) => unknown): unknown { return JSON$parse(text, reviver); }
  stringify(value: unknown, replacer?: ((this: unknown, key: string, value: unknown) => unknown) | (string | number)[] | null, space?: number | string): string | undefined {
    return JSON$stringify(value, replacer, space);
  }
}
class AtomicsNamespace {
  get "@@toStringTag"(): string { return "Atomics"; }
  toString(): string { return "[object Atomics]"; }
  add(ta: unknown, index: unknown, value: unknown): unknown { return Atomics$add(ta, index, value); }
  and(ta: unknown, index: unknown, value: unknown): unknown { return Atomics$and(ta, index, value); }
  compareExchange(ta: unknown, index: unknown, expected: unknown, replacement: unknown): unknown { return Atomics$compareExchange(ta, index, expected, replacement); }
  exchange(ta: unknown, index: unknown, value: unknown): unknown { return Atomics$exchange(ta, index, value); }
  isLockFree(size: unknown): boolean { return Atomics$isLockFree(size); }
  load(ta: unknown, index: unknown): unknown { return Atomics$load(ta, index); }
  notify(ta: unknown, index: unknown, count?: unknown): unknown { return Atomics$notify(ta, index, count); }
  or(ta: unknown, index: unknown, value: unknown): unknown { return Atomics$or(ta, index, value); }
  store(ta: unknown, index: unknown, value: unknown): unknown { return Atomics$store(ta, index, value); }
  sub(ta: unknown, index: unknown, value: unknown): unknown { return Atomics$sub(ta, index, value); }
  wait(ta: unknown, index: unknown, value: unknown, timeout?: unknown): unknown { return Atomics$wait(ta, index, value, timeout); }
  waitAsync(ta: unknown, index: unknown, value: unknown, timeout?: unknown): unknown { return Atomics$waitAsync(ta, index, value, timeout); }
  xor(ta: unknown, index: unknown, value: unknown): unknown { return Atomics$xor(ta, index, value); }
}
class IntlNamespace {
  get "@@toStringTag"(): string { return "Intl"; }
  toString(): string { return "[object Intl]"; }
}
class AsyncContextNamespace {
  get "@@toStringTag"(): string { return "AsyncContext"; }
  toString(): string { return "[object AsyncContext]"; }
}

export const Math$value: unknown = new MathNamespace();
export const JSON$value: unknown = new JSONNamespace();
export const Atomics$value: unknown = new AtomicsNamespace();
export const Intl$value: unknown = new IntlNamespace();
export const AsyncContext$value: unknown = new AsyncContextNamespace();

export {
  AsyncContext$value as __lib_AsyncContext,
  Atomics$value as __lib_Atomics,
  Intl$value as __lib_Intl,
  JSON$value as __lib_JSON,
  Math$value as __lib_Math,
};

// ObjectConstructor exposes static members in the subset. Its first-class value is a constructor.
class ObjectConstructor {}
export { ObjectConstructor as __lib_Object };
