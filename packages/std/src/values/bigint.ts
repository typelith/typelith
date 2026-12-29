import { big, is, str } from "lith:internal:core";
// BigInt library surface: BigInt(), BigInt.asIntN / asUintN and the
// BigInt.prototype methods, bound by the frontend's naming convention. The arithmetic itself is the core's
// big.* primitives (unboxed i128 fast path + Rust slow path); this file only adds the JS-level argument handling.

import { RangeError, SyntaxError, TypeError } from "./errors.js";
import { __toIntegerOrInfinity } from "../numbers/numconv.js";
import { __toNumber, __toPrimitiveNumber, __rt_toString } from "./core.js";

export function BigIntCtor$call(value: bigint | boolean | number | string): bigint {
  return toBigIntFrom(value);
}

// The constructor's conversion: NumberToBigInt for numbers, ToBigInt for the rest (ECMA-262 §21.2.1.1).
function toBigIntFrom(v: unknown): bigint {
  if (is.bigint(v)) return v as bigint;
  if (is.number(v)) {
    const n = v as number;
    if (!Number.isInteger(n)) throw new RangeError("The number " + __rt_toString(n) + " cannot be converted to a BigInt because it is not an integer");
    return big.fromNumber(n);
  }
  if (is.string(v)) {
    const parsed = big.tryParse(v as string);
    if (is.bigint(parsed)) return parsed as bigint;
    throw new SyntaxError(str.concat("Cannot convert ", str.concat(v as string, " to a BigInt")));
  }
  if (is.boolean(v)) return big.fromNumber((v as boolean) ? 1 : 0);
  if (is.undefined(v) || is.null(v)) throw new TypeError(str.concat(str.concat("Cannot convert ", __rt_toString(v)), " to a BigInt"));
  const p = __toPrimitiveNumber(v);
  return toBigIntFrom(p);
}

// ToIndex (ECMA-262 §7.1.22) for the bit counts of asIntN / asUintN.
function toIndex(bits: number): number {
  const n = __toIntegerOrInfinity(bits);
  if (n < 0 || n > 9007199254740991) throw new RangeError("Invalid value: not (convertible to) a safe integer");
  return n;
}

export function BigIntCtor$asIntN(bits: number, int: bigint): bigint {
  return big.asIntN(toIndex(bits), int);
}

export function BigIntCtor$asUintN(bits: number, int: bigint): bigint {
  return big.asUintN(toIndex(bits), int);
}

export function BigInt$toString(self: bigint, radix?: number): string {
  let r = 10;
  if (radix !== undefined) {
    r = __toIntegerOrInfinity(__toNumber(radix));
    if (r < 2 || r > 36) throw new RangeError("toString() radix argument must be between 2 and 36");
  }
  return big.toString(self, r);
}

export function BigInt$valueOf(self: bigint): bigint {
  return self;
}

export {
  BigIntCtor$asIntN as __lib_BigInt$asIntN,
  BigIntCtor$asUintN as __lib_BigInt$asUintN,
  BigInt$toString as __lib_BigInt$prototype$toString,
  BigInt$valueOf as __lib_BigInt$prototype$valueOf,
  BigIntCtor$call as __lib_BigInt,
  BigIntCtor$call as __lib_call_BigInt,
};
