// Calendar arithmetic, date field resolution, and relative-duration rounding/totaling
// shared by PlainDate, PlainDateTime, PlainYearMonth, PlainMonthDay, ZonedDateTime and Duration.
import { daysFromCivil, __date_yearFromTime, __date_monthFromTime, __date_dateFromTime } from "./date.js";
import { Intl as Calendar } from "lith:internal:system";
import { RangeError, TypeError } from "../values/errors.js";
import {
  DAY, U_YEAR, U_MONTH, U_WEEK, U_DAY,
  field, fieldWithOverflow, integer, monthLength, parseIsoMonthCode, ratio, roundRational, sign,
} from "./temporal-math.js";

export const MIN_DAY = -100000001;
export const MAX_DAY = 100000000;

export function isoYear(epochDay: number): number {
  return __date_yearFromTime(epochDay * 86400000);
}
export function isoMonth(epochDay: number): number {
  return __date_monthFromTime(epochDay * 86400000) + 1;
}
export function isoDay(epochDay: number): number {
  return __date_dateFromTime(epochDay * 86400000);
}

export function checkDayRange(day: number): number {
  return field(day, MIN_DAY, MAX_DAY);
}

export function isoAddDate(
  epochDay: number,
  years: number,
  months: number,
  weeks: number,
  days: number,
  reject: boolean,
): number {
  let e = epochDay;
  if (years || months) {
    const y0 = isoYear(e);
    const m0 = isoMonth(e);
    const d0 = isoDay(e);
    const totalM = m0 - 1 + months;
    const y = y0 + years + Math.floor(totalM / 12);
    const m = ((totalM % 12) + 12) % 12 + 1;
    const maxD = monthLength(y, m);
    if (reject && d0 > maxD) throw new RangeError("Date overflow");
    e = daysFromCivil(y, m, d0 > maxD ? maxD : d0);
  }
  return checkDayRange(e + weeks * 7 + days);
}

export function calAddDate(
  calendarId: string,
  epochDay: number,
  years: number,
  months: number,
  weeks: number,
  days: number,
  reject: boolean,
): number {
  if (calendarId === "iso8601") {
    return isoAddDate(epochDay, years, months, weeks, days, reject);
  }
  let e = epochDay;
  if (years || months) {
    const shifted = Calendar.calendarShift(
      calendarId, e,
      field(years, -1000000, 1000000),
      field(months, -10000000, 10000000),
      reject,
    );
    if (shifted === undefined) throw new RangeError("Calendar date overflow");
    e = shifted;
  }
  return checkDayRange(e + weeks * 7 + days);
}

/** Exact calendar date difference from `d1` to `d2` with `largestUnit` in {U_YEAR, U_MONTH, U_WEEK, U_DAY}. */
export function calDateUntil(
  calendarId: string,
  d1: number,
  d2: number,
  largestUnit: number,
): [number, number, number, number] {
  if (d1 === d2) return [0, 0, 0, 0];
  if (largestUnit === U_DAY) return [0, 0, 0, d2 - d1];
  if (largestUnit === U_WEEK) {
    const diff = d2 - d1;
    const w = Math.trunc(diff / 7);
    return [0, 0, w, diff - w * 7];
  }
  if (calendarId !== "iso8601") {
    const res = Calendar.calendarDiff(calendarId, d1, d2, largestUnit);
    if (!res || res.length < 4) throw new RangeError("Calendar diff failed");
    return [res[0]!, res[1]!, res[2]!, res[3]!];
  }
  // CalendarDateUntil (ISO): whole years / months are counted with the unconstrained day, so 01-31 -> 02-29 is 29 days (TEMP-1).
  const s = sign(d2 - d1);
  const y1 = isoYear(d1), m1 = isoMonth(d1), dd1 = isoDay(d1);
  const y2 = isoYear(d2), m2 = isoMonth(d2), dd2 = isoDay(d2);
  const surpasses = (y: number, m: number, d: number): boolean =>
    y !== y2 ? s * (y - y2) > 0 : m !== m2 ? s * (m - m2) > 0 : d !== dd2 && s * (d - dd2) > 0;
  let years = 0;
  if (largestUnit === U_YEAR) {
    let candidate = y2 - y1;
    if (candidate !== 0) candidate -= s;
    while (!surpasses(y1 + candidate, m1, dd1)) {
      years = candidate;
      candidate += s;
    }
  }
  let months = 0;
  const estimate = (y2 - (y1 + years)) * 12 + (m2 - m1);
  let candidateMonths = estimate !== 0 ? estimate - s : s;
  for (;;) {
    const total = m1 - 1 + candidateMonths;
    const y = y1 + years + Math.floor(total / 12);
    const m = ((total % 12) + 12) % 12 + 1;
    if (surpasses(y, m, dd1)) break;
    months = candidateMonths;
    candidateMonths += s;
  }
  const anchor = isoAddDate(d1, years, months, 0, 0, false);
  return [years, months, 0, d2 - anchor];
}

export interface DateFieldBag {
  year?: number | undefined;
  month?: number | undefined;
  monthCode?: string | undefined;
  day?: number | undefined;
  era?: string | undefined;
  eraYear?: number | undefined;
  calendar?: string | undefined;
}

/** Resolve ISO month from optional `month` and `monthCode`, validating agreement if both are supplied. */
export function resolveIsoMonth(month: number | undefined, monthCode: string | undefined, reject: boolean): number {
  let fromCode: number | undefined;
  if (monthCode !== undefined) fromCode = parseIsoMonthCode(monthCode);
  // month and monthCode must agree before overflow clamps `month` (TEMP-2): month 13 with M12 is a mismatch.
  if (month !== undefined) {
    const raw = integer(month);
    if (raw < 1) throw new RangeError("Temporal field out of range");
    if (fromCode !== undefined && fromCode !== raw) throw new RangeError("Mismatched month and monthCode");
    if (fromCode !== undefined) return fromCode;
    return fieldWithOverflow(raw, 1, 12, reject);
  }
  if (fromCode !== undefined) return fromCode;
  throw new TypeError("Missing month or monthCode");
}

/** PrepareCalendarFields converts day and month to positive integers before
 * CalendarDateFromFields checks completeness or applies overflow. */
export function positiveDateField(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = integer(value);
  if (n < 1) throw new RangeError("Temporal field out of range");
  return n;
}

/** Construct an epoch day from calendar date fields with overflow handling. */
export function calEpochFromFields(
  calendarId: string,
  fields: DateFieldBag,
  reject: boolean,
): number {
  const dateDay = positiveDateField(fields.day);
  const month = positiveDateField(fields.month);
  const rawYear = fields.year;
  const year = rawYear === undefined ? undefined : integer(rawYear);
  if (calendarId === "iso8601") {
    if (year === undefined) throw new TypeError("Missing year");
    if (dateDay === undefined) throw new TypeError("Missing day");
    const y = field(year, -271821, 275760);
    const m = resolveIsoMonth(month, fields.monthCode, reject);
    const d = fieldWithOverflow(dateDay, 1, monthLength(y, m), reject);
    return checkDayRange(daysFromCivil(y, m, d));
  }
  const hasYear = year !== undefined;
  const hasEra = fields.era !== undefined;
  const hasEraYear = fields.eraYear !== undefined;
  if (hasEra !== hasEraYear) throw new TypeError("era and eraYear must both be provided");
  if (!hasYear && !hasEra) throw new TypeError("Missing year or era/eraYear");
  const hasMonth = month !== undefined;
  const hasMonthCode = fields.monthCode !== undefined;
  if (!hasMonth && !hasMonthCode) throw new TypeError("Missing month or monthCode");
  if (dateDay === undefined) throw new TypeError("Missing day");
  const day = Calendar.calendarFromFields(
    calendarId,
    hasYear, hasYear ? year! : 0,
    hasEra ? fields.era! : "",
    hasEraYear, hasEraYear ? integer(fields.eraYear!) : 0,
    hasMonth, hasMonth ? month! : 0,
    hasMonthCode ? fields.monthCode! : "",
    true, dateDay,
    reject,
  );
  if (day === undefined) throw new RangeError("Invalid calendar date fields");
  return checkDayRange(day);
}

/**
 * Epoch day of the date that stands for a month and a day without a year in a calendar other than ISO: in the reference year of
 * ECMA-262, the last one up to 1972 that has them.
 */
export function calReferenceDay(calendarId: string, monthCode: string, day: number, reject: boolean): number {
  const epoch = Calendar.calendarFromFields(calendarId, false, 0, "", false, 0, false, 0, monthCode, true, day, reject);
  if (epoch === undefined) throw new RangeError("Invalid calendar date fields");
  return epoch;
}

export type DateDuration = [number, number, number, number];

type DateAnchor = (years: number, months: number, weeks: number, days: number) => bigint;

// NudgeToCalendarUnit and TotalRelativeDuration use the same constrained
// window. Both bounds must be representable even for an exact result.
function calendarWindow(
  dur: DateDuration,
  dir: number,
  endNs: bigint,
  addNs: DateAnchor,
  smallestUnit: number,
  inc: number,
): [number, bigint, bigint] {
  const [y, m, w, d] = dur;
  let k1 = 0;
  let at: (k: number) => bigint;
  if (smallestUnit === U_YEAR) {
    k1 = Math.trunc(y / inc) * inc;
    at = (k) => addNs(k, 0, 0, 0);
  } else if (smallestUnit === U_MONTH) {
    k1 = Math.trunc(m / inc) * inc;
    at = (k) => addNs(y, k, 0, 0);
  } else if (smallestUnit === U_WEEK) {
    k1 = Math.trunc((w + Math.trunc(d / 7)) / inc) * inc;
    at = (k) => addNs(y, m, k, 0);
  } else {
    k1 = Math.trunc(d / inc) * inc;
    at = (k) => addNs(y, m, w, k);
  }
  let s1 = at(k1);
  let s2 = at(k1 + dir * inc);
  // CalendarDateUntil counts unconstrained days. From Jan 31 it may
  // count zero months even if the destination is later on Feb 29.
  // Shift once, still anchoring the next addition to the original date.
  if ((endNs - s2) * BigInt(dir) > 0n) {
    k1 += dir * inc;
    s1 = s2;
    s2 = at(k1 + dir * inc);
  }
  return [k1, (endNs - s1) * BigInt(dir), (s2 - s1) * BigInt(dir)];
}

export function totalDateDuration(
  dur: DateDuration,
  dir: number,
  endNs: bigint,
  addNs: DateAnchor,
  unit: number,
): number {
  const [whole, rem, span] = calendarWindow(dur, dir, endNs, addNs, unit, 1);
  return ratio(BigInt(whole) * span + BigInt(dir) * rem, span);
}

/**
 * NudgeToCalendarUnit + BubbleRelativeDuration (ECMA-262 RoundRelativeDuration) for a date duration `dur` = [years, months, weeks,
 * days] from CalendarDateUntil(largestUnit), rounded to `smallestUnit` (a date unit) with `increment` and `roundingMode`.
 * Units above `smallestUnit` are kept as they are (so 01-31 -> 03-10 with smallestUnit week stays 1M plus whole weeks, TEMP-6);
 * `addNs(y, m, w, d)` is the epoch nanoseconds of start + that date duration; `endNs` is the real end; `dir` is its sign.
 */
export function nudgeDateDuration(
  dur: DateDuration,
  dir: number,
  endNs: bigint,
  addNs: DateAnchor,
  smallestUnit: number,
  largestUnit: number,
  increment: number,
  roundingMode: string,
): DateDuration {
  const [y, m, w] = dur;
  const [k1, remNs, span] = calendarWindow(dur, dir, endNs, addNs, smallestUnit, increment);
  let rounded = k1;
  if (remNs !== 0n) {
    const num = BigInt(Math.trunc(k1 / increment)) * span + BigInt(dir) * remNs;
    rounded = Number(roundRational(num, span, 1n, roundingMode)) * increment;
  }
  let out: DateDuration;
  if (smallestUnit === U_YEAR) out = [rounded, 0, 0, 0];
  else if (smallestUnit === U_MONTH) out = [y, rounded, 0, 0];
  else if (smallestUnit === U_WEEK) out = [y, m, rounded, 0];
  else out = [y, m, w, rounded];
  // Weeks do not carry: a month is no whole number of them.
  if (rounded === k1 || largestUnit === smallestUnit || smallestUnit === U_WEEK) return out;
  // The calendar unit expanded: a rounded unit that reached the next larger unit's boundary carries into it (Bubble).
  const nudged = addNs(out[0], out[1], out[2], out[3]);
  for (let unit = smallestUnit - 1; unit >= largestUnit; unit--) {
    if (unit === U_WEEK && largestUnit !== U_WEEK) continue;
    const end = unit === U_YEAR ? addNs(out[0] + dir, 0, 0, 0)
      : unit === U_MONTH ? addNs(out[0], out[1] + dir, 0, 0)
        : addNs(out[0], out[1], out[2] + dir, 0);
    if ((nudged - end) * BigInt(dir) < 0n) break;
    out = unit === U_YEAR ? [out[0] + dir, 0, 0, 0]
      : unit === U_MONTH ? [out[0], out[1] + dir, 0, 0]
        : [out[0], out[1], out[2] + dir, 0];
  }
  return out;
}

/**
 * Round a date-only or date+time difference relative to `(startDay, startTimeNs)` (in nanoseconds of local time)
 * to a date unit (`U_YEAR`, `U_MONTH`, `U_WEEK`, `U_DAY`) with `increment` and `roundingMode`,
 * keeping the units down to `largestUnit` (`largestUnit <= smallestUnit`).
 * Returns `[years, months, weeks, days]`.
 */
export function roundRelativeDateDuration(
  calendarId: string,
  startDay: number,
  startTimeNs: bigint,
  endDay: number,
  endTimeNs: bigint,
  smallestUnit: number,
  largestUnit: number,
  increment: number,
  roundingMode: string,
): DateDuration {
  const startNs = BigInt(startDay) * DAY + startTimeNs;
  const endNs = BigInt(endDay) * DAY + endTimeNs;
  if (startNs === endNs) return [0, 0, 0, 0];
  const dir = endNs > startNs ? 1 : -1;

  // Adjust endDay if sub-day time goes opposite to date difference.
  let adjEndDay = endDay;
  const subDiff = endTimeNs - startTimeNs;
  if (dir > 0 && subDiff < 0n) adjEndDay -= 1;
  else if (dir < 0 && subDiff > 0n) adjEndDay += 1;

  const dur = calDateUntil(calendarId, startDay, adjEndDay, largestUnit);
  return nudgeDateDuration(
    dur, dir, endNs,
    (y, m, w, d) => BigInt(calAddDate(calendarId, startDay, y, m, w, d, false)) * DAY + startTimeNs,
    smallestUnit, largestUnit, increment, roundingMode,
  );
}

/**
 * Compute fractional `total` of a plain duration from `(startDay, startTimeNs)` to `(endDay, endTimeNs)`
 * in date unit `unitRank` (`U_YEAR`, `U_MONTH`, `U_WEEK`, `U_DAY`).
 */
export function totalRelativeDateDuration(
  calendarId: string,
  startDay: number,
  startTimeNs: bigint,
  endDay: number,
  endTimeNs: bigint,
  unitRank: number,
): number {
  const startNs = BigInt(startDay) * DAY + startTimeNs;
  const endNs = BigInt(endDay) * DAY + endTimeNs;
  if (startNs === endNs) return 0;
  const dir = endNs > startNs ? 1 : -1;
  let adjEndDay = endDay;
  const subDiff = endTimeNs - startTimeNs;
  if (dir > 0 && subDiff < 0n) adjEndDay -= 1;
  else if (dir < 0 && subDiff > 0n) adjEndDay += 1;

  return totalDateDuration(
    calDateUntil(calendarId, startDay, adjEndDay, unitRank), dir, endNs,
    (y, m, w, d) => BigInt(calAddDate(calendarId, startDay, y, m, w, d, false)) * DAY + startTimeNs,
    unitRank,
  );
}
