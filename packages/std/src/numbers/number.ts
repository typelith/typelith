import { numberToString } from "lith:internal:runtime";
import { is, f64 } from "lith:internal:core";
// Number methods and constants, NumberConstructor statics, and the global number
// functions/constants (packages/std/lib.d.ts).

import { RangeError } from "../values/errors.js";
import {
  __numberToExponential,
  __numberToFixed,
  __numberToPrecision,
  __numberToString,
  __toIntegerOrInfinity,
  parseFloat,
  parseInt,
} from "./numconv.js";

export const NaN = 0 / 0;
export const Infinity = 1 / 0;

export const NumberCtor$NaN = 0 / 0;
export const NumberCtor$POSITIVE_INFINITY = 1 / 0;
export const NumberCtor$NEGATIVE_INFINITY = -1 / 0;
export const NumberCtor$MAX_SAFE_INTEGER = 9007199254740991;
export const NumberCtor$MIN_SAFE_INTEGER = -9007199254740991;
export const NumberCtor$MAX_VALUE = 1.7976931348623157e308;
export const NumberCtor$MIN_VALUE = 5e-324;
export const NumberCtor$EPSILON = 2.220446049250313e-16;

export function Number$toString(self: number, radix?: number): string {
  let r = 10;
  if (radix !== undefined) {
    r = __toIntegerOrInfinity(radix);
    if (r < 2 || r > 36) throw new RangeError("toString() radix argument must be between 2 and 36");
  }
  if (r === 10) return __numberToString(self);
  if (self !== self) return "NaN";
  if (self === 0) return "0";
  if (self === Infinity) return "Infinity";
  if (self === -Infinity) return "-Infinity";
  return numberToString(self, r);
}

export function Number$toFixed(self: number, digits?: number): string {
  let d = 0;
  if (digits !== undefined) d = digits;
  return __numberToFixed(self, d);
}

export function Number$toExponential(self: number, fractionDigits?: number): string {
  return __numberToExponential(self, fractionDigits);
}

export function Number$toPrecision(self: number, precision?: number): string {
  return __numberToPrecision(self, precision);
}

export function isNaN(x: number): boolean {
  return x !== x;
}

export function isFinite(x: number): boolean {
  return x === x && x !== 1 / 0 && x !== -1 / 0;
}

export function NumberCtor$isFinite(x: unknown): boolean {
  if (!is.number(x)) return false;
  return isFinite(x as number);
}

export function NumberCtor$isNaN(x: unknown): boolean {
  if (!is.number(x)) return false;
  const n = x as number;
  return n !== n;
}

export function NumberCtor$isInteger(x: unknown): boolean {
  if (!is.number(x)) return false;
  const n = x as number;
  return isFinite(n) && f64.trunc(n) === n;
}

export function NumberCtor$isSafeInteger(x: unknown): boolean {
  if (!NumberCtor$isInteger(x)) return false;
  return f64.abs(x as number) <= 9007199254740991;
}

export function NumberCtor$parseFloat(s: string): number {
  return parseFloat(s);
}

export function NumberCtor$parseInt(s: string, radix?: number): number {
  return parseInt(s, radix);
}

export {
  Infinity as __lib_Infinity,
  isFinite as __lib_isFinite,
  isNaN as __lib_isNaN,
  NaN as __lib_NaN,
  NumberCtor$EPSILON as __lib_Number$EPSILON,
  NumberCtor$isFinite as __lib_Number$isFinite,
  NumberCtor$isInteger as __lib_Number$isInteger,
  NumberCtor$isNaN as __lib_Number$isNaN,
  NumberCtor$isSafeInteger as __lib_Number$isSafeInteger,
  NumberCtor$MAX_SAFE_INTEGER as __lib_Number$MAX_SAFE_INTEGER,
  NumberCtor$MAX_VALUE as __lib_Number$MAX_VALUE,
  NumberCtor$MIN_SAFE_INTEGER as __lib_Number$MIN_SAFE_INTEGER,
  NumberCtor$MIN_VALUE as __lib_Number$MIN_VALUE,
  NumberCtor$NaN as __lib_Number$NaN,
  NumberCtor$NEGATIVE_INFINITY as __lib_Number$NEGATIVE_INFINITY,
  NumberCtor$parseFloat as __lib_Number$parseFloat,
  NumberCtor$parseInt as __lib_Number$parseInt,
  NumberCtor$POSITIVE_INFINITY as __lib_Number$POSITIVE_INFINITY,
  Number$toExponential as __lib_Number$prototype$toExponential,
  Number$toFixed as __lib_Number$prototype$toFixed,
  Number$toPrecision as __lib_Number$prototype$toPrecision,
  Number$toString as __lib_Number$prototype$toString,
};
