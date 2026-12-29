import { type Bytes } from "lith:internal:runtime";
import { arr, bytes as storageBytes, f64, str, i32, i64 } from "lith:internal:core";
// --rt=rust stdlib implementation; selected at the original src/ path.
// Exact number <-> string conversions (ECMAScript Number::toString, StringToNumber,
// parseFloat, parseInt, Number.prototype.toFixed), matching V8.

import { numberToString, numberToFixed as toFixed, numberToExponential, numberToPrecision as toPrecision, numberParseFloat as parseDecimalPrefix, numberParse as fromString, numberParseInt as parseRadix } from "lith:internal:runtime";
function formatDecimal(x: number): string { return numberToString(x, 10); }
function toExponential(x: number, digits: number, specified: boolean): string { return numberToExponential(x, specified ? digits : -1); }
import { RangeError } from "../values/errors.js";

const NC_NAN = 0 / 0;
const NC_INF = 1 / 0;

const POW10: number[] = [
  1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19,
  1e20, 1e21, 1e22,
];

// Exact for 0 <= i <= 22.
function pow10(i: number): number {
  return arr.get(POW10, i) as number;
}

export function __toIntegerOrInfinity(x: number): number {
  const t = f64.trunc(x);
  if (t !== t || t === 0) return 0; // NaN -> 0, -0 -> +0
  return t;
}

// Number of decimal digits of a non-negative integer n < 2^53 (1 for 0).
function decimalLength(n: number): number {
  let k = 1;
  let p = 10;
  while (k < 16 && n >= p) {
    k++;
    p *= 10;
  }
  return k;
}

// Writes the decimal digits of a non-negative integer n < 2^53 at `at`; returns the end.
// q = floor(n * 0.1) is off by at most one (0.1 is inexact) and corrected, which avoids the
// division and the ToInt32 conversions.
function intToCodes(codes: Bytes, at: number, n: number): number {
  const end = at + decimalLength(n);
  let p = end;
  do {
    let q = f64.floor(n * 0.1);
    let d = n - q * 10;
    if (d < 0) {
      q -= 1;
      d += 10;
    } else if (d >= 10) {
      q += 1;
      d -= 10;
    }
    p--;
    storageBytes.store8(codes, p, 48 + d);
    n = q;
  } while (n > 0);
  return end;
}

// Exact int32 values, including -2^31: unsigned magnitude avoids signed overflow.
function int32ToAscii(out: Bytes, at: number, value: i32): number {
  let n = value;
  if (i32.ltS(n, 0 as i32) !== (0 as i32)) {
    storageBytes.store8(out, at++, 45);
    n = i32.sub(0 as i32, n);
  }
  const start = at;
  do {
    const q = i32.divU(n, 10 as i32);
    storageBytes.store8(out, at++, 48 + i32.sub(n, i32.mul(q, 10 as i32)));
    n = q;
  } while (n !== (0 as i32));
  let lo = start;
  let hi = at - 1;
  while (lo < hi) {
    const c = storageBytes.loadU8(out, lo);
    storageBytes.store8(out, lo++, storageBytes.loadU8(out, hi));
    storageBytes.store8(out, hi--, c);
  }
  return at;
}

// The longest result is 24 units ("-1.2345678901234567e-308"). No user code runs while it is used.
let numOutBuf: Bytes | null = null;
function numOut(): Bytes {
  let b = numOutBuf;
  if (b === null) {
    b = storageBytes.alloc(32);
    numOutBuf = b;
  }
  return b;
}

// Non-integers and integers beyond 2^53: the shortest round-trip digits come from the runtime's number formatting
// (lith:internal:runtime numberToString). Integers, NaN, ±Infinity and 0 stay here.
export function __numberToString(x: number): string {
  if (x !== x) return "NaN";
  if (x === 0) return "0";
  // A direct-mapped cache of recent results, like V8's number-string cache: programs print the same few numbers
  let keys = numCacheKeys;
  if (keys === null) {
    keys = storageBytes.alloc(NUM_CACHE_SMALL * 8);
    numCacheKeys = keys;
    numCacheVals = arr.alloc(NUM_CACHE_SMALL) as string[];
  }
  let vals = numCacheVals as string[];
  const mixed = numberHash(x);
  const small = (storageBytes.len(keys) / 8) === NUM_CACHE_SMALL;
  let slot = i32.shrU(mixed, small ? (24 as i32) : (20 as i32));
  const old = storageBytes.loadF64(keys, slot * 8);
  if (old === x) return arr.get(vals, slot) as string;
  const s = numberToStringUncached(x);
  // The first collision shows that the program prints many numbers: full size (as V8 does). The key 0 is an empty slot.
  if (old !== 0 && small) {
    keys = storageBytes.alloc(NUM_CACHE_FULL * 8);
    vals = arr.alloc(NUM_CACHE_FULL) as string[];
    numCacheKeys = keys;
    numCacheVals = vals;
    slot = i32.shrU(mixed, 20 as i32);
  }
  storageBytes.storeF64(keys, slot * 8, x);
  arr.set(vals, slot, s);
  return s;
}

const NUM_CACHE_SMALL = 256;
const NUM_CACHE_FULL = 4096;
let numCacheKeys: Bytes | null = null;
let numCacheVals: string[] | null = null;

function numberHash(x: number): i32 {
  const bits = f64.toBits(x);
  const h = i32.xor(i64.wrapToI32(bits), i64.wrapToI32(i64.shrU(bits, i64.fromI32U(32 as i32))));
  return i32.mul(h, -1640531535 as i32);
}

// A builder can reuse an existing string, but a miss need not allocate one just to copy it.
export function __cachedNumberString(x: number): string | null {
  const keys = numCacheKeys;
  if (keys === null || x === 0) return null;
  const slot = i32.shrU(numberHash(x), (storageBytes.len(keys) / 8) === NUM_CACHE_SMALL ? (24 as i32) : (20 as i32));
  return storageBytes.loadF64(keys, slot * 8) === x ? arr.get(numCacheVals as string[], slot) as string : null;
}

function numberToStringUncached(x: number): string {
  if (x === NC_INF) return "Infinity";
  if (x === -NC_INF) return "-Infinity";
  if (f64.trunc(x) !== x || f64.abs(x) > 9007199254740991) return formatDecimal(x);
  const out = numOut();
  return str.fromAscii(out, 0, __numberToAscii(out, 0, x));
}

// Writes at most 25 ASCII bytes, without constructing a temporary string. No user code runs.
export function __numberToAscii(out: Bytes, at: number, x: number): number {
  const int = f64.satToI32S(x);
  if (f64.fromI32S(int) === x) return int32ToAscii(out, at, int);
  if (x !== x || x === NC_INF || x === -NC_INF) {
    const s = x !== x ? "NaN" : x < 0 ? "-Infinity" : "Infinity";
    str.copyAscii(out, at, s, 0, str.len(s));
    return at + str.len(s);
  }
  let p = at;
  if (x < 0) { storageBytes.store8(out, p++, 45); }
  const abs = x < 0 ? -x : x;
  if (f64.trunc(abs) === abs && abs <= 9007199254740991) return intToCodes(out, p, abs);
  // Written straight into the buffer (str.numberAscii).
  return str.numberAscii(out, at, x);
}

// ---- toFixed -----------------------------------------------------------------------

export function __numberToFixed(x: number, digits: number): string {
  const f = __toIntegerOrInfinity(digits);
  const message = "toFixed() digits argument must be between 0 and 100";
  if (f < 0 || f > 100) throw new RangeError(message);
  if (x !== x) return "NaN";
  if (x >= 1e21 || x <= -1e21) return __numberToString(x);
  return toFixed(x, f);
}

export function __numberToExponential(x: number, fractionDigits: number | undefined): string {
  const f = fractionDigits === undefined ? 0 : __toIntegerOrInfinity(fractionDigits);
  if (x !== x) return "NaN";
  if (x === NC_INF) return "Infinity";
  if (x === -NC_INF) return "-Infinity";
  const message = "toExponential() argument must be between 0 and 100";
  if (f < 0 || f > 100) throw new RangeError(message);
  return toExponential(x, f, fractionDigits !== undefined);
}

export function __numberToPrecision(x: number, precision: number | undefined): string {
  if (precision === undefined) return __numberToString(x);
  const p = __toIntegerOrInfinity(precision);
  if (x !== x) return "NaN";
  if (x === NC_INF) return "Infinity";
  if (x === -NC_INF) return "-Infinity";
  const message = "toPrecision() argument must be between 1 and 100";
  if (p < 1 || p > 100) throw new RangeError(message);
  return toPrecision(x, p);
}

// ---- string -> number --------------------------------------------------------------

export function __isWhiteSpace(c: number): boolean {
  if (c === 32 || (c >= 9 && c <= 13)) return true;
  if (c < 0xa0) return false;
  return (
    c === 0xa0 ||
    c === 0x1680 ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000 ||
    c === 0xfeff
  );
}

// Longest text (after leading white space) that parseFloat / StringToNumber try in fastDecimal: 15 digits and a point,
// or 16 digits. Longer texts mostly carry 16-17 significant digits (shortest round trips), past the fast path.
const FAST_DECIMAL_TEXT = 16;

// The guest fast path of parseFloat / StringToNumber: a plain decimal literal with at most 15
// significant digits and a small decimal exponent. Its digits form an integer m < 10^15 < 2^53,
// held exactly in a double, and 10^k is exact for k <= 22, so m * 10^k and m / 10^k round once:
// the result is correctly rounded (Clinger's fast path). With an exponent above 22 the digits
// are first scaled exactly while m * 10^(k - 22) stays below 10^15. Anything else (more
// digits, larger exponents, Infinity, a malformed exponent, no digits) returns NaN to
// request exact parsing. A successful fast conversion is always finite, including -0.
function fastDecimal(s: string, i: number, end: number, allowSuffix: boolean): number {
  let pos = i;
  let neg = false;
  if (pos < end) {
    const c = str.code(s, pos);
    if (c === 43) {
      pos++;
    } else if (c === 45) {
      neg = true;
      pos++;
    }
  }
  let m = 0;
  let nd = 0; // significant digits in m (leading zeros not counted)
  let dexp = 0;
  let sawDigit = false;
  let c = 0;
  while (pos < end) {
    c = str.code(s, pos);
    if (c < 48 || c > 57) break;
    sawDigit = true;
    if (nd > 0 || c !== 48) {
      if (nd === 15) return NC_NAN;
      m = m * 10 + (c - 48);
      nd++;
    }
    pos++;
  }
  if (pos < end && c === 46) {
    pos++;
    while (pos < end) {
      c = str.code(s, pos);
      if (c < 48 || c > 57) break;
      sawDigit = true;
      if (nd > 0 || c !== 48) {
        if (nd === 15) return NC_NAN;
        m = m * 10 + (c - 48);
        nd++;
      }
      dexp--;
      pos++;
    }
  }
  if (!sawDigit) return NC_NAN;
  if (pos < end && (c === 101 || c === 69)) {
    let p3 = pos + 1;
    let eneg = false;
    if (p3 < end) {
      const c2 = str.code(s, p3);
      if (c2 === 43) {
        p3++;
      } else if (c2 === 45) {
        eneg = true;
        p3++;
      }
    }
    let ev = 0;
    let ed = 0;
    while (p3 < end) {
      const c3 = str.code(s, p3);
      if (c3 < 48 || c3 > 57) break;
      if (ed === 4) return NC_NAN;
      ev = ev * 10 + (c3 - 48);
      ed++;
      p3++;
    }
    if (ed === 0) return NC_NAN;
    dexp += eneg ? -ev : ev;
    pos = p3;
  }
  if (!allowSuffix && pos !== end) return NC_NAN;
  let v = 0;
  if (m === 0) {
    v = 0;
  } else if (dexp === 0) {
    v = m;
  } else if (dexp > 0) {
    if (dexp > 22) {
      if (nd + dexp - 22 > 15) return NC_NAN;
      m *= pow10(dexp - 22);
      dexp = 22;
    }
    v = m * pow10(dexp);
  } else {
    if (dexp < -22) return NC_NAN;
    v = m / pow10(-dexp);
  }
  return neg ? -v : v;
}

export function parseFloat(s: string): number {
  const end = str.len(s);
  let i = 0;
  while (i < end && __isWhiteSpace(str.code(s, i))) i++;
  // Short literals are cheaper here than a runtime call; a longer one (most likely beyond 15 significant digits,
  // where the fast path gives up) goes to the runtime directly instead of being scanned twice.
  if (end - i <= FAST_DECIMAL_TEXT) {
    const value = fastDecimal(s, i, end, true);
    if (value === value) return value;
  }
  return parseDecimalPrefix(s);
}

function digitValue(c: number): number {
  if (c >= 48 && c <= 57) return c - 48;
  if (c >= 97 && c <= 122) return c - 97 + 10;
  if (c >= 65 && c <= 90) return c - 65 + 10;
  return 99;
}

// StringToNumber (used by Number(x) and ToNumber).
export function __stringToNumber(s: string): number {
  let end = str.len(s);
  let i = 0;
  while (i < end && __isWhiteSpace(str.code(s, i))) i++;
  while (end > i && __isWhiteSpace(str.code(s, end - 1))) end--;
  if (i === end) return 0;
  if (end - i > 2 && str.code(s, i) === 48) {
    const c = str.code(s, i + 1);
    let radix = 0;
    if (c === 120 || c === 88) radix = 16;
    else if (c === 111 || c === 79) radix = 8;
    else if (c === 98 || c === 66) radix = 2;
    if (radix !== 0) {
      let value = 0;
      for (let k = i + 2; k < end; k++) {
        const d = digitValue(str.code(s, k));
        if (d >= radix) return NC_NAN;
        value = value * radix + d;
        if (value > 9007199254740991) return fromString(s);
      }
      return value;
    }
  }
  if (end - i > FAST_DECIMAL_TEXT) return fromString(s);
  const v = fastDecimal(s, i, end, false);
  return v === v ? v : fromString(s);
}

export function parseInt(s: string, radix?: number): number {
  const end = str.len(s);
  let i = 0;
  while (i < end && __isWhiteSpace(str.code(s, i))) i++;
  let sign = 1;
  if (i < end) {
    const c = str.code(s, i);
    if (c === 45) {
      sign = -1;
      i++;
    } else if (c === 43) {
      i++;
    }
  }
  let R = 0;
  if (radix !== undefined) R = f64.toInt32(radix);
  let stripPrefix = true;
  if (R !== 0) {
    if (R < 2 || R > 36) return NC_NAN;
    if (R !== 16) stripPrefix = false;
  } else {
    R = 10;
  }
  if (stripPrefix && end - i >= 2 && str.code(s, i) === 48) {
    const c = str.code(s, i + 1);
    if (c === 120 || c === 88) {
      i += 2;
      R = 16;
    }
  }
  let j = i;
  while (j < end && digitValue(str.code(s, j)) < R) j++;
  if (j === i) return NC_NAN;
  // V8 skips leading zeros before grouping digits (matters for the generic radix loop)
  while (i < j - 1 && str.code(s, i) === 48) i++;
  // Each intermediate is an integer <= 2^53-1, hence every multiply/add is exact.
  // Overflow hands the original string to the native parser, which preserves prefix and rounding rules.
  let value = 0;
  for (let k = i; k < j; k++) {
    value = value * R + digitValue(str.code(s, k));
    if (value > 9007199254740991) return parseRadix(s, R);
  }
  return sign * value;
}

export {
  parseFloat as __lib_parseFloat,
  parseInt as __lib_parseInt,
};
