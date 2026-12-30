// Shared Temporal unit tables, option parsers, rounding and formatting helpers.
// Fixed-length units only for sub-day arithmetic; calendar days in a time zone
// require actual instants and are never treated as fixed 24 hours.
import { RangeError, TypeError } from "../values/errors.js";
import { daysFromCivil } from "./date.js";

export const DAY = 86400000000000n;
export const HOUR = 3600000000000n;
export const MINUTE = 60000000000n;
export const SECOND = 1000000000n;
export const MILLISECOND = 1000000n;
export const MICROSECOND = 1000n;

// Unit rank: 0=year, 1=month, 2=week, 3=day, 4=hour, 5=minute, 6=second, 7=millisecond, 8=microsecond, 9=nanosecond
export const U_YEAR = 0;
export const U_MONTH = 1;
export const U_WEEK = 2;
export const U_DAY = 3;
export const U_HOUR = 4;
export const U_MINUTE = 5;
export const U_SECOND = 6;
export const U_MILLISECOND = 7;
export const U_MICROSECOND = 8;
export const U_NANOSECOND = 9;

export function floorDiv(x: bigint, unit: bigint): bigint {
  const n = x / unit;
  return x % unit < 0n ? n - 1n : n;
}

export function nanos(h: number, m: number, s: number, ms: number, us: number, ns: number): bigint {
  return ((BigInt(h) * 60n + BigInt(m)) * 60n + BigInt(s)) * SECOND +
    BigInt(ms) * MILLISECOND + BigInt(us) * MICROSECOND + BigInt(ns);
}

export function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}

export function yearText(y: number): string {
  return y >= 0 && y <= 9999 ? pad(y, 4) : (y < 0 ? "-" : "+") + pad(Math.abs(y), 6);
}

export function monthLength(y: number, m: number): number {
  return daysFromCivil(y, m + 1, 1) - daysFromCivil(y, m, 1);
}

export function sign(n: number): number {
  return n < 0 ? -1 : n > 0 ? 1 : 0;
}

export function bigintSign(n: bigint): number {
  return n < 0n ? -1 : n > 0n ? 1 : 0;
}

export function integer(x: number): number {
  if (!Number.isFinite(x)) throw new RangeError("Invalid Temporal field");
  return Math.trunc(x) + 0;
}

export function field(x: number, min: number, max: number): number {
  const n = integer(x);
  if (n < min || n > max) throw new RangeError("Temporal field out of range");
  return n;
}

export function fieldWithOverflow(x: number, min: number, max: number, reject: boolean): number {
  const n = integer(x);
  if (n < min) throw new RangeError("Temporal field out of range");
  if (n > max) {
    if (reject) throw new RangeError("Temporal field out of range");
    return max;
  }
  return n;
}

/** A time field (hour .. nanosecond): `constrain` clamps to [0, max], `reject` throws (ECMA-262 RegulateTime). */
export function timeFieldWithOverflow(x: number, max: number, reject: boolean): number {
  const n = integer(x);
  if (n < 0 || n > max) {
    if (reject) throw new RangeError("Temporal field out of range");
    return n < 0 ? 0 : max;
  }
  return n;
}

export function parseUnit(unit: string, allowAuto = false): number {
  switch (unit) {
    case "auto": if (allowAuto) return -1; break;
    case "year": case "years": return U_YEAR;
    case "month": case "months": return U_MONTH;
    case "week": case "weeks": return U_WEEK;
    case "day": case "days": return U_DAY;
    case "hour": case "hours": return U_HOUR;
    case "minute": case "minutes": return U_MINUTE;
    case "second": case "seconds": return U_SECOND;
    case "millisecond": case "milliseconds": return U_MILLISECOND;
    case "microsecond": case "microseconds": return U_MICROSECOND;
    case "nanosecond": case "nanoseconds": return U_NANOSECOND;
  }
  throw new RangeError("Invalid Temporal unit: " + unit);
}

export function rankSize(rank: number): bigint {
  switch (rank) {
    case U_DAY: return DAY;
    case U_HOUR: return HOUR;
    case U_MINUTE: return MINUTE;
    case U_SECOND: return SECOND;
    case U_MILLISECOND: return MILLISECOND;
    case U_MICROSECOND: return MICROSECOND;
    case U_NANOSECOND: return 1n;
    default: throw new RangeError("Invalid time unit");
  }
}

export function validateRoundingMode(mode: string | undefined, fallback: string): string {
  const m = mode === undefined ? fallback : mode;
  switch (m) {
    case "ceil": case "floor": case "expand": case "trunc":
    case "halfCeil": case "halfFloor": case "halfExpand": case "halfTrunc": case "halfEven":
      return m;
    default:
      throw new RangeError("Invalid roundingMode: " + m);
  }
}

export function negateRoundingMode(mode: string): string {
  switch (mode) {
    case "ceil": return "floor";
    case "floor": return "ceil";
    case "halfCeil": return "halfFloor";
    case "halfFloor": return "halfCeil";
    default: return mode;
  }
}

export function validateIncrement(inc: number | undefined, rank: number, maxMode: "instant" | "time" | "unbounded"): number {
  if (inc === undefined) return 1;
  if (!Number.isFinite(inc)) throw new RangeError("Invalid roundingIncrement");
  const n = Math.trunc(inc);
  if (n < 1 || n > 1000000000) throw new RangeError("Invalid roundingIncrement");
  if (maxMode === "unbounded" || rank <= U_DAY) {
    if (maxMode === "time" && rank === U_DAY && n !== 1) throw new RangeError("Invalid roundingIncrement");
    return n;
  }
  if (maxMode === "instant") {
    const max = Number(DAY / rankSize(rank));
    if (max % n !== 0) throw new RangeError("Invalid roundingIncrement");
    return n;
  }
  const max = rank === U_HOUR ? 24 : rank === U_MINUTE || rank === U_SECOND ? 60 : 1000;
  if (n >= max || max % n !== 0) throw new RangeError("Invalid roundingIncrement");
  return n;
}

export function parseOverflow(options?: { overflow?: string }): boolean {
  const v = options?.overflow;
  if (v === undefined || v === "constrain") return false;
  if (v === "reject") return true;
  throw new RangeError("Invalid overflow: " + v);
}

export function parseDisambiguation(options?: { disambiguation?: string }): string {
  const v = options?.disambiguation;
  if (v === undefined) return "compatible";
  if (v === "compatible" || v === "earlier" || v === "later" || v === "reject") return v;
  throw new RangeError("Invalid disambiguation: " + v);
}

export function parseOffsetOption(options?: { offset?: string }, fallback = "reject"): string {
  const v = options?.offset;
  if (v === undefined) return fallback;
  if (v === "prefer" || v === "use" || v === "ignore" || v === "reject") return v;
  throw new RangeError("Invalid offset option: " + v);
}

export function parseCalendarName(options?: { calendarName?: string }): string {
  const v = options?.calendarName;
  if (v === undefined) return "auto";
  if (v === "auto" || v === "always" || v === "never" || v === "critical") return v;
  throw new RangeError("Invalid calendarName: " + v);
}

export function parseTimeZoneName(options?: { timeZoneName?: string }): string {
  const v = options?.timeZoneName;
  if (v === undefined) return "auto";
  if (v === "auto" || v === "never" || v === "critical") return v;
  throw new RangeError("Invalid timeZoneName: " + v);
}

export function parseShowOffset(options?: { offset?: string }): string {
  const v = options?.offset;
  if (v === undefined) return "auto";
  if (v === "auto" || v === "never") return v;
  throw new RangeError("Invalid offset display option: " + v);
}

export interface ToStringPrecision {
  /** -2 = minute (omit seconds), -1 = auto, 0..9 = fixed fractional second digits */
  digits: number;
  unitRank: number;
  roundingMode: string;
}

export function parseToStringPrecision(
  options: { fractionalSecondDigits?: "auto" | number; smallestUnit?: string; roundingMode?: string } | undefined,
  allowMinute: boolean,
): ToStringPrecision {
  const roundingMode = validateRoundingMode(options?.roundingMode, "trunc");
  const su = options?.smallestUnit;
  const fsd = options?.fractionalSecondDigits;
  let fsdDigits = -1;
  if (fsd !== undefined && fsd !== "auto") {
    if (typeof fsd !== "number" || !Number.isFinite(fsd)) throw new RangeError("Invalid fractionalSecondDigits");
    const d = Math.floor(fsd);
    if (d < 0 || d > 9) throw new RangeError("fractionalSecondDigits out of range");
    fsdDigits = d;
  }
  if (su !== undefined) {
    const rank = parseUnit(su);
    if (rank === U_MINUTE && allowMinute) return { digits: -2, unitRank: U_MINUTE, roundingMode };
    if (rank === U_SECOND) return { digits: 0, unitRank: U_SECOND, roundingMode };
    if (rank === U_MILLISECOND) return { digits: 3, unitRank: U_MILLISECOND, roundingMode };
    if (rank === U_MICROSECOND) return { digits: 6, unitRank: U_MICROSECOND, roundingMode };
    if (rank === U_NANOSECOND) return { digits: 9, unitRank: U_NANOSECOND, roundingMode };
    throw new RangeError("Invalid smallestUnit for toString: " + su);
  }
  if (fsdDigits === -1) return { digits: -1, unitRank: U_NANOSECOND, roundingMode };
  return { digits: fsdDigits, unitRank: U_NANOSECOND, roundingMode };
}

export function precisionIncrement(p: ToStringPrecision): bigint {
  if (p.digits === -2) return MINUTE;
  if (p.digits === -1 || p.digits === 9) return 1n;
  let q = 1n;
  for (let i = p.digits; i < 9; i++) q *= 10n;
  return q;
}

export function formatFraction(ns: number, digits: number): string {
  if (digits === 0) return "";
  if (digits < 0) {
    if (!ns) return "";
    let s = pad(ns, 9);
    while (s.endsWith("0")) s = s.slice(0, -1);
    return "." + s;
  }
  return "." + pad(ns, 9).slice(0, digits);
}

export function calendarAnnotation(id: string, mode: string): string {
  if (mode === "never") return "";
  if (mode === "auto") return id === "iso8601" ? "" : "[u-ca=" + id + "]";
  if (mode === "critical") return "[!u-ca=" + id + "]";
  return "[u-ca=" + id + "]";
}

/** `num / den` (`den` > 0) as the nearest number, rounded once. */
export function ratio(num: bigint, den: bigint): number {
  if (num < 0n) return -ratio(-num, den);
  // At least 55 bits of the quotient, the last of which says whether anything follows, then the exact power of two.
  const scaled = num << 128n;
  const q = scaled / den;
  return Number(scaled % den === 0n ? q : q | 1n) / 340282366920938463463374607431768211456;
}

export function roundBigInt(value: bigint, quantum: bigint, mode: string, unsignedTie: boolean): bigint {
  return roundRational(value, 1n, quantum, mode, unsignedTie);
}

/** Round an exact rational `num / den` (den > 0) to a multiple of `increment` (>= 1). */
export function roundRational(num: bigint, den: bigint, increment: bigint, mode: string, unsignedTie = false): bigint {
  const stepDen = den * increment;
  const q = floorDiv(num, stepDen);
  const rem = num - q * stepDen;
  if (rem === 0n) return q * increment;
  const positive = unsignedTie || num >= 0n;
  if (mode === "floor") return q * increment;
  if (mode === "ceil") return (q + 1n) * increment;
  if (mode === "expand") return (positive ? q + 1n : q) * increment;
  if (mode === "trunc") return (positive ? q : q + 1n) * increment;
  let up = false;
  switch (mode) {
    case "halfCeil": up = true; break;
    case "halfFloor": break;
    case "halfExpand": up = positive; break;
    case "halfTrunc": up = !positive; break;
    case "halfEven": up = q % 2n !== 0n; break;
    default: throw new RangeError("Invalid roundingMode: " + mode);
  }
  const cmp = rem * 2n - stepDen;
  return (cmp > 0n || (cmp === 0n && up) ? q + 1n : q) * increment;
}

export interface RoundOptions {
  smallestUnit?: string;
  largestUnit?: string;
  roundingMode?: string;
  roundingIncrement?: number;
  relativeTo?: unknown;
}

export interface DifferenceOptions {
  largestUnit?: string;
  smallestUnit?: string;
  roundingMode?: string;
  roundingIncrement?: number;
}

export interface ParsedDiffOptions {
  largestUnit: number;
  smallestUnit: number;
  roundingMode: string;
  roundingIncrement: number;
}

export function parseDiffOptions(
  options: DifferenceOptions | undefined,
  minRank: number,
  maxRank: number,
  defaultLargest: number,
  defaultSmallest: number,
  isSince: boolean,
): ParsedDiffOptions {
  const suRaw = options?.smallestUnit;
  const luRaw = options?.largestUnit;
  const su = suRaw === undefined ? defaultSmallest : parseUnit(suRaw);
  if (su < minRank || su > maxRank) throw new RangeError("Invalid smallestUnit: " + suRaw);
  let lu: number;
  if (luRaw === undefined || luRaw === "auto") {
    lu = defaultLargest < su ? defaultLargest : su;
  } else {
    lu = parseUnit(luRaw);
    if (lu < minRank || lu > maxRank) throw new RangeError("Invalid largestUnit: " + luRaw);
  }
  if (lu > su) throw new RangeError("largestUnit cannot be smaller than smallestUnit");
  const baseMode = validateRoundingMode(options?.roundingMode, "trunc");
  const roundingMode = isSince ? negateRoundingMode(baseMode) : baseMode;
  const roundingIncrement = validateIncrement(options?.roundingIncrement, su, su <= U_DAY ? "unbounded" : "time");
  return { largestUnit: lu, smallestUnit: su, roundingMode, roundingIncrement };
}

// Instant rounding is relative to midnight, so its tie-breaking and expand
// directions are positive even before 1970. Duration rounding is signed.
export function roundTime(value: bigint, opts: string | RoundOptions, instant: boolean, day: boolean): bigint {
  const su = typeof opts === "string" ? opts : opts.smallestUnit;
  if (su === undefined) throw new RangeError("Missing smallestUnit");
  const rank = parseUnit(su);
  if ((!day && rank <= U_DAY) || rank < U_DAY) throw new RangeError("Invalid smallestUnit: " + su);
  const size = rankSize(rank);
  const mode = validateRoundingMode(typeof opts === "string" ? undefined : opts.roundingMode, "halfExpand");
  const step = validateIncrement(typeof opts === "string" ? undefined : opts.roundingIncrement, rank, instant ? "instant" : "time");
  return roundBigInt(value, BigInt(step) * size, mode, instant);
}

/** Parse a signed UTC offset string like "+05:30", "-0500", "+05:30:15.123456789" into nanoseconds, or undefined if invalid. */
export function parseOffsetNanos(text: string): bigint | undefined {
  const m = /^([+-])(\d{2})(?::?(\d{2})(?::?(\d{2})(?:[.,](\d{1,9}))?)?)?$/.exec(text);
  if (!m) return undefined;
  const h = Number(m[2]), min = Number(m[3] ?? 0), s = Number(m[4] ?? 0);
  if (h > 23 || min > 59 || s > 59) return undefined;
  // Require consistent colon usage if seconds are present
  if (m[4] !== undefined) {
    const hasFirst = text.charCodeAt(3) === 58;
    const hasSecond = text.charCodeAt(hasFirst ? 6 : 5) === 58;
    if (hasFirst !== hasSecond) return undefined;
  }
  const f = Number((m[5] ?? "").padEnd(9, "0"));
  const total = ((BigInt(h) * 60n + BigInt(min)) * 60n + BigInt(s)) * SECOND + BigInt(f);
  return m[1] === "-" ? -total : total;
}

/** An offset rounded half away from zero to whole minutes, as Temporal strings carry it. */
export function roundOffsetToMinute(ns: number): number {
  return Math.sign(ns) * Math.floor(Math.abs(ns) / 60000000000 + 0.5) * 60000000000;
}

/** Format offset nanoseconds as "+HH:MM" or "+HH:MM:SS[.fff]" (omitting seconds if exact minute). */
export function formatOffsetNanos(ns: number): string {
  const neg = ns < 0;
  const abs = Math.abs(ns);
  const totalSec = Math.floor(abs / 1000000000);
  const remNs = abs % 1000000000;
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor(totalSec / 60) % 60;
  const s = totalSec % 60;
  const base = (neg ? "-" : "+") + pad(h) + ":" + pad(m);
  if (s === 0 && remNs === 0) return base;
  return base + ":" + pad(s) + formatFraction(remNs, -1);
}

/** Parse an ISO monthCode ("M01".."M12") to ordinal month 1..12, or throw RangeError. */
export function parseIsoMonthCode(code: string): number {
  const m = /^M(\d{2})$/.exec(code);
  if (!m) throw new RangeError("Invalid ISO monthCode: " + code);
  const n = Number(m[1]);
  if (n < 1 || n > 12) throw new RangeError("Invalid ISO monthCode: " + code);
  return n;
}

/** Reject calendar / timeZone fields on with() property bags (TC39 Temporal spec). */
export function rejectCalendarOrTimeZone(obj: { calendar?: unknown; timeZone?: unknown }): void {
  if (obj.calendar !== undefined) throw new TypeError("with() does not accept calendar; use withCalendar()");
  if (obj.timeZone !== undefined) throw new TypeError("with() does not accept timeZone; use withTimeZone()");
}
