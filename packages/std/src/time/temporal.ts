// TC39 Temporal API: ISO-8601 arithmetic in pure TS + bigint (i128 fast path),
// non-ISO calendars and IANA time zones via lith:internal:system (ICU4X / jiff).
import { __PlatformObject } from "../values/platform.js";
import { daysFromCivil, __date_yearFromTime, __date_monthFromTime, __date_dateFromTime } from "./date.js";
import { __temporal_toLocaleString } from "../intl/datetime.js";
import { __durationToLocaleString } from "../intl/duration.js";
import {
  Intl as Calendar, Process, type CalendarDate,
  intlDatetimeZoneId, intlDatetimeZoneOffset, intlDatetimeZoneTransition,
} from "lith:internal:system";
import { __toNumber } from "../values/core.js";
import { calendarString, parseIso, timeZoneString, type IsoString } from "./temporal-iso.js";
import { RangeError, TypeError } from "../values/errors.js";
import {
  DAY, HOUR, MINUTE, SECOND, MILLISECOND, MICROSECOND,
  U_YEAR, U_MONTH, U_WEEK, U_DAY, U_HOUR, U_MINUTE, U_SECOND, U_MILLISECOND, U_MICROSECOND, U_NANOSECOND,
  bigintSign, calendarAnnotation, field, fieldWithOverflow, timeFieldWithOverflow, floorDiv, formatFraction, formatOffsetNanos, roundOffsetToMinute,
  integer, monthLength, nanos, pad, parseCalendarName, parseDiffOptions, parseDisambiguation,
  parseOffsetNanos, parseOffsetOption, parseOverflow, parseShowOffset, parseTimeZoneName,
  parseToStringPrecision, parseUnit, precisionIncrement, rankSize, ratio, rejectCalendarOrTimeZone,
  roundBigInt, roundRational, roundTime, sign, validateIncrement, validateRoundingMode, yearText,
  type DifferenceOptions, type RoundOptions,
} from "./temporal-math.js";
import {
  MIN_DAY, MAX_DAY, calAddDate, calDateUntil, calEpochFromFields, calReferenceDay, checkDayRange, isoDay, isoMonth, isoYear, nudgeDateDuration,
  positiveDateField, resolveIsoMonth, roundRelativeDateDuration, totalDateDuration, totalRelativeDateDuration,
  type DateFieldBag,
} from "./temporal-calendar.js";

const LIMIT = 8640000000000000000000n;
const MAX_DURATION_NS = 9007199254740992000000000n;

function incomparable(): never { throw new TypeError("Temporal values cannot be converted to numbers"); }
function invalid(): never { throw new RangeError("Invalid Temporal string"); }

export interface OverflowOptions { overflow?: string; }
export interface CalendarToStringOptions { calendarName?: string; }
export interface TimeToStringOptions {
  fractionalSecondDigits?: "auto" | number;
  smallestUnit?: string;
  roundingMode?: string;
}
export interface DateTimeToStringOptions extends TimeToStringOptions { calendarName?: string; }
export interface InstantToStringOptions extends TimeToStringOptions { timeZone?: string | { readonly timeZoneId: string }; }
export interface ZonedDateTimeToStringOptions extends DateTimeToStringOptions {
  timeZoneName?: string;
  offset?: string;
}
export interface ZonedDateTimeOptions {
  disambiguation?: string;
  offset?: string;
  overflow?: string;
}
export interface DurationLike {
  years?: number; months?: number; weeks?: number; days?: number;
  hours?: number; minutes?: number; seconds?: number;
  milliseconds?: number; microseconds?: number; nanoseconds?: number;
}
export interface PlainDateLike {
  year?: number; month?: number; monthCode?: string; day?: number;
  era?: string; eraYear?: number; calendar?: string;
}
export interface PlainTimeLike {
  hour?: number; minute?: number; second?: number;
  millisecond?: number; microsecond?: number; nanosecond?: number;
}
export interface PlainDateTimeLike extends PlainDateLike, PlainTimeLike {}
export interface PlainYearMonthLike {
  year?: number; month?: number; monthCode?: string;
  era?: string; eraYear?: number; calendar?: string;
}
export interface PlainMonthDayLike {
  month?: number; monthCode?: string; day?: number;
  year?: number; era?: string; eraYear?: number; calendar?: string;
}
export interface ZonedDateTimeLike extends PlainDateTimeLike {
  timeZone?: string;
  offset?: string;
}
export type RelativeTo = unknown;

function durationTime(d: DurationLike): bigint {
  return nanos(d.hours ?? 0, d.minutes ?? 0, d.seconds ?? 0, d.milliseconds ?? 0, d.microseconds ?? 0, d.nanoseconds ?? 0);
}
function exactTime(d: DurationLike): bigint {
  if (d.years || d.months || d.weeks || d.days) throw new RangeError("Calendar unit needs a relative date");
  return durationTime(d);
}
function fixed(d: Duration): bigint {
  if (d.years || d.months || d.weeks) throw new RangeError("Calendar unit needs a relative date");
  return BigInt(d.days) * DAY + durationTime(d);
}
function largestRank(d: Duration): number {
  if (d.years) return U_YEAR;
  if (d.months) return U_MONTH;
  if (d.weeks) return U_WEEK;
  if (d.days) return U_DAY;
  if (d.hours) return U_HOUR;
  if (d.minutes) return U_MINUTE;
  if (d.seconds) return U_SECOND;
  if (d.milliseconds) return U_MILLISECOND;
  if (d.microseconds) return U_MICROSECOND;
  return U_NANOSECOND;
}
function balanceRank(n: bigint, maxRank: number): Duration {
  let rem = n;
  const days = maxRank <= U_DAY ? Number(rem / DAY) : 0;
  if (maxRank <= U_DAY) rem %= DAY;
  const hours = maxRank <= U_HOUR ? Number(rem / HOUR) : 0;
  if (maxRank <= U_HOUR) rem %= HOUR;
  const minutes = maxRank <= U_MINUTE ? Number(rem / MINUTE) : 0;
  if (maxRank <= U_MINUTE) rem %= MINUTE;
  const seconds = maxRank <= U_SECOND ? Number(rem / SECOND) : 0;
  if (maxRank <= U_SECOND) rem %= SECOND;
  const ms = maxRank <= U_MILLISECOND ? Number(rem / MILLISECOND) : 0;
  if (maxRank <= U_MILLISECOND) rem %= MILLISECOND;
  const us = maxRank <= U_MICROSECOND ? Number(rem / MICROSECOND) : 0;
  if (maxRank <= U_MICROSECOND) rem %= MICROSECOND;
  return new Duration(0, 0, 0, days, hours, minutes, seconds, ms, us, Number(rem));
}
function balanceTimeParts(n: bigint, maxRank: number): [number, number, number, number, number, number] {
  let rem = n;
  const hours = maxRank <= U_HOUR ? Number(rem / HOUR) : 0;
  if (maxRank <= U_HOUR) rem %= HOUR;
  const minutes = maxRank <= U_MINUTE ? Number(rem / MINUTE) : 0;
  if (maxRank <= U_MINUTE) rem %= MINUTE;
  const seconds = maxRank <= U_SECOND ? Number(rem / SECOND) : 0;
  if (maxRank <= U_SECOND) rem %= SECOND;
  const ms = maxRank <= U_MILLISECOND ? Number(rem / MILLISECOND) : 0;
  if (maxRank <= U_MILLISECOND) rem %= MILLISECOND;
  const us = maxRank <= U_MICROSECOND ? Number(rem / MICROSECOND) : 0;
  if (maxRank <= U_MICROSECOND) rem %= MICROSECOND;
  return [hours, minutes, seconds, ms, us, Number(rem)];
}

function parseRelativeTo(rel: unknown): { zdt?: ZonedDateTime; date?: PlainDate } {
  if (rel === undefined) return {};
  if (rel instanceof ZonedDateTime) return { zdt: rel };
  if (rel instanceof PlainDateTime) return { date: rel.toPlainDate() };
  if (rel instanceof PlainDate) return { date: rel };
  if (typeof rel === "string") {
    const r = parseIso(rel, "relative");
    // Keep a PlainDate until an operation actually needs midnight. The first
    // representable date starts one nanosecond after midnight.
    if (r.zone) return { zdt: zonedFromIso(r, "reject", "compatible") };
    return { date: isoDate(r) };
  }
  if (typeof rel === "object" && rel !== null) {
    const obj = rel as ZonedDateTimeLike;
    if (obj.timeZone !== undefined) return { zdt: ZonedDateTime.from(obj) };
    return { date: PlainDateTime.from(obj).toPlainDate() };
  }
  throw new TypeError("Invalid relativeTo");
}

// Read each supplied field once in Temporal's property order. The dynamic value
// must undergo ToNumber before it can be checked as an integral duration field.
interface DurationInput {
  years?: unknown; months?: unknown; weeks?: unknown; days?: unknown;
  hours?: unknown; minutes?: unknown; seconds?: unknown;
  milliseconds?: unknown; microseconds?: unknown; nanoseconds?: unknown;
}
function durationField(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const n = __toNumber(value);
  if (!Number.isInteger(n)) throw new RangeError("Invalid duration field");
  return n + 0;
}
function durationFields(v: DurationInput, base?: Duration): Duration {
  const days = durationField(v.days), hours = durationField(v.hours);
  const us = durationField(v.microseconds), ms = durationField(v.milliseconds);
  const minutes = durationField(v.minutes), months = durationField(v.months);
  const ns = durationField(v.nanoseconds), seconds = durationField(v.seconds);
  const weeks = durationField(v.weeks), years = durationField(v.years);
  if (years === undefined && months === undefined && weeks === undefined && days === undefined &&
      hours === undefined && minutes === undefined && seconds === undefined && ms === undefined &&
      us === undefined && ns === undefined) throw new TypeError("Missing duration fields");
  return new Duration(years ?? base?.years, months ?? base?.months, weeks ?? base?.weeks, days ?? base?.days,
    hours ?? base?.hours, minutes ?? base?.minutes, seconds ?? base?.seconds,
    ms ?? base?.milliseconds, us ?? base?.microseconds, ns ?? base?.nanoseconds);
}

export class Duration extends __PlatformObject {
  readonly years: number; readonly months: number; readonly weeks: number; readonly days: number;
  readonly hours: number; readonly minutes: number; readonly seconds: number; readonly milliseconds: number;
  readonly microseconds: number; readonly nanoseconds: number;
  constructor(
    years = 0, months = 0, weeks = 0, days = 0, hours = 0, minutes = 0, seconds = 0, milliseconds = 0,
    microseconds = 0, nanoseconds = 0,
  ) {
    super();
    // + 0: a Duration has no -0 field (negated(), a "-PT1H" string)
    this.years = years + 0; this.months = months + 0; this.weeks = weeks + 0; this.days = days + 0;
    this.hours = hours + 0; this.minutes = minutes + 0; this.seconds = seconds + 0; this.milliseconds = milliseconds + 0;
    this.microseconds = microseconds + 0; this.nanoseconds = nanoseconds + 0;
    let direction = 0;
    const all = [years, months, weeks, days, hours, minutes, seconds, milliseconds, microseconds, nanoseconds];
    for (let i = 0; i < all.length; i++) {
      const v = all[i]!;
      if (!Number.isInteger(v) || v * direction < 0) throw new RangeError("Invalid duration");
      if (v) direction = sign(v);
    }
    if (Math.max(Math.abs(years), Math.abs(months), Math.abs(weeks)) >= 4294967296) invalid();
    const total = BigInt(days) * DAY + durationTime(this);
    if (total <= -MAX_DURATION_NS || total >= MAX_DURATION_NS) invalid();
  }
  get "@@toStringTag"(): string { return "Temporal.Duration"; }
  static from(value: DurationLike | string): Duration {
    if (typeof value !== "string") return durationFields(value);
    const m = /^([+-]?)P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)(?:[.,](\d{1,9}))?H)?(?:(\d+)(?:[.,](\d{1,9}))?M)?(?:(\d+)(?:[.,](\d{1,9}))?S)?)?$/i.exec(value);
    if (!m || !/\d/.test(value) || /T$/i.test(value)) return invalid();
    if ((m[7] !== undefined && (m[8] !== undefined || m[10] !== undefined)) ||
        (m[9] !== undefined && m[10] !== undefined)) return invalid();
    const k = m[1] === "-" ? -1 : 1;
    // Scale the final fraction as integer nanoseconds (at most 3.6e12).
    const f = Number((m[7] ?? m[9] ?? m[11] ?? "").padEnd(9, "0")) *
      (m[7] !== undefined ? 3600 : m[9] !== undefined ? 60 : 1);
    return new Duration(
      k * Number(m[2] ?? 0), k * Number(m[3] ?? 0), k * Number(m[4] ?? 0), k * Number(m[5] ?? 0),
      k * Number(m[6] ?? 0), k * (Number(m[8] ?? 0) + Math.floor(f / 60000000000)),
      k * (Number(m[10] ?? 0) + Math.floor(f / 1000000000) % 60),
      k * (Math.floor(f / 1000000) % 1000), k * (Math.floor(f / 1000) % 1000), k * (f % 1000),
    );
  }
  static compare(a: DurationLike | string, b: DurationLike | string, options?: { relativeTo?: RelativeTo }): number {
    const d1 = Duration.from(a);
    const d2 = Duration.from(b);
    const rel = parseRelativeTo(options?.relativeTo);
    // Validate relativeTo even when no date arithmetic is required.
    if (d1.years === d2.years && d1.months === d2.months && d1.weeks === d2.weeks && d1.days === d2.days &&
        d1.hours === d2.hours && d1.minutes === d2.minutes && d1.seconds === d2.seconds &&
        d1.milliseconds === d2.milliseconds && d1.microseconds === d2.microseconds && d1.nanoseconds === d2.nanoseconds) return 0;
    if (largestRank(d1) >= U_HOUR && largestRank(d2) >= U_HOUR) return bigintSign(durationTime(d1) - durationTime(d2));
    if (rel.zdt) {
      return bigintSign(rel.zdt.add(d1).epochNanoseconds - rel.zdt.add(d2).epochNanoseconds);
    }
    if (rel.date) {
      const start = rel.date.toPlainDateTime();
      const e1 = start.add(d1);
      const e2 = start.add(d2);
      return bigintSign(localEpoch(e1.toPlainDate(), e1.toPlainTime()) - localEpoch(e2.toPlainDate(), e2.toPlainTime()));
    }
    return bigintSign(fixed(d1) - fixed(d2));
  }
  with(fields: DurationLike): Duration {
    return durationFields(fields, this);
  }
  add(value: DurationLike | string): Duration {
    const d = Duration.from(value);
    const lhs = largestRank(this), rhs = largestRank(d);
    return balanceRank(fixed(this) + fixed(d), lhs < rhs ? lhs : rhs);
  }
  subtract(value: DurationLike | string): Duration { return this.add(Duration.from(value).negated()); }
  total(options: string | { unit: string; relativeTo?: RelativeTo }): number {
    const unitName = typeof options === "string" ? options : options.unit;
    if (unitName === undefined) throw new RangeError("Missing unit");
    const rank = parseUnit(unitName);
    const rel = parseRelativeTo(typeof options === "string" ? undefined : options.relativeTo);
    if ((rel.zdt || rel.date) && this.blank) return 0;
    if (rel.zdt) {
      const end = rel.zdt.add(this);
      if (rank >= U_HOUR) {
        const diff = end.epochNanoseconds - rel.zdt.epochNanoseconds;
        const u = rankSize(rank);
        return ratio(diff, u);
      }
      return totalZonedDuration(rel.zdt, end, rank);
    }
    if (rel.date) {
      const start = rel.date.toPlainDateTime();
      const end = start.add(this);
      if (rank >= U_HOUR) {
        const diff = localEpoch(end.toPlainDate(), end.toPlainTime()) - BigInt(dateEpochDay(rel.date)) * DAY;
        const u = rankSize(rank);
        return ratio(diff, u);
      }
      return totalRelativeDateDuration(
        rel.date.calendarId,
        dateEpochDay(rel.date), 0n,
        dateEpochDay(end.toPlainDate()), timeValue(end.toPlainTime()),
        rank,
      );
    }
    if (rank <= U_WEEK) throw new RangeError("Calendar unit needs relativeTo");
    const u = rankSize(rank);
    const n = fixed(this);
    return ratio(n, u);
  }
  round(options: string | RoundOptions): Duration {
    const isStr = typeof options === "string";
    const suRaw = isStr ? options : options.smallestUnit;
    const luRaw = isStr ? undefined : options.largestUnit;
    if (suRaw === undefined && luRaw === undefined) throw new RangeError("round() requires smallestUnit or largestUnit");
    const su = suRaw === undefined ? U_NANOSECOND : parseUnit(suRaw);
    const existing = largestRank(this);
    let lu: number;
    if (luRaw === undefined || luRaw === "auto") {
      lu = existing < su ? existing : su;
    } else {
      lu = parseUnit(luRaw);
    }
    if (lu > su) throw new RangeError("largestUnit cannot be smaller than smallestUnit");
    const mode = validateRoundingMode(isStr ? undefined : options.roundingMode, "halfExpand");
    const inc = validateIncrement(isStr ? undefined : options.roundingIncrement, su, su <= U_DAY ? "unbounded" : "time");
    const rel = parseRelativeTo(isStr ? undefined : options.relativeTo);
    if ((rel.zdt || rel.date) && this.blank) return new Duration();
    if (rel.zdt) {
      return diffZoned(rel.zdt, rel.zdt.add(this), lu, su, mode, inc);
    }
    if (rel.date) {
      const start = rel.date.toPlainDateTime();
      return diffPlainDateTime(start, start.add(this), lu, su, mode, inc);
    }
    if (this.years || this.months || this.weeks || lu <= U_WEEK || su <= U_WEEK) {
      throw new RangeError("Calendar unit needs relativeTo");
    }
    const rounded = roundBigInt(fixed(this), BigInt(inc) * rankSize(su), mode, false);
    return balanceRank(rounded, lu);
  }
  get sign(): number {
    return sign(this.years || this.months || this.weeks || this.days || this.hours || this.minutes ||
      this.seconds || this.milliseconds || this.microseconds || this.nanoseconds);
  }
  get blank(): boolean { return this.sign === 0; }
  negated(): Duration {
    return new Duration(
      -this.years, -this.months, -this.weeks, -this.days, -this.hours, -this.minutes,
      -this.seconds, -this.milliseconds, -this.microseconds, -this.nanoseconds,
    );
  }
  abs(): Duration { return this.sign < 0 ? this.negated() : Duration.from(this); }
  toString(options?: TimeToStringOptions): string {
    const prec = parseToStringPrecision(options, false);
    const forceSeconds = prec.digits !== -1;
    let days = this.days, h = this.hours, min = this.minutes;
    let secNs = nanos(0, 0, this.seconds, this.milliseconds, this.microseconds, this.nanoseconds);
    if (prec.digits !== -1 && prec.digits < 9) {
      const q = precisionIncrement(prec);
      // rounding carries up to the duration's largest unit; with a date part, up to days
      const timeMaxRank = this.years || this.months || this.weeks || days ? U_DAY : h !== 0 ? U_HOUR : min !== 0 ? U_MINUTE : U_SECOND;
      const totalTime = BigInt(h) * HOUR + BigInt(min) * MINUTE + secNs;
      const rounded = roundBigInt(totalTime, q, prec.roundingMode, false);
      if (timeMaxRank === U_DAY || timeMaxRank === U_HOUR) {
        if (timeMaxRank === U_DAY) days += Number(rounded / DAY);
        h = Number((timeMaxRank === U_DAY ? rounded % DAY : rounded) / HOUR);
        const r1 = rounded % HOUR;
        min = Number(r1 / MINUTE);
        secNs = r1 % MINUTE;
      } else if (timeMaxRank === U_MINUTE) {
        min = Number(rounded / MINUTE);
        secNs = rounded % MINUTE;
      } else {
        secNs = rounded;
      }
    }
    const isZero = !this.years && !this.months && !this.weeks && !days && !h && !min && secNs === 0n;
    if (isZero && !forceSeconds) return "PT0S";
    const neg = (this.years < 0 || this.months < 0 || this.weeks < 0 || days < 0 ||
      h < 0 || min < 0 || secNs < 0n);
    let out = neg ? "-P" : "P";
    if (this.years) out += Math.abs(this.years) + "Y";
    if (this.months) out += Math.abs(this.months) + "M";
    if (this.weeks) out += Math.abs(this.weeks) + "W";
    if (days) out += Math.abs(days) + "D";
    const showSec = secNs !== 0n || forceSeconds || isZero;
    if (h || min || showSec) out += "T";
    if (h) out += Math.abs(h) + "H";
    if (min) out += Math.abs(min) + "M";
    if (showSec) {
      const absNs = secNs < 0n ? -secNs : secNs;
      out += Number(absNs / SECOND) + formatFraction(Number(absNs % SECOND), prec.digits) + "S";
    }
    return out;
  }
  toLocaleString(locales?: unknown, options?: unknown): string { return __durationToLocaleString(this, locales, options); }
  toJSON(): string { return this.toString(); }
  valueOf(): never { return incomparable(); }
}

function dateAt(days: number, calendar = "iso8601"): PlainDate {
  const t = days * 86400000;
  return new PlainDate(__date_yearFromTime(t), __date_monthFromTime(t) + 1, __date_dateFromTime(t), calendar);
}
function dateText(day: number): string {
  const ms = day * 86400000;
  return yearText(__date_yearFromTime(ms)) + "-" + pad(__date_monthFromTime(ms) + 1) + "-" + pad(__date_dateFromTime(ms));
}
function dateEpochDay(d: PlainDate): number {
  const iso = d.withCalendar("iso8601");
  return daysFromCivil(iso.year, iso.month, iso.day);
}

function isoDate(r: IsoString): PlainDate {
  return new PlainDate(r.year, r.month, r.day, r.calendar);
}
function isoTime(r: IsoString): PlainTime {
  return new PlainTime(r.hour, r.minute, r.second, Math.floor(r.fraction / 1000000),
    Math.floor(r.fraction / 1000) % 1000, r.fraction % 1000);
}
function isoWall(r: IsoString): bigint {
  return BigInt(daysFromCivil(r.year, r.month, r.day)) * DAY + timeValue(isoTime(r));
}

function mergeDateFields(
  calendarId: string,
  curYear: number,
  curMonth: number,
  curMonthCode: string,
  curDay: number,
  fields: DateFieldBag,
  reject: boolean,
): number {
  if (calendarId === "iso8601") {
    const y = fields.year !== undefined ? field(fields.year, -271821, 275760) : curYear;
    let m: number;
    if (fields.month !== undefined || fields.monthCode !== undefined) {
      m = resolveIsoMonth(fields.month, fields.monthCode, reject);
    } else {
      m = curMonth;
    }
    const d = fields.day !== undefined
      ? fieldWithOverflow(fields.day, 1, monthLength(y, m), reject)
      : fieldWithOverflow(curDay, 1, monthLength(y, m), reject);
    return checkDayRange(daysFromCivil(y, m, d));
  }
  const hasEra = fields.era !== undefined || fields.eraYear !== undefined;
  const merged: DateFieldBag = {
    year: fields.year !== undefined ? fields.year : (hasEra ? undefined : curYear),
    era: fields.era,
    eraYear: fields.eraYear,
    month: fields.month,
    monthCode: fields.monthCode !== undefined ? fields.monthCode : (fields.month !== undefined ? undefined : curMonthCode),
    day: fields.day !== undefined ? fields.day : curDay,
  };
  return calEpochFromFields(calendarId, merged, reject);
}

function calendarFields(id: string, day: number): CalendarDate | undefined {
  if (id === "iso8601") return undefined;
  const fields = Calendar.calendarDate(id, day);
  if (!fields.valid) throw new RangeError("Unsupported calendar " + id);
  return fields;
}

export class PlainDate extends __PlatformObject {
  #epoch: number;
  #fields: CalendarDate | undefined;
  readonly calendarId: string;
  constructor(year: number, month: number, day: number, calendar = "iso8601") {
    super();
    const y = field(year, -271821, 275760);
    const m = field(month, 1, 12);
    this.#epoch = checkDayRange(daysFromCivil(y, m, field(day, 1, monthLength(y, m))));
    this.calendarId = calendar.toLowerCase();
    this.#fields = calendarFields(this.calendarId, this.#epoch);
  }
  get "@@toStringTag"(): string { return "Temporal.PlainDate"; }
  static from(value: string | PlainDate | PlainDateLike, options?: OverflowOptions): PlainDate {
    const reject = parseOverflow(options);
    if (value instanceof PlainDate) return dateAt(value.#epoch, value.calendarId);
    if (typeof value === "string") return isoDate(parseIso(value, "date"));
    const whole: unknown = value;
    if (whole instanceof PlainDateTime) return whole.toPlainDate();
    // By its tag: the name of the class would link the time zones into every program that has a PlainDate.
    const tagged = whole as { readonly "@@toStringTag"?: string; toPlainDate(): PlainDate };
    if (tagged["@@toStringTag"] === "Temporal.ZonedDateTime") return tagged.toPlainDate();
    const cal = calendarString(value.calendar ?? "iso8601");
    return dateAt(calEpochFromFields(cal, value, reject), cal);
  }
  static compare(a: PlainDate | PlainDateLike | string, b: PlainDate | PlainDateLike | string): number {
    return sign(PlainDate.from(a).#epoch - PlainDate.from(b).#epoch);
  }
  get year(): number { return this.#fields?.year ?? isoYear(this.#epoch); }
  get month(): number { return this.#fields?.month ?? isoMonth(this.#epoch); }
  get era(): string | undefined { return this.#fields?.era; }
  get eraYear(): number | undefined { return this.#fields?.eraYear; }
  get monthCode(): string { return this.#fields?.monthCode ?? "M" + pad(this.month); }
  get day(): number { return this.#fields?.day ?? isoDay(this.#epoch); }
  get dayOfWeek(): number { return ((this.#epoch + 3) % 7 + 7) % 7 + 1; }
  get dayOfYear(): number { return this.#fields?.dayOfYear ?? this.#epoch - daysFromCivil(this.year, 1, 1) + 1; }
  get daysInWeek(): number { return 7; }
  get daysInMonth(): number { return this.#fields?.daysInMonth ?? monthLength(this.year, this.month); }
  get monthsInYear(): number { return this.#fields?.monthsInYear ?? 12; }
  get daysInYear(): number { return this.#fields?.daysInYear ?? daysFromCivil(this.year + 1, 1, 1) - daysFromCivil(this.year, 1, 1); }
  get inLeapYear(): boolean { return this.#fields?.leap ?? this.daysInYear === 366; }
  get yearOfWeek(): number | undefined { return this.#fields ? undefined : __date_yearFromTime((this.#epoch + 4 - this.dayOfWeek) * 86400000); }
  get weekOfYear(): number | undefined {
    const y = this.yearOfWeek;
    return y === undefined ? undefined : Math.floor((this.#epoch + 4 - this.dayOfWeek - daysFromCivil(y, 1, 1)) / 7) + 1;
  }
  with(fields: PlainDateLike, options?: OverflowOptions): PlainDate {
    rejectCalendarOrTimeZone(fields as { calendar?: unknown; timeZone?: unknown });
    const reject = parseOverflow(options);
    if (fields.year === undefined && fields.month === undefined && fields.monthCode === undefined &&
      fields.day === undefined && fields.era === undefined && fields.eraYear === undefined) {
      throw new TypeError("with() requires at least one date field");
    }
    const epoch = mergeDateFields(this.calendarId, this.year, this.month, this.monthCode, this.day, fields, reject);
    return dateAt(epoch, this.calendarId);
  }
  withCalendar(id: string): PlainDate { return dateAt(this.#epoch, calendarString(id)); }
  add(value: DurationLike | string, options?: OverflowOptions): PlainDate {
    const reject = parseOverflow(options);
    const d = Duration.from(value);
    const extraDays = Number(durationTime(d) / DAY);
    const epoch = calAddDate(this.calendarId, this.#epoch, d.years, d.months, d.weeks, d.days + extraDays, reject);
    return dateAt(epoch, this.calendarId);
  }
  subtract(value: DurationLike | string, options?: OverflowOptions): PlainDate {
    return this.add(Duration.from(value).negated(), options);
  }
  #diff(other: PlainDate | PlainDateLike | string, options: DifferenceOptions | undefined, isSince: boolean): Duration {
    const date = PlainDate.from(other);
    if (date.calendarId !== this.calendarId) throw new RangeError("Different calendars");
    const opt = parseDiffOptions(options, U_YEAR, U_DAY, U_DAY, U_DAY, isSince);
    const [y, m, w, d] = opt.smallestUnit === U_DAY && opt.roundingIncrement === 1
      ? calDateUntil(this.calendarId, this.#epoch, date.#epoch, opt.largestUnit)
      : roundRelativeDateDuration(
        this.calendarId, this.#epoch, 0n, date.#epoch, 0n,
        opt.smallestUnit, opt.largestUnit, opt.roundingIncrement, opt.roundingMode,
      );
    const dur = new Duration(y, m, w, d);
    return isSince ? dur.negated() : dur;
  }
  until(other: PlainDate | PlainDateLike | string, options?: DifferenceOptions): Duration { return this.#diff(other, options, false); }
  since(other: PlainDate | PlainDateLike | string, options?: DifferenceOptions): Duration { return this.#diff(other, options, true); }
  equals(other: PlainDate | PlainDateLike | string): boolean {
    const date = PlainDate.from(other);
    return this.#epoch === date.#epoch && this.calendarId === date.calendarId;
  }
  toPlainYearMonth(): PlainYearMonth {
    const first = this.#epoch - this.day + 1;
    return new PlainYearMonth(isoYear(first), isoMonth(first), this.calendarId, isoDay(first));
  }
  toPlainMonthDay(): PlainMonthDay {
    return this.#fields ? monthDayOf(this.calendarId, this.monthCode, this.day, false) : new PlainMonthDay(this.month, this.day);
  }
  toZonedDateTime(item: string | { timeZone: string; plainTime?: PlainTime | PlainTimeLike | string }): ZonedDateTime {
    if (typeof item === "string") return this.toPlainDateTime().toZonedDateTime(item);
    const pt = item.plainTime !== undefined ? PlainTime.from(item.plainTime) : new PlainTime();
    return this.toPlainDateTime(pt).toZonedDateTime(item.timeZone);
  }
  toPlainDateTime(time?: PlainTime | PlainTimeLike | string): PlainDateTime {
    const t = time === undefined ? new PlainTime() : PlainTime.from(time);
    const date = this.withCalendar("iso8601");
    return new PlainDateTime(date.year, date.month, date.day, t.hour, t.minute, t.second,
      t.millisecond, t.microsecond, t.nanosecond, this.calendarId);
  }
  toString(options?: CalendarToStringOptions): string {
    return dateText(this.#epoch) + calendarAnnotation(this.calendarId, parseCalendarName(options));
  }
  toLocaleString(locales?: unknown, options?: unknown): string {
    return __temporal_toLocaleString(1, this.#epoch * 86400000, this.calendarId, "", locales, options);
  }
  toJSON(): string { return this.toString(); }
  valueOf(): never { return incomparable(); }
}

function timeAt(n: bigint): PlainTime {
  const ns = (n % DAY + DAY) % DAY;
  return new PlainTime(
    Number(ns / HOUR), Number(ns / MINUTE % 60n), Number(ns / SECOND % 60n),
    Number(ns / MILLISECOND % 1000n), Number(ns / MICROSECOND % 1000n), Number(ns % 1000n),
  );
}
function timeValue(t: PlainTime): bigint {
  return nanos(t.hour, t.minute, t.second, t.millisecond, t.microsecond, t.nanosecond);
}
function formatTimeParts(t: PlainTime, digits: number): string {
  if (digits === -2) return pad(t.hour) + ":" + pad(t.minute);
  return pad(t.hour) + ":" + pad(t.minute) + ":" + pad(t.second) +
    formatFraction(t.millisecond * 1000000 + t.microsecond * 1000 + t.nanosecond, digits);
}
export class PlainTime extends __PlatformObject {
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly millisecond: number;
  readonly microsecond: number;
  readonly nanosecond: number;
  constructor(hour?: number, minute?: number, second?: number, millisecond?: number, microsecond?: number, nanosecond?: number) {
    super();
    this.hour = field(hour ?? 0, 0, 23);
    this.minute = field(minute ?? 0, 0, 59);
    this.second = field(second ?? 0, 0, 59);
    this.millisecond = field(millisecond ?? 0, 0, 999);
    this.microsecond = field(microsecond ?? 0, 0, 999);
    this.nanosecond = field(nanosecond ?? 0, 0, 999);
  }
  get "@@toStringTag"(): string { return "Temporal.PlainTime"; }
  static from(value: PlainTime | PlainTimeLike | string, options?: OverflowOptions): PlainTime {
    const reject = parseOverflow(options);
    if (value instanceof PlainTime) return timeAt(timeValue(value));
    if (typeof value === "string") return isoTime(parseIso(value, "time"));
    if (value.hour === undefined && value.minute === undefined && value.second === undefined &&
      value.millisecond === undefined && value.microsecond === undefined && value.nanosecond === undefined) {
      throw new TypeError("Missing time fields");
    }
    return new PlainTime(
      timeFieldWithOverflow(value.hour ?? 0, 23, reject),
      timeFieldWithOverflow(value.minute ?? 0, 59, reject),
      timeFieldWithOverflow(value.second ?? 0, 59, reject),
      timeFieldWithOverflow(value.millisecond ?? 0, 999, reject),
      timeFieldWithOverflow(value.microsecond ?? 0, 999, reject),
      timeFieldWithOverflow(value.nanosecond ?? 0, 999, reject),
    );
  }
  static compare(a: PlainTime | PlainTimeLike | string, b: PlainTime | PlainTimeLike | string): number {
    return bigintSign(timeValue(PlainTime.from(a)) - timeValue(PlainTime.from(b)));
  }
  with(fields: PlainTimeLike, options?: OverflowOptions): PlainTime {
    rejectCalendarOrTimeZone(fields as { calendar?: unknown; timeZone?: unknown });
    const reject = parseOverflow(options);
    if (fields.hour === undefined && fields.minute === undefined && fields.second === undefined &&
      fields.millisecond === undefined && fields.microsecond === undefined && fields.nanosecond === undefined) {
      throw new TypeError("with() requires at least one time field");
    }
    return new PlainTime(
      fields.hour !== undefined ? timeFieldWithOverflow(fields.hour, 23, reject) : this.hour,
      fields.minute !== undefined ? timeFieldWithOverflow(fields.minute, 59, reject) : this.minute,
      fields.second !== undefined ? timeFieldWithOverflow(fields.second, 59, reject) : this.second,
      fields.millisecond !== undefined ? timeFieldWithOverflow(fields.millisecond, 999, reject) : this.millisecond,
      fields.microsecond !== undefined ? timeFieldWithOverflow(fields.microsecond, 999, reject) : this.microsecond,
      fields.nanosecond !== undefined ? timeFieldWithOverflow(fields.nanosecond, 999, reject) : this.nanosecond,
    );
  }
  #diff(other: PlainTime | PlainTimeLike | string, options: DifferenceOptions | undefined, isSince: boolean): Duration {
    const t = PlainTime.from(other);
    const opt = parseDiffOptions(options, U_HOUR, U_NANOSECOND, U_HOUR, U_NANOSECOND, isSince);
    const diff = timeValue(t) - timeValue(this);
    const rounded = roundBigInt(diff, BigInt(opt.roundingIncrement) * rankSize(opt.smallestUnit), opt.roundingMode, false);
    const dur = balanceRank(rounded, opt.largestUnit);
    return isSince ? dur.negated() : dur;
  }
  until(other: PlainTime | PlainTimeLike | string, options?: DifferenceOptions): Duration { return this.#diff(other, options, false); }
  since(other: PlainTime | PlainTimeLike | string, options?: DifferenceOptions): Duration { return this.#diff(other, options, true); }
  round(options: string | RoundOptions): PlainTime { return timeAt(roundTime(timeValue(this), options, false, false)); }
  equals(other: PlainTime | PlainTimeLike | string): boolean { return PlainTime.compare(this, other) === 0; }
  add(value: DurationLike | string): PlainTime { return timeAt(timeValue(this) + durationTime(Duration.from(value))); }
  subtract(value: DurationLike | string): PlainTime { return this.add(Duration.from(value).negated()); }
  toString(options?: TimeToStringOptions): string {
    const prec = parseToStringPrecision(options, true);
    const t = prec.digits === -1 || prec.digits === 9
      ? this
      : timeAt(roundBigInt(timeValue(this), precisionIncrement(prec), prec.roundingMode, true));
    return formatTimeParts(t, prec.digits);
  }
  toLocaleString(locales?: unknown, options?: unknown): string {
    const ms = ((this.hour * 60 + this.minute) * 60 + this.second) * 1000 + this.millisecond;
    return __temporal_toLocaleString(2, ms, "iso8601", "", locales, options);
  }
  toJSON(): string { return this.toString(); }
  valueOf(): never { return incomparable(); }
}

function localEpoch(date: PlainDate, time: PlainTime): bigint {
  return BigInt(dateEpochDay(date)) * DAY + timeValue(time);
}
function localAt(epoch: bigint, calendar = "iso8601"): PlainDateTime {
  return dateAt(Number(floorDiv(epoch, DAY)), calendar).toPlainDateTime(timeAt(epoch));
}
function diffPlainDateTime(
  start: PlainDateTime,
  end: PlainDateTime,
  largestUnit: number,
  smallestUnit: number,
  roundingMode: string,
  roundingIncrement: number,
): Duration {
  if (start.calendarId !== end.calendarId) throw new RangeError("Different calendars");
  const startDay = dateEpochDay(start.toPlainDate());
  const startTimeNs = timeValue(start.toPlainTime());
  const endDay = dateEpochDay(end.toPlainDate());
  const endTimeNs = timeValue(end.toPlainTime());
  const startNs = BigInt(startDay) * DAY + startTimeNs;
  const endNs = BigInt(endDay) * DAY + endTimeNs;
  if (startNs === endNs) return new Duration();
  if (smallestUnit <= U_DAY) {
    const [y, m, w, d] = roundRelativeDateDuration(
      start.calendarId, startDay, startTimeNs, endDay, endTimeNs,
      smallestUnit, largestUnit, roundingIncrement, roundingMode,
    );
    return new Duration(y, m, w, d);
  }
  if (largestUnit >= U_HOUR) {
    const rounded = roundBigInt(endNs - startNs, BigInt(roundingIncrement) * rankSize(smallestUnit), roundingMode, false);
    return balanceRank(rounded, largestUnit);
  }
  const dir = endNs > startNs ? 1 : -1;
  let adjEndDay = endDay;
  let timeDiff = endTimeNs - startTimeNs;
  if (dir > 0 && timeDiff < 0n) { adjEndDay -= 1; timeDiff += DAY; }
  else if (dir < 0 && timeDiff > 0n) { adjEndDay += 1; timeDiff -= DAY; }
  let roundedTime = roundBigInt(timeDiff, BigInt(roundingIncrement) * rankSize(smallestUnit), roundingMode, false);
  if (roundedTime >= DAY) { adjEndDay += 1; roundedTime -= DAY; }
  else if (roundedTime <= -DAY) { adjEndDay -= 1; roundedTime += DAY; }
  const [y, m, w, d] = calDateUntil(start.calendarId, startDay, adjEndDay, largestUnit);
  const [h, min, s, ms, us, ns] = balanceTimeParts(roundedTime, U_HOUR);
  return new Duration(y, m, w, d, h, min, s, ms, us, ns);
}

export class PlainDateTime extends __PlatformObject {
  #date: PlainDate;
  #time: PlainTime;
  constructor(
    year: number, month: number, day: number,
    hour?: number, minute?: number, second?: number, millisecond?: number, microsecond?: number, nanosecond?: number,
    calendar?: string,
  ) {
    super();
    this.#date = new PlainDate(year, month, day, calendar);
    this.#time = new PlainTime(hour, minute, second, millisecond, microsecond, nanosecond);
    if (year <= -271821 && dateEpochDay(this.#date) === MIN_DAY && timeValue(this.#time) === 0n) return invalid();
  }
  get "@@toStringTag"(): string { return "Temporal.PlainDateTime"; }
  static from(value: string | PlainDateTime | PlainDateTimeLike, options?: OverflowOptions): PlainDateTime {
    const reject = parseOverflow(options);
    if (value instanceof PlainDateTime) return value.#date.toPlainDateTime(value.#time);
    if (typeof value === "string") {
      const r = parseIso(value, "date");
      return isoDate(r).toPlainDateTime(isoTime(r));
    }
    const cal = calendarString(value.calendar ?? "iso8601");
    const time = new PlainTime(
      timeFieldWithOverflow(value.hour ?? 0, 23, reject),
      timeFieldWithOverflow(value.minute ?? 0, 59, reject),
      timeFieldWithOverflow(value.second ?? 0, 59, reject),
      timeFieldWithOverflow(value.millisecond ?? 0, 999, reject),
      timeFieldWithOverflow(value.microsecond ?? 0, 999, reject),
      timeFieldWithOverflow(value.nanosecond ?? 0, 999, reject),
    );
    return dateAt(calEpochFromFields(cal, value, reject), cal).toPlainDateTime(time);
  }
  static compare(a: PlainDateTime | PlainDateTimeLike | string, b: PlainDateTime | PlainDateTimeLike | string): number {
    const x = PlainDateTime.from(a);
    const y = PlainDateTime.from(b);
    return bigintSign(localEpoch(x.#date, x.#time) - localEpoch(y.#date, y.#time));
  }
  with(fields: PlainDateTimeLike, options?: OverflowOptions): PlainDateTime {
    rejectCalendarOrTimeZone(fields as { calendar?: unknown; timeZone?: unknown });
    const reject = parseOverflow(options);
    const hasDate = fields.year !== undefined || fields.month !== undefined || fields.monthCode !== undefined ||
      fields.day !== undefined || fields.era !== undefined || fields.eraYear !== undefined;
    const hasTime = fields.hour !== undefined || fields.minute !== undefined || fields.second !== undefined ||
      fields.millisecond !== undefined || fields.microsecond !== undefined || fields.nanosecond !== undefined;
    if (!hasDate && !hasTime) throw new TypeError("with() requires at least one date or time field");
    const date = hasDate
      ? dateAt(mergeDateFields(this.calendarId, this.year, this.month, this.monthCode, this.day, fields, reject), this.calendarId)
      : this.#date;
    const time = hasTime ? this.#time.with(fields, { overflow: reject ? "reject" : "constrain" }) : this.#time;
    return date.toPlainDateTime(time);
  }
  equals(other: PlainDateTime | PlainDateTimeLike | string): boolean {
    const d = PlainDateTime.from(other);
    return d.calendarId === this.calendarId && PlainDateTime.compare(this, d) === 0;
  }
  #diff(other: PlainDateTime | PlainDateTimeLike | string, options: DifferenceOptions | undefined, isSince: boolean): Duration {
    const d = PlainDateTime.from(other);
    if (d.calendarId !== this.calendarId) throw new RangeError("Different calendars");
    const opt = parseDiffOptions(options, U_YEAR, U_NANOSECOND, U_DAY, U_NANOSECOND, isSince);
    const dur = diffPlainDateTime(this, d, opt.largestUnit, opt.smallestUnit, opt.roundingMode, opt.roundingIncrement);
    return isSince ? dur.negated() : dur;
  }
  until(other: PlainDateTime | PlainDateTimeLike | string, options?: DifferenceOptions): Duration { return this.#diff(other, options, false); }
  since(other: PlainDateTime | PlainDateTimeLike | string, options?: DifferenceOptions): Duration { return this.#diff(other, options, true); }
  round(options: string | RoundOptions): PlainDateTime {
    return localAt(localEpoch(this.#date, new PlainTime()) + roundTime(timeValue(this.#time), options, false, true), this.calendarId);
  }
  withCalendar(id: string): PlainDateTime { return this.#date.withCalendar(id).toPlainDateTime(this.#time); }
  withPlainTime(time?: PlainTime | PlainTimeLike | string): PlainDateTime {
    return this.#date.toPlainDateTime(time === undefined ? new PlainTime() : PlainTime.from(time));
  }
  toPlainDate(): PlainDate { return PlainDate.from(this.#date); }
  toPlainTime(): PlainTime { return PlainTime.from(this.#time); }
  add(value: DurationLike | string, options?: OverflowOptions): PlainDateTime {
    const d = Duration.from(value);
    const date = this.#date.add(new Duration(d.years, d.months, d.weeks, d.days), options);
    return localAt(localEpoch(date, this.#time) + durationTime(d), this.calendarId);
  }
  subtract(value: DurationLike | string, options?: OverflowOptions): PlainDateTime {
    return this.add(Duration.from(value).negated(), options);
  }
  toZonedDateTime(zone: string, options?: { disambiguation?: string }): ZonedDateTime {
    const wall = localEpoch(this.#date, this.#time);
    const name = zoneId(timeZoneString(zone));
    const mode = parseDisambiguation(options);
    return new ZonedDateTime(disambiguateWall(name, wall, mode), name, this.calendarId);
  }
  toString(options?: DateTimeToStringOptions): string {
    const calName = parseCalendarName(options);
    const prec = parseToStringPrecision(options, true);
    const dt = prec.digits === -1 || prec.digits === 9
      ? this
      : localAt(localEpoch(this.#date, new PlainTime()) + roundBigInt(timeValue(this.#time), precisionIncrement(prec), prec.roundingMode, true), this.calendarId);
    return dt.#date.withCalendar("iso8601").toString() + "T" + formatTimeParts(dt.#time, prec.digits) +
      calendarAnnotation(this.calendarId, calName);
  }
  toLocaleString(locales?: unknown, options?: unknown): string {
    const ms = Number(floorDiv(localEpoch(this.#date, this.#time), MILLISECOND));
    return __temporal_toLocaleString(3, ms, this.calendarId, "", locales, options);
  }
  toJSON(): string { return this.toString(); }
  valueOf(): never { return incomparable(); }
  get era(): string | undefined { return this.#date.era; }
  get eraYear(): number | undefined { return this.#date.eraYear; }
  get year(): number { return this.#date.year; }
  get month(): number { return this.#date.month; }
  get day(): number { return this.#date.day; }
  get monthCode(): string { return this.#date.monthCode; }
  get calendarId(): string { return this.#date.calendarId; }
  get dayOfWeek(): number { return this.#date.dayOfWeek; }
  get dayOfYear(): number { return this.#date.dayOfYear; }
  get daysInWeek(): number { return this.#date.daysInWeek; }
  get daysInMonth(): number { return this.#date.daysInMonth; }
  get daysInYear(): number { return this.#date.daysInYear; }
  get monthsInYear(): number { return this.#date.monthsInYear; }
  get inLeapYear(): boolean { return this.#date.inLeapYear; }
  get yearOfWeek(): number | undefined { return this.#date.yearOfWeek; }
  get weekOfYear(): number | undefined { return this.#date.weekOfYear; }
  get hour(): number { return this.#time.hour; }
  get minute(): number { return this.#time.minute; }
  get second(): number { return this.#time.second; }
  get millisecond(): number { return this.#time.millisecond; }
  get microsecond(): number { return this.#time.microsecond; }
  get nanosecond(): number { return this.#time.nanosecond; }
}

function parseInstant(s: string): bigint {
  const r = parseIso(s, "instant");
  return isoWall(r) - r.offset!;
}

export class Instant extends __PlatformObject {
  readonly epochNanoseconds: bigint;
  constructor(epochNanoseconds: bigint) {
    super();
    if (typeof epochNanoseconds !== "bigint") throw new TypeError("Expected a bigint");
    if (epochNanoseconds < -LIMIT || epochNanoseconds > LIMIT) throw new RangeError("Instant out of range");
    this.epochNanoseconds = epochNanoseconds;
  }
  get "@@toStringTag"(): string { return "Temporal.Instant"; }
  static fromEpochMilliseconds(ms: number): Instant {
    if (!Number.isInteger(ms)) throw new RangeError("Invalid epochMilliseconds");
    return new Instant(BigInt(ms) * MILLISECOND);
  }
  static fromEpochNanoseconds(ns: bigint): Instant { return new Instant(ns); }
  static from(value: string | Instant): Instant {
    return new Instant(typeof value === "string" ? parseInstant(value) : value.epochNanoseconds);
  }
  static compare(a: Instant | string, b: Instant | string): number {
    return bigintSign(Instant.from(a).epochNanoseconds - Instant.from(b).epochNanoseconds);
  }
  get epochMilliseconds(): number { return Number(floorDiv(this.epochNanoseconds, MILLISECOND)); }
  equals(other: Instant | string): boolean { return Instant.compare(this, other) === 0; }
  add(value: DurationLike | string): Instant { return new Instant(this.epochNanoseconds + exactTime(Duration.from(value))); }
  subtract(value: DurationLike | string): Instant { return new Instant(this.epochNanoseconds - exactTime(Duration.from(value))); }
  #diff(other: Instant | string, options: DifferenceOptions | undefined, isSince: boolean): Duration {
    const inst = Instant.from(other);
    const opt = parseDiffOptions(options, U_HOUR, U_NANOSECOND, U_SECOND, U_NANOSECOND, isSince);
    const diff = inst.epochNanoseconds - this.epochNanoseconds;
    const rounded = roundBigInt(diff, BigInt(opt.roundingIncrement) * rankSize(opt.smallestUnit), opt.roundingMode, false);
    const dur = balanceRank(rounded, opt.largestUnit);
    return isSince ? dur.negated() : dur;
  }
  until(other: Instant | string, options?: DifferenceOptions): Duration { return this.#diff(other, options, false); }
  since(other: Instant | string, options?: DifferenceOptions): Duration { return this.#diff(other, options, true); }
  round(options: string | RoundOptions): Instant { return new Instant(roundTime(this.epochNanoseconds, options, true, false)); }
  toZonedDateTimeISO(timeZone: string): ZonedDateTime { return new ZonedDateTime(this.epochNanoseconds, timeZoneString(timeZone)); }
  toString(options?: InstantToStringOptions): string {
    const prec = parseToStringPrecision(options, true);
    const tzOpt = options?.timeZone;
    const rounded = prec.digits === -1 || prec.digits === 9
      ? this.epochNanoseconds
      : roundBigInt(this.epochNanoseconds, precisionIncrement(prec), prec.roundingMode, true);
    if (tzOpt === undefined) {
      const dt = localAt(rounded);
      return dt.toPlainDate().toString() + "T" + formatTimeParts(dt.toPlainTime(), prec.digits) + "Z";
    }
    const tz = typeof tzOpt === "string" ? zoneId(timeZoneString(tzOpt)) : tzOpt.timeZoneId;
    const off = zoneOffsetNanos(tz, rounded);
    const dt = localAt(rounded + off);
    return dt.toPlainDate().toString() + "T" + formatTimeParts(dt.toPlainTime(), prec.digits) + formatOffsetNanos(roundOffsetToMinute(Number(off)));
  }
  toLocaleString(locales?: unknown, options?: unknown): string {
    return __temporal_toLocaleString(0, this.epochMilliseconds, "iso8601", "", locales, options);
  }
  toJSON(): string { return this.toString(); }
  valueOf(): never { return incomparable(); }
}

export class PlainYearMonth extends __PlatformObject {
  // ISOYearMonthWithinLimits admits the complete first and last months,
  // including reference dates outside PlainDate's day range.
  #epoch: number;
  #fields: CalendarDate | undefined;
  readonly calendarId: string;
  constructor(year: number, month: number, calendar = "iso8601", referenceDay = 1) {
    super();
    const y = field(year, -271821, 275760);
    const m = field(month, 1, 12);
    const length = monthLength(y, m);
    const first = daysFromCivil(y, m, 1);
    if (first > MAX_DAY || first + length <= MIN_DAY) throw new RangeError("Year-month out of range");
    this.#epoch = first + field(referenceDay, 1, length) - 1;
    this.calendarId = calendar.toLowerCase();
    this.#fields = calendarFields(this.calendarId, this.#epoch);
  }
  get "@@toStringTag"(): string { return "Temporal.PlainYearMonth"; }
  #firstDay(): number { return this.#epoch - (this.#fields?.day ?? isoDay(this.#epoch)) + 1; }
  static from(value: string | PlainYearMonth | PlainYearMonthLike, options?: OverflowOptions): PlainYearMonth {
    const reject = parseOverflow(options);
    if (value instanceof PlainYearMonth) {
      return new PlainYearMonth(isoYear(value.#epoch), isoMonth(value.#epoch), value.calendarId, isoDay(value.#epoch));
    }
    if (typeof value === "string") {
      const r = parseIso(value, "yearMonth");
      if (r.calendar === "iso8601") return new PlainYearMonth(r.year, r.month);
      return isoDate(r).toPlainYearMonth();
    }
    const cal = calendarString(value.calendar ?? "iso8601");
    if (cal === "iso8601") {
      const month = positiveDateField(value.month);
      if (value.year === undefined) throw new TypeError("Missing year");
      return new PlainYearMonth(value.year, resolveIsoMonth(month, value.monthCode, reject));
    }
    const epoch = calEpochFromFields(cal, {
      year: value.year, month: value.month, monthCode: value.monthCode,
      era: value.era, eraYear: value.eraYear, calendar: value.calendar, day: 1,
    }, reject);
    return dateAt(epoch, cal).toPlainYearMonth();
  }
  static compare(a: PlainYearMonth | PlainYearMonthLike | string, b: PlainYearMonth | PlainYearMonthLike | string): number {
    return sign(PlainYearMonth.from(a).#epoch - PlainYearMonth.from(b).#epoch);
  }
  with(fields: PlainYearMonthLike, options?: OverflowOptions): PlainYearMonth {
    rejectCalendarOrTimeZone(fields as { calendar?: unknown; timeZone?: unknown });
    const reject = parseOverflow(options);
    if (fields.year === undefined && fields.month === undefined && fields.monthCode === undefined &&
      fields.era === undefined && fields.eraYear === undefined) {
      throw new TypeError("with() requires at least one year or month field");
    }
    const epoch = mergeDateFields(this.calendarId, this.year, this.month, this.monthCode, 1, {
      year: fields.year, month: fields.month, monthCode: fields.monthCode,
      era: fields.era, eraYear: fields.eraYear, day: 1,
    }, reject);
    return dateAt(epoch, this.calendarId).toPlainYearMonth();
  }
  equals(other: PlainYearMonth | PlainYearMonthLike | string): boolean {
    const ym = PlainYearMonth.from(other);
    return this.#epoch === ym.#epoch && this.calendarId === ym.calendarId;
  }
  add(value: DurationLike | string, options?: OverflowOptions): PlainYearMonth {
    const reject = parseOverflow(options);
    const d = Duration.from(value);
    if (d.weeks || d.days || durationTime(d) !== 0n) throw new RangeError("Expected years or months");
    const anchor = d.sign < 0 ? this.daysInMonth : 1;
    // The anchor is internal. An ISO month shift cannot overflow a supplied day.
    const start = this.toPlainDate({ day: anchor });
    return start.add(d, { overflow: reject && this.calendarId !== "iso8601" ? "reject" : "constrain" }).toPlainYearMonth();
  }
  subtract(value: DurationLike | string, options?: OverflowOptions): PlainYearMonth {
    return this.add(Duration.from(value).negated(), options);
  }
  #diff(other: PlainYearMonth | PlainYearMonthLike | string, options: DifferenceOptions | undefined, isSince: boolean): Duration {
    const ym = PlainYearMonth.from(other);
    if (ym.calendarId !== this.calendarId) throw new RangeError("Different calendars");
    const opt = parseDiffOptions(options, U_YEAR, U_MONTH, U_YEAR, U_MONTH, isSince);
    const startDay = checkDayRange(this.#firstDay());
    const endDay = checkDayRange(ym.#firstDay());
    const [y, m] = opt.smallestUnit === U_MONTH && opt.roundingIncrement === 1
      ? calDateUntil(this.calendarId, startDay, endDay, opt.largestUnit)
      : roundRelativeDateDuration(
        this.calendarId, startDay, 0n, endDay, 0n,
        opt.smallestUnit, opt.largestUnit, opt.roundingIncrement, opt.roundingMode,
      );
    const dur = new Duration(y, m);
    return isSince ? dur.negated() : dur;
  }
  until(other: PlainYearMonth | PlainYearMonthLike | string, options?: DifferenceOptions): Duration { return this.#diff(other, options, false); }
  since(other: PlainYearMonth | PlainYearMonthLike | string, options?: DifferenceOptions): Duration { return this.#diff(other, options, true); }
  get year(): number { return this.#fields?.year ?? isoYear(this.#epoch); }
  get month(): number { return this.#fields?.month ?? isoMonth(this.#epoch); }
  get era(): string | undefined { return this.#fields?.era; }
  get eraYear(): number | undefined { return this.#fields?.eraYear; }
  get monthCode(): string { return this.#fields?.monthCode ?? "M" + pad(this.month); }
  get daysInMonth(): number { return this.#fields?.daysInMonth ?? monthLength(this.year, this.month); }
  get monthsInYear(): number { return this.#fields?.monthsInYear ?? 12; }
  get daysInYear(): number { return this.#fields?.daysInYear ?? daysFromCivil(this.year + 1, 1, 1) - daysFromCivil(this.year, 1, 1); }
  get inLeapYear(): boolean { return this.#fields?.leap ?? this.daysInYear === 366; }
  toPlainDate(fields: { day: number }): PlainDate {
    const first = this.#firstDay();
    return dateAt(first + fieldWithOverflow(fields.day, 1, this.daysInMonth, false) - 1, this.calendarId);
  }
  toString(options?: CalendarToStringOptions): string {
    const calName = parseCalendarName(options);
    const showRefDay = this.calendarId !== "iso8601" || calName === "always" || calName === "critical";
    if (!showRefDay) return yearText(this.year) + "-" + pad(this.month);
    return dateText(this.#epoch) + calendarAnnotation(this.calendarId, calName);
  }
  toLocaleString(locales?: unknown, options?: unknown): string {
    return __temporal_toLocaleString(4, this.#epoch * 86400000, this.calendarId, "", locales, options);
  }
  toJSON(): string { return this.toString(); }
  valueOf(): never { return incomparable(); }
}

function monthDayOf(calendar: string, monthCode: string, day: number, reject: boolean): PlainMonthDay {
  const iso = dateAt(calReferenceDay(calendar, monthCode, day, reject), "iso8601");
  return new PlainMonthDay(iso.month, iso.day, calendar, iso.year);
}

export class PlainMonthDay extends __PlatformObject {
  #date: PlainDate;
  constructor(month: number, day: number, calendar = "iso8601", referenceYear = 1972) {
    super();
    this.#date = new PlainDate(referenceYear, month, day, calendar);
  }
  get "@@toStringTag"(): string { return "Temporal.PlainMonthDay"; }
  static from(value: string | PlainMonthDay | PlainMonthDayLike, options?: OverflowOptions): PlainMonthDay {
    const reject = parseOverflow(options);
    if (value instanceof PlainMonthDay) {
      const iso = value.#date.withCalendar("iso8601");
      return new PlainMonthDay(iso.month, iso.day, value.calendarId, iso.year);
    }
    if (typeof value === "string") {
      return isoDate(parseIso(value, "monthDay")).toPlainMonthDay();
    }
    const cal = calendarString(value.calendar ?? "iso8601");
    if (cal === "iso8601") {
      const day = positiveDateField(value.day);
      const month = positiveDateField(value.month);
      const year = value.year;
      const y = year !== undefined ? field(year, -271821, 275760) : 1972;
      if (day === undefined) throw new TypeError("Missing day");
      const m = resolveIsoMonth(month, value.monthCode, reject);
      const d = fieldWithOverflow(day, 1, monthLength(y, m), reject);
      return new PlainMonthDay(m, d, "iso8601", 1972);
    }
    if (value.year === undefined && value.era === undefined && value.eraYear === undefined && value.monthCode !== undefined && value.month === undefined) {
      const day = positiveDateField(value.day);
      if (day === undefined) throw new TypeError("Missing day");
      return monthDayOf(cal, value.monthCode, day, reject);
    }
    const epoch = calEpochFromFields(cal, value, reject);
    return dateAt(epoch, cal).toPlainMonthDay();
  }
  with(fields: PlainMonthDayLike, options?: OverflowOptions): PlainMonthDay {
    rejectCalendarOrTimeZone(fields as { calendar?: unknown; timeZone?: unknown });
    const reject = parseOverflow(options);
    if (fields.month === undefined && fields.monthCode === undefined && fields.day === undefined &&
      fields.year === undefined && fields.era === undefined && fields.eraYear === undefined) {
      throw new TypeError("with() requires at least one month or day field");
    }
    if (this.calendarId === "iso8601") {
      const y = fields.year !== undefined ? field(fields.year, -271821, 275760) : 1972;
      const m = fields.month !== undefined || fields.monthCode !== undefined
        ? resolveIsoMonth(fields.month, fields.monthCode, reject)
        : this.#date.month;
      const d = fields.day !== undefined
        ? fieldWithOverflow(fields.day, 1, monthLength(y, m), reject)
        : fieldWithOverflow(this.day, 1, monthLength(y, m), reject);
      return new PlainMonthDay(m, d, "iso8601", 1972);
    }
    if (fields.year === undefined && fields.era === undefined && fields.eraYear === undefined) {
      if (fields.month !== undefined) throw new TypeError("Missing year: the number of a month needs one in this calendar");
      const day = fields.day === undefined ? this.day : positiveDateField(fields.day)!;
      return monthDayOf(this.calendarId, fields.monthCode ?? this.monthCode, day, reject);
    }
    const epoch = mergeDateFields(this.calendarId, this.#date.year, this.#date.month, this.monthCode, this.day, fields, reject);
    return dateAt(epoch, this.calendarId).toPlainMonthDay();
  }
  equals(other: PlainMonthDay | PlainMonthDayLike | string): boolean {
    return this.#date.equals(PlainMonthDay.from(other).#date);
  }
  get monthCode(): string { return this.#date.monthCode; }
  get day(): number { return this.#date.day; }
  get calendarId(): string { return this.#date.calendarId; }
  toPlainDate(fields: { year: number }): PlainDate {
    if (fields.year === undefined) throw new TypeError("Missing year");
    const { calendarId, monthCode, day } = this;
    return dateAt(calEpochFromFields(calendarId, { year: fields.year, monthCode, day }, false), calendarId);
  }
  toString(options?: CalendarToStringOptions): string {
    const calName = parseCalendarName(options);
    const showRefYear = this.calendarId !== "iso8601" || calName === "always" || calName === "critical";
    if (!showRefYear) return pad(this.#date.month) + "-" + pad(this.day);
    return dateText(dateEpochDay(this.#date)) + calendarAnnotation(this.calendarId, calName);
  }
  toLocaleString(locales?: unknown, options?: unknown): string {
    return __temporal_toLocaleString(5, dateEpochDay(this.#date) * 86400000, this.calendarId, "", locales, options);
  }
  toJSON(): string { return this.toString(); }
  valueOf(): never { return incomparable(); }
}

// ---- Time zone & ZonedDateTime (isolated so unused programs never link jiff/ICU tz) ----

function zonedFromIso(r: IsoString, offsetOpt: string, disamb: string): ZonedDateTime {
  const tz = zoneId(r.zone);
  const wall = isoWall(r);
  const epoch = r.utc ? wall : interpretZonedOffset(tz, wall, r.offset, offsetOpt, disamb, r.offsetToMinute);
  return new ZonedDateTime(epoch, tz, r.calendar);
}

function zoneId(zone?: string): string {
  const id = zone === "" ? undefined : intlDatetimeZoneId(zone ?? ""); // "" asks for the system's zone
  if (id === undefined) throw new RangeError("Invalid time zone " + (zone ?? ""));
  return id;
}
function zoneOffsetNanos(zone: string, epoch: bigint): bigint {
  const seconds = intlDatetimeZoneOffset(zone, Number(floorDiv(epoch, MILLISECOND)));
  if (seconds === undefined) throw new RangeError("Invalid time zone " + zone);
  return BigInt(seconds) * SECOND;
}
function disambiguateWall(name: string, wall: bigint, mode: string): bigint {
  const before = zoneOffsetNanos(name, wall - DAY);
  const after = zoneOffsetNanos(name, wall + DAY);
  const first = wall - before;
  const second = wall - after;
  if (before === after) return first;
  const matchesFirst = zoneOffsetNanos(name, first) === before;
  const matchesSecond = zoneOffsetNanos(name, second) === after;
  if (matchesFirst !== matchesSecond) return matchesFirst ? first : second;
  if (mode === "reject") throw new RangeError("Ambiguous or skipped wall time");
  return (matchesFirst ? mode === "later" : mode === "earlier") ? second : first;
}
function interpretZonedOffset(
  name: string,
  wall: bigint,
  parsedOffset: bigint | undefined,
  offsetOpt: string,
  disamb: string,
  toMinute = false,
): bigint {
  if (parsedOffset === undefined || offsetOpt === "ignore") {
    return disambiguateWall(name, wall, disamb);
  }
  const candidate = wall - parsedOffset;
  if (offsetOpt === "use") return candidate;
  // Matching an offset requires the UTC day of the local date to be in range.
  if (wall < -LIMIT) return invalid();
  const actual = zoneOffsetNanos(name, candidate);
  if (actual === parsedOffset) return candidate;
  // a string's "+HH:MM" also names an offset with seconds (LMT) that rounds to it
  if (toMinute) {
    for (const near of [wall - DAY, wall + DAY]) {
      const offset = zoneOffsetNanos(name, near);
      const epoch = wall - offset;
      if (zoneOffsetNanos(name, epoch) === offset && BigInt(roundOffsetToMinute(Number(offset))) === parsedOffset) return epoch;
    }
  }
  if (offsetOpt === "prefer") return disambiguateWall(name, wall, disamb);
  throw new RangeError("Offset does not match time zone");
}

/**
 * DifferenceZonedDateTime's intermediate point: the end date (walked back by a day correction when the wall time of `end` is
 * earlier than `start`'s) at start's wall time. A zero-day difference is start itself, so a repeated fall-back hour keeps its
 * offset (TEMP-4). Returns [intermediate epoch day, intermediate epoch nanoseconds].
 */
function zonedIntermediate(start: ZonedDateTime, end: ZonedDateTime, dir: number): [number, bigint] {
  const cal = start.calendarId;
  const startDay = dateEpochDay(start.toPlainDate());
  const startTime = start.toPlainTime();
  const endDay = dateEpochDay(end.toPlainDate());
  const timeDiff = timeValue(end.toPlainTime()) - timeValue(startTime);
  let correction = (dir > 0 && timeDiff < 0n) || (dir < 0 && timeDiff > 0n) ? 1 : 0;
  const maxCorrection = dir > 0 ? 2 : 1;
  let day = endDay - correction * dir;
  let ns = start.epochNanoseconds;
  for (;;) {
    ns = day === startDay ? start.epochNanoseconds
      : dateAt(day, cal).toPlainDateTime(startTime).toZonedDateTime(start.timeZoneId).epochNanoseconds;
    if ((end.epochNanoseconds - ns) * BigInt(dir) >= 0n || correction >= maxCorrection) break;
    correction += 1;
    day = endDay - correction * dir;
  }
  return [day, ns];
}

function diffZoned(
  start: ZonedDateTime,
  end: ZonedDateTime,
  largestUnit: number,
  smallestUnit: number,
  roundingMode: string,
  roundingIncrement: number,
): Duration {
  if (start.calendarId !== end.calendarId) throw new RangeError("Different calendars");
  const diffNs = end.epochNanoseconds - start.epochNanoseconds;
  if (largestUnit >= U_HOUR) {
    if (diffNs === 0n) return new Duration();
    const rounded = roundBigInt(diffNs, BigInt(roundingIncrement) * rankSize(smallestUnit), roundingMode, false);
    return balanceRank(rounded, largestUnit);
  }
  // Calendar units need one time zone, even when the two instants are equal (TEMP-5).
  if (start.timeZoneId !== end.timeZoneId) throw new RangeError("Different time zones");
  if (diffNs === 0n) return new Duration();
  const dir = diffNs > 0n ? 1 : -1;
  const startTime = start.toPlainTime();
  const tz = start.timeZoneId;
  const cal = start.calendarId;
  const startDay = dateEpochDay(start.toPlainDate());
  const inter = zonedIntermediate(start, end, dir);
  let adjEndDay = inter[0];
  const probeNs = inter[1];
  if (smallestUnit <= U_DAY) {
    const dur = calDateUntil(cal, startDay, adjEndDay, largestUnit);
    const [y, m, w, d] = nudgeDateDuration(
      dur, dir, end.epochNanoseconds,
      (years, months, weeks, days) => start.add({ years, months, weeks, days }).epochNanoseconds,
      smallestUnit, largestUnit, roundingIncrement, roundingMode,
    );
    return new Duration(y, m, w, d);
  }
  const timeRem = end.epochNanoseconds - probeNs;
  const nextProbe = dateAt(adjEndDay + dir, cal).toPlainDateTime(startTime).toZonedDateTime(tz);
  const daySpan = (nextProbe.epochNanoseconds - probeNs) * BigInt(dir);
  let roundedTime = roundBigInt(timeRem, BigInt(roundingIncrement) * rankSize(smallestUnit), roundingMode, false);
  if (roundedTime * BigInt(dir) >= daySpan) {
    adjEndDay += dir;
    roundedTime -= daySpan * BigInt(dir);
  }
  const [y, m, w, d] = calDateUntil(cal, startDay, adjEndDay, largestUnit);
  const [h, min, s, ms, us, ns] = balanceTimeParts(roundedTime, U_HOUR);
  return new Duration(y, m, w, d, h, min, s, ms, us, ns);
}

function totalZonedDuration(start: ZonedDateTime, end: ZonedDateTime, unitRank: number): number {
  const diffNs = end.epochNanoseconds - start.epochNanoseconds;
  if (diffNs === 0n) return 0;
  const dir = diffNs > 0n ? 1 : -1;
  const cal = start.calendarId;
  const startDay = dateEpochDay(start.toPlainDate());
  const adjEndDay = zonedIntermediate(start, end, dir)[0];
  return totalDateDuration(
    calDateUntil(cal, startDay, adjEndDay, unitRank), dir, end.epochNanoseconds,
    (years, months, weeks, days) => start.add({ years, months, weeks, days }).epochNanoseconds,
    unitRank,
  );
}

export class ZonedDateTime extends __PlatformObject {
  #instant: Instant;
  #local: PlainDateTime;
  readonly timeZoneId: string;
  readonly offsetNanoseconds: number;
  constructor(epochNanoseconds: bigint, timeZone: string, calendar = "iso8601") {
    super();
    this.#instant = new Instant(epochNanoseconds);
    this.timeZoneId = zoneId(timeZone);
    const delta = zoneOffsetNanos(this.timeZoneId, epochNanoseconds);
    this.offsetNanoseconds = Number(delta);
    this.#local = localAt(epochNanoseconds + delta, calendar);
  }
  get "@@toStringTag"(): string { return "Temporal.ZonedDateTime"; }
  static from(value: string | ZonedDateTime | ZonedDateTimeLike, options?: ZonedDateTimeOptions): ZonedDateTime {
    const reject = parseOverflow(options);
    const disamb = parseDisambiguation(options);
    const offsetOpt = parseOffsetOption(options, "reject");
    if (value instanceof ZonedDateTime) return new ZonedDateTime(value.epochNanoseconds, value.timeZoneId, value.calendarId);
    if (typeof value === "string") {
      return zonedFromIso(parseIso(value, "zoned"), offsetOpt, disamb);
    }
    const dt = PlainDateTime.from(value, { overflow: reject ? "reject" : "constrain" });
    const cal = dt.calendarId;
    if (value.timeZone === undefined) throw new TypeError("ZonedDateTime.from requires timeZone");
    const tz = zoneId(timeZoneString(value.timeZone));
    const wall = localEpoch(dt.toPlainDate(), dt.toPlainTime());
    let parsedOff: bigint | undefined;
    if (value.offset !== undefined) {
      parsedOff = parseOffsetNanos(value.offset);
      if (parsedOff === undefined) throw new RangeError("Invalid offset: " + value.offset);
    }
    return new ZonedDateTime(interpretZonedOffset(tz, wall, parsedOff, offsetOpt, disamb), tz, cal);
  }
  static compare(a: ZonedDateTime | ZonedDateTimeLike | string, b: ZonedDateTime | ZonedDateTimeLike | string): number {
    return bigintSign(ZonedDateTime.from(a).epochNanoseconds - ZonedDateTime.from(b).epochNanoseconds);
  }
  with(fields: ZonedDateTimeLike, options?: ZonedDateTimeOptions): ZonedDateTime {
    rejectCalendarOrTimeZone(fields as { calendar?: unknown; timeZone?: unknown });
    const reject = parseOverflow(options);
    const disamb = parseDisambiguation(options);
    const offsetOpt = parseOffsetOption(options, "prefer");
    const hasDate = fields.year !== undefined || fields.month !== undefined || fields.monthCode !== undefined ||
      fields.day !== undefined || fields.era !== undefined || fields.eraYear !== undefined;
    const hasTime = fields.hour !== undefined || fields.minute !== undefined || fields.second !== undefined ||
      fields.millisecond !== undefined || fields.microsecond !== undefined || fields.nanosecond !== undefined;
    if (!hasDate && !hasTime && fields.offset === undefined) {
      throw new TypeError("with() requires at least one field");
    }
    const nextLocal = (hasDate || hasTime)
      ? this.#local.with(fields, { overflow: reject ? "reject" : "constrain" })
      : this.#local;
    const wall = localEpoch(nextLocal.toPlainDate(), nextLocal.toPlainTime());
    let offNs = BigInt(this.offsetNanoseconds);
    if (fields.offset !== undefined) {
      const parsed = parseOffsetNanos(fields.offset);
      if (parsed === undefined) throw new RangeError("Invalid offset: " + fields.offset);
      offNs = parsed;
    }
    return new ZonedDateTime(interpretZonedOffset(this.timeZoneId, wall, offNs, offsetOpt, disamb), this.timeZoneId, this.calendarId);
  }
  withPlainTime(time?: PlainTime | PlainTimeLike | string): ZonedDateTime {
    if (time === undefined) return this.startOfDay();
    return this.toPlainDate().toPlainDateTime(PlainTime.from(time)).toZonedDateTime(this.timeZoneId);
  }
  round(options: string | RoundOptions): ZonedDateTime {
    const isStr = typeof options === "string";
    const suRaw = isStr ? options : options.smallestUnit;
    if (suRaw === undefined) throw new RangeError("Missing smallestUnit");
    const su = parseUnit(suRaw);
    if (su < U_DAY || su > U_NANOSECOND) throw new RangeError("Invalid smallestUnit: " + suRaw);
    const mode = validateRoundingMode(isStr ? undefined : options.roundingMode, "halfExpand");
    const inc = validateIncrement(isStr ? undefined : options.roundingIncrement, su, "time");
    if (su === U_DAY) {
      const start = this.startOfDay().epochNanoseconds;
      const end = this.toPlainDate().add({ days: 1 }).toPlainDateTime().toZonedDateTime(this.timeZoneId).epochNanoseconds;
      const dayLen = end - start;
      const elapsed = this.epochNanoseconds - start;
      const r = roundRational(elapsed, dayLen, 1n, mode, true);
      return new ZonedDateTime(r === 0n ? start : end, this.timeZoneId, this.calendarId);
    }
    const roundedLocal = this.#local.round({ smallestUnit: suRaw, roundingMode: mode, roundingIncrement: inc });
    const wall = localEpoch(roundedLocal.toPlainDate(), roundedLocal.toPlainTime());
    return new ZonedDateTime(
      interpretZonedOffset(this.timeZoneId, wall, BigInt(this.offsetNanoseconds), "prefer", "compatible"),
      this.timeZoneId,
      this.calendarId,
    );
  }
  getTimeZoneTransition(directionParam: string | { direction: string }): ZonedDateTime | null {
    if (directionParam === undefined || directionParam === null) {
      throw new TypeError("getTimeZoneTransition requires direction");
    }
    const dir = typeof directionParam === "string" ? directionParam : directionParam.direction;
    if (dir !== "next" && dir !== "previous") throw new RangeError("Invalid direction: " + String(dir));
    const sub = Number(((this.epochNanoseconds % SECOND) + SECOND) % SECOND);
    const secs = Number((this.epochNanoseconds - BigInt(sub)) / SECOND);
    const tr = intlDatetimeZoneTransition(this.timeZoneId, secs, sub, dir === "next");
    if (tr === undefined) return null;
    return new ZonedDateTime(BigInt(Math.trunc(tr)) * SECOND, this.timeZoneId, this.calendarId);
  }
  equals(other: ZonedDateTime | ZonedDateTimeLike | string): boolean {
    const d = ZonedDateTime.from(other);
    return this.calendarId === d.calendarId && this.timeZoneId === d.timeZoneId && this.epochNanoseconds === d.epochNanoseconds;
  }
  #diff(other: ZonedDateTime | ZonedDateTimeLike | string, options: DifferenceOptions | undefined, isSince: boolean): Duration {
    const d = ZonedDateTime.from(other);
    if (this.calendarId !== d.calendarId) throw new RangeError("Different calendars");
    const opt = parseDiffOptions(options, U_YEAR, U_NANOSECOND, U_HOUR, U_NANOSECOND, isSince);
    const dur = diffZoned(this, d, opt.largestUnit, opt.smallestUnit, opt.roundingMode, opt.roundingIncrement);
    return isSince ? dur.negated() : dur;
  }
  until(other: ZonedDateTime | ZonedDateTimeLike | string, options?: DifferenceOptions): Duration { return this.#diff(other, options, false); }
  since(other: ZonedDateTime | ZonedDateTimeLike | string, options?: DifferenceOptions): Duration { return this.#diff(other, options, true); }
  get epochNanoseconds(): bigint { return this.#instant.epochNanoseconds; }
  get epochMilliseconds(): number { return this.#instant.epochMilliseconds; }
  get offset(): string { return formatOffsetNanos(this.offsetNanoseconds); }
  get era(): string | undefined { return this.#local.era; }
  get eraYear(): number | undefined { return this.#local.eraYear; }
  get year(): number { return this.#local.year; }
  get month(): number { return this.#local.month; }
  get day(): number { return this.#local.day; }
  get monthCode(): string { return this.#local.monthCode; }
  get calendarId(): string { return this.#local.calendarId; }
  get dayOfWeek(): number { return this.#local.dayOfWeek; }
  get dayOfYear(): number { return this.#local.dayOfYear; }
  get daysInWeek(): number { return this.#local.daysInWeek; }
  get daysInMonth(): number { return this.#local.daysInMonth; }
  get daysInYear(): number { return this.#local.daysInYear; }
  get monthsInYear(): number { return this.#local.monthsInYear; }
  get inLeapYear(): boolean { return this.#local.inLeapYear; }
  get yearOfWeek(): number | undefined { return this.#local.yearOfWeek; }
  get weekOfYear(): number | undefined { return this.#local.weekOfYear; }
  get hour(): number { return this.#local.hour; }
  get minute(): number { return this.#local.minute; }
  get second(): number { return this.#local.second; }
  get millisecond(): number { return this.#local.millisecond; }
  get microsecond(): number { return this.#local.microsecond; }
  get nanosecond(): number { return this.#local.nanosecond; }
  startOfDay(): ZonedDateTime { return this.toPlainDate().toPlainDateTime().toZonedDateTime(this.timeZoneId); }
  get hoursInDay(): number {
    const next = this.toPlainDate().add({ days: 1 }).toPlainDateTime().toZonedDateTime(this.timeZoneId);
    return Number(next.epochNanoseconds - this.startOfDay().epochNanoseconds) / 3600000000000;
  }
  withCalendar(id: string): ZonedDateTime { return new ZonedDateTime(this.epochNanoseconds, this.timeZoneId, calendarString(id)); }
  toInstant(): Instant { return Instant.from(this.#instant); }
  toPlainDateTime(): PlainDateTime { return PlainDateTime.from(this.#local); }
  toPlainDate(): PlainDate { return this.#local.toPlainDate(); }
  toPlainTime(): PlainTime { return this.#local.toPlainTime(); }
  withTimeZone(zone: string): ZonedDateTime { return new ZonedDateTime(this.epochNanoseconds, timeZoneString(zone), this.calendarId); }
  add(value: DurationLike | string, options?: OverflowOptions): ZonedDateTime {
    const d = Duration.from(value);
    let epoch = this.epochNanoseconds;
    if (d.days || d.weeks || d.months || d.years) {
      epoch = this.#local.add(new Duration(d.years, d.months, d.weeks, d.days), options).toZonedDateTime(this.timeZoneId).epochNanoseconds;
    } else {
      parseOverflow(options);
    }
    return new ZonedDateTime(epoch + durationTime(d), this.timeZoneId, this.calendarId);
  }
  subtract(value: DurationLike | string, options?: OverflowOptions): ZonedDateTime {
    return this.add(Duration.from(value).negated(), options);
  }
  toString(options?: ZonedDateTimeToStringOptions): string {
    const calName = parseCalendarName(options);
    const tzName = parseTimeZoneName(options);
    const showOff = parseShowOffset(options);
    const prec = parseToStringPrecision(options, true);
    const z = prec.digits === -1 || prec.digits === 9
      ? this
      : new ZonedDateTime(roundBigInt(this.epochNanoseconds, precisionIncrement(prec), prec.roundingMode, true), this.timeZoneId, this.calendarId);
    const offStr = showOff === "never" ? "" : formatOffsetNanos(roundOffsetToMinute(z.offsetNanoseconds));
    const tzStr = tzName === "never" ? "" : (tzName === "critical" ? "[!" : "[") + z.timeZoneId + "]";
    return z.toPlainDate().withCalendar("iso8601").toString() + "T" + formatTimeParts(z.toPlainTime(), prec.digits) +
      offStr + tzStr + calendarAnnotation(z.calendarId, calName);
  }
  toLocaleString(locales?: unknown, options?: unknown): string {
    return __temporal_toLocaleString(6, this.epochMilliseconds, this.calendarId, this.timeZoneId, locales, options);
  }
  toJSON(): string { return this.toString(); }
  valueOf(): never { return incomparable(); }
}

function Now$instant(): Instant {
  const t = Process.wallTime();
  return new Instant(BigInt(Math.trunc(t.seconds)) * SECOND + BigInt(t.nanoseconds));
}
function Now$timeZoneId(): string { return zoneId(); }
function Now$zonedDateTimeISO(zone = zoneId()): ZonedDateTime { return Now$instant().toZonedDateTimeISO(zone); }
function Now$plainDateTimeISO(zone = zoneId()): PlainDateTime { return Now$zonedDateTimeISO(zone).toPlainDateTime(); }
function Now$plainDateISO(zone = zoneId()): PlainDate { return Now$zonedDateTimeISO(zone).toPlainDate(); }
function Now$plainTimeISO(zone = zoneId()): PlainTime { return Now$zonedDateTimeISO(zone).toPlainTime(); }

/** `Temporal.Now` as a value: a plain namespace object (not a class), so `typeof Temporal.Now` is "object" as in Node. */
class NowNamespace {
  get "@@toStringTag"(): string { return "Temporal.Now"; }
  toString(): string { return "[object Temporal.Now]"; }
  instant(): Instant { return Now$instant(); }
  timeZoneId(): string { return Now$timeZoneId(); }
  zonedDateTimeISO(zone = zoneId()): ZonedDateTime { return Now$zonedDateTimeISO(zone); }
  plainDateTimeISO(zone = zoneId()): PlainDateTime { return Now$plainDateTimeISO(zone); }
  plainDateISO(zone = zoneId()): PlainDate { return Now$plainDateISO(zone); }
  plainTimeISO(zone = zoneId()): PlainTime { return Now$plainTimeISO(zone); }
}
export const __lib_Temporal$Now: NowNamespace = new NowNamespace();
const Now$toStringTag = "Temporal.Now";

/** The `Temporal` namespace as a value (`const T = Temporal`); its members resolve statically. */
class TemporalNamespace {
  get "@@toStringTag"(): string { return "Temporal"; }
  toString(): string { return "[object Temporal]"; }
}
export const __lib_Temporal: unknown = new TemporalNamespace();

export {
  Instant as __lib_Temporal$Instant,
  Duration as __lib_Temporal$Duration,
  PlainDate as __lib_Temporal$PlainDate,
  PlainTime as __lib_Temporal$PlainTime,
  PlainDateTime as __lib_Temporal$PlainDateTime,
  PlainYearMonth as __lib_Temporal$PlainYearMonth,
  PlainMonthDay as __lib_Temporal$PlainMonthDay,
  ZonedDateTime as __lib_Temporal$ZonedDateTime,
  Now$instant as __lib_Temporal$Now$instant,
  Now$timeZoneId as __lib_Temporal$Now$timeZoneId,
  Now$zonedDateTimeISO as __lib_Temporal$Now$zonedDateTimeISO,
  Now$plainDateTimeISO as __lib_Temporal$Now$plainDateTimeISO,
  Now$plainDateISO as __lib_Temporal$Now$plainDateISO,
  Now$plainTimeISO as __lib_Temporal$Now$plainTimeISO,
  Now$toStringTag as __lib_Temporal$Now$$toStringTag,
};
