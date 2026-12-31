import { isUnicodeType, unicodeKeyword, dropUnicodeKeyword, resolveNumberingSystem } from "./options.js";
import { __PlatformObject } from "../values/platform.js";
import { is } from "lith:internal:core";
// Intl.DateTimeFormat, Intl.RelativeTimeFormat and Date.prototype.toLocale*: options are read and validated per ECMA-402
// (CreateDateTimeFormat; required / defaults of ToDateTimeOptions), with V8's error messages. Formatting is in Rust (crates/lith-intl:
// ICU4X's Gregorian calendar and zone names; jiff reads the zone rules of the operating system's zoneinfo). Behaviour can differ from V8.
import type { Opaque } from "lith:internal:system";
import {
  intlCoreLocaleExpand, intlCoreLocaleInfo, intlDatetimeFormat, intlDatetimeHourCycle, intlDatetimeLocale, intlDatetimeNew, intlDatetimeParts,
  intlDatetimeTimeZone, intlRelativeLocale, intlRelativeFormat, intlRelativeNew, intlRelativeParts,
} from "lith:internal:system";
import { hostTimeNow } from "lith:internal:runtime";
import { RangeError, TypeError } from "../values/errors.js";
import { __toNumber, __rt_toString, __rt_truthy } from "../values/core.js";
import { Date, daysFromCivil } from "../time/date.js";
import { Instant, PlainDate, PlainTime, PlainDateTime, PlainYearMonth, PlainMonthDay, ZonedDateTime } from "../time/temporal.js";
import { __newObject, __objSet } from "../values/object.js";
import {
  __intl_numberOption, __intl_optionsObject, __intl_parts, __intl_requestedLocales, __intl_resolveLocale, __intl_stringOption,
  __intl_supportedLocalesOf,
} from "./options.js";

// ---- DateTimeFormat --------------------------------------------------------------------------------------

type DateTimeOptions = {
  localeMatcher?: unknown; calendar?: unknown; numberingSystem?: unknown; hour12?: unknown; hourCycle?: unknown; timeZone?: unknown;
  weekday?: unknown; era?: unknown; year?: unknown; month?: unknown; day?: unknown; dayPeriod?: unknown; hour?: unknown; minute?: unknown;
  second?: unknown; fractionalSecondDigits?: unknown; timeZoneName?: unknown; formatMatcher?: unknown; dateStyle?: unknown; timeStyle?: unknown;
};

const DTF = "Intl.DateTimeFormat";

/** Resolved options (an empty string means not given) */
class DateTimeState {
  locale = "";
  numberingSystem = "latn";
  timeZone = "";
  hourCycle = "";
  weekday = "";
  era = "";
  year = "";
  month = "";
  day = "";
  dayPeriod = "";
  hour = "";
  minute = "";
  second = "";
  fsd = 0;
  timeZoneName = "";
  dateStyle = "";
  timeStyle = "";
  hasExplicit = false;
  reqLocale = "";
  hcOpt = "";
  /** ECMA-402 [[Calendar]]; an empty string defers to the locale default */
  calendar = "";
}

/**
 * ECMA-402 [[Calendar]] (CreateDateTimeFormat; resolvedOptions().calendar and the calendar check of Temporal use it):
 * options.calendar, else the -u-ca- of the matched locale (multi-part names taken whole: islamic-umalqura, ethiopic-amete-alem → ethioaa),
 * else (absent or unknown) the CLDR default calendar of the locale (first preference of calendarPreferenceData, by region: TH Buddhist, AF / IR Persian, others Gregorian,
 * as Node 26: th / th-TH → buddhist, fa / fa-IR / fa-AF / ps → persian, ar-SA → gregory). The region is the one written in the tag, else
 * inferred from likely subtags (UTS #35, ICU4X AnyCalendarKind). V8 first falls back through ICU4C's own locale table (en-TH → en), so such combinations may differ.
 * ISO date style and Temporal checks share this choice.
 */
function calendarOf(st: DateTimeState): string {
  if (st.calendar.length > 0) return st.calendar;
  const region = intlCoreLocaleInfo(intlCoreLocaleExpand(st.locale, true)).region;
  st.calendar = region === "TH" ? "buddhist" : region === "AF" || region === "IR" ? "persian" : "gregory";
  return st.calendar;
}

function canonicalCalendar(c: string): string {
  const l = c.toLowerCase();
  const id = l === "gregorian" ? "gregory" : l === "islamicc" ? "islamic-civil" : l === "ethiopic-amete-alem" ? "ethioaa" : l;
  switch (id) {
    case "buddhist": case "chinese": case "coptic": case "dangi": case "ethioaa": case "ethiopic":
    case "gregory": case "hebrew": case "indian": case "islamic": case "islamic-civil": case "islamic-rgsa":
    case "islamic-tbla": case "islamic-umalqura": case "iso8601": case "japanese": case "persian": case "roc":
      return id;
    default: return "";
  }
}

/**
 * ECMA-402 CreateDateTimeFormat: required 0 = any, 1 = date, 2 = time; defaults 0 = date, 1 = time, 2 = all.
 * Returns the formatter handle and the resolved options.
 */
function createDateTimeFormat(locales: unknown, options: unknown, required: number, defaults: number): [Opaque, DateTimeState] {
  const req = __intl_requestedLocales(locales);
  const has = __intl_optionsObject(options);
  const o = has ? options as DateTimeOptions : ({} as DateTimeOptions);
  const st = new DateTimeState();
  __intl_stringOption(o.localeMatcher, ["lookup", "best fit"], "localeMatcher", DTF, "best fit");
  const calendar = o.calendar;
  if (!is.undefined(calendar)) {
    const c = __rt_toString(calendar);
    if (!isUnicodeType(c)) throw new RangeError(`Invalid calendar : ${c}`);
    st.calendar = canonicalCalendar(c);
  }
  const nuOption = o.numberingSystem;
  let n = "";
  if (!is.undefined(nuOption)) {
    n = __rt_toString(nuOption);
    if (!isUnicodeType(n)) throw new RangeError(`Invalid numberingSystem : ${n}`);
  }
  const h12 = o.hour12;
  let hc = __intl_stringOption(o.hourCycle, ["h11", "h12", "h23", "h24"], "hourCycle", DTF, "");
  st.locale = __intl_resolveLocale(req, ["ca", "nu", "hc"]);
  const ca = canonicalCalendar((unicodeKeyword(st.locale, "ca") ?? ""));
  if (st.calendar.length === 0) st.calendar = ca;
  st.locale = dropUnicodeKeyword(st.locale, "ca");
  // -u-hc-…: used when hour12 / hourCycle are absent; hour12 picks the one with the same 12 / 24-hour system (else h12 / h23);
  // an invalid value, or one differing from the final hour cycle, is removed from the locale (as V8)
  let ext = (unicodeKeyword(st.locale, "hc") ?? "");
  if (ext !== "h11" && ext !== "h12" && ext !== "h23" && ext !== "h24") ext = "";
  if (!is.undefined(h12)) {
    if (__rt_truthy(h12)) hc = ext === "h11" || ext === "h12" ? ext : "h12";
    else hc = ext === "h23" || ext === "h24" ? ext : "h23";
  } else if (hc.length === 0) hc = ext;
  if (ext.length === 0 || ext !== hc) st.locale = dropUnicodeKeyword(st.locale, "hc");
  const nu = resolveNumberingSystem(st.locale, n);
  if (nu.system.length > 0) st.numberingSystem = nu.system;
  const zone = o.timeZone;
  if (!is.undefined(zone)) {
    st.timeZone = __rt_toString(zone);
    if (st.timeZone.length === 0) throw new RangeError("Invalid time zone specified: "); // to ICU it is the system's zone
  }
  st.weekday = __intl_stringOption(o.weekday, ["narrow", "short", "long"], "weekday", DTF, "");
  st.era = __intl_stringOption(o.era, ["narrow", "short", "long"], "era", DTF, "");
  st.year = __intl_stringOption(o.year, ["2-digit", "numeric"], "year", DTF, "");
  st.month = __intl_stringOption(o.month, ["2-digit", "numeric", "narrow", "short", "long"], "month", DTF, "");
  st.day = __intl_stringOption(o.day, ["2-digit", "numeric"], "day", DTF, "");
  st.dayPeriod = __intl_stringOption(o.dayPeriod, ["narrow", "short", "long"], "dayPeriod", DTF, "");
  st.hour = __intl_stringOption(o.hour, ["2-digit", "numeric"], "hour", DTF, "");
  st.minute = __intl_stringOption(o.minute, ["2-digit", "numeric"], "minute", DTF, "");
  st.second = __intl_stringOption(o.second, ["2-digit", "numeric"], "second", DTF, "");
  st.fsd = __intl_numberOption(o.fractionalSecondDigits, 1, 3, 0, "fractionalSecondDigits");
  st.timeZoneName = __intl_stringOption(o.timeZoneName, ["short", "long", "shortOffset", "longOffset", "shortGeneric", "longGeneric"], "timeZoneName", DTF, "");
  __intl_stringOption(o.formatMatcher, ["basic", "best fit"], "formatMatcher", DTF, "best fit");
  st.dateStyle = __intl_stringOption(o.dateStyle, ["full", "long", "medium", "short"], "dateStyle", DTF, "");
  st.timeStyle = __intl_stringOption(o.timeStyle, ["full", "long", "medium", "short"], "timeStyle", DTF, "");
  const hasDate = st.weekday.length > 0 || st.year.length > 0 || st.month.length > 0 || st.day.length > 0;
  const hasTime = st.dayPeriod.length > 0 || st.hour.length > 0 || st.minute.length > 0 || st.second.length > 0 || st.fsd > 0;
  st.hasExplicit = hasDate || hasTime || st.dateStyle.length > 0 || st.timeStyle.length > 0 || st.era.length > 0 || st.timeZoneName.length > 0;
  // ICU selects the pattern through the Unicode ca key. An explicit option affects only the formatter and adds no extension to resolvedOptions().locale.
  const iso = st.dateStyle.length > 0 && st.calendar === "iso8601";
  st.reqLocale = iso ? nu.format + (nu.format.includes("-u-") ? "-" : "-u-") + "ca-iso8601" : nu.format;
  st.hcOpt = hc;
  if (st.dateStyle.length > 0 || st.timeStyle.length > 0) {
    if (hasDate || hasTime || st.era.length > 0 || st.timeZoneName.length > 0) throw new TypeError("Invalid option : option");
    if (required === 1 && st.timeStyle.length > 0) throw new TypeError("Invalid option : timeStyle");
    if (required === 2 && st.dateStyle.length > 0) throw new TypeError("Invalid option : dateStyle");
  } else {
    let need = true;
    if (required !== 2 && hasDate) need = false;
    if (required !== 1 && hasTime) need = false;
    if (need && defaults !== 1) {
      st.year = "numeric";
      st.month = "numeric";
      st.day = "numeric";
    }
    if (need && defaults !== 0) {
      st.hour = "numeric";
      st.minute = "numeric";
      st.second = "numeric";
    }
  }
  const h = intlDatetimeNew(st.reqLocale, st.dateStyle, st.timeStyle, st.weekday, st.era, st.year, st.month, st.day, st.hour, st.minute,
    st.second, st.timeZoneName, hc, st.timeZone, st.fsd);
  if (h === undefined) throw new RangeError(`Invalid time zone specified: ${st.timeZone}`);
  st.locale = nu.locale === nu.format ? intlDatetimeLocale(h) : dropUnicodeKeyword(intlDatetimeLocale(h), "nu");
  if (iso && ca !== "iso8601") {
    st.locale = dropUnicodeKeyword(st.locale, "ca");
  }
  st.timeZone = intlDatetimeTimeZone(h);
  st.hourCycle = intlDatetimeHourCycle(h);
  return [h, st];
}

/** Argument of format: undefined is now; anything else goes through ToNumber (a Date gives its time value) then TimeClip; NaN throws RangeError */
function timeValueOf(date: unknown): number {
  let t: number;
  if (is.undefined(date)) t = hostTimeNow();
  else if (date instanceof Date) t = (date as Date).getTime();
  else t = __toNumber(date);
  if (t !== t || Math.abs(t) > 8.64e15) throw new RangeError("Invalid time value");
  return Math.trunc(t);
}

function buildHandleFromState(st: DateTimeState, dateStyle: string, timeStyle: string, weekday: string, era: string,
  year: string, month: string, day: string, hour: string, minute: string, second: string,
  tzName: string, timeZone: string, fsd: number): Opaque {
  const h = intlDatetimeNew(st.reqLocale || st.locale, dateStyle, timeStyle, weekday, era, year, month, day,
    hour, minute, second, tzName, st.hcOpt, timeZone, fsd);
  if (h === undefined) throw new RangeError(`Invalid time zone specified: ${timeZone}`);
  return h;
}

/** Temporal kinds: 0=Instant, 1=PlainDate, 2=PlainTime, 3=PlainDateTime, 4=PlainYearMonth, 5=PlainMonthDay, 6=ZonedDateTime */
const T_INSTANT = 0;
const T_DATE = 1;
const T_TIME = 2;
const T_DATETIME = 3;
const T_YEARMONTH = 4;
const T_MONTHDAY = 5;
const T_ZONED = 6;

/**
 * Calendar check of a Temporal value: DateTimeFormat#format / formatToParts and toLocaleString of every Temporal class go through here only
 * (ECMA-402 HandleDateTimeValue / Temporal §15.11.2, so the two paths cannot diverge). The formatter's calendar is calendarOf(st):
 * the calendarId of PlainYearMonth / PlainMonthDay must equal it; PlainDate / PlainDateTime / ZonedDateTime have it or iso8601;
 * Instant and PlainTime carry no calendar. After the check, a formatter calendar that is not Gregorian (iso8601 included: CLDR's ISO-8601 calendar has its own format 2024-03-15,
 * and DateTimeFormat of lith-intl has only the Gregorian FixedCalendar<Gregorian>) throws RangeError instead of printing wrong year / month / day as Gregorian.
 */
function checkTemporalCalendar(st: DateTimeState, kind: number, calendarId: string): void {
  if (kind === T_TIME) return;
  const cal = calendarOf(st);
  // Compared after the same canonicalization as [[Calendar]] (the calendarId of a Temporal value should already be canonical: ethiopic-amete-alem is ethioaa)
  const id = canonicalCalendar(calendarId);
  if (id.length > 0) calendarId = id;
  if (kind === T_YEARMONTH || kind === T_MONTHDAY) {
    if (calendarId !== cal) throw new RangeError("Mismatched calendars.");
  } else if (kind !== T_INSTANT) {
    if (calendarId !== "iso8601" && calendarId !== cal) throw new RangeError("Mismatched calendars.");
  }
  if (cal !== "gregory") throw new RangeError(`Unsupported calendar for Temporal formatting: ${cal}`);
}

/**
 * Temporal value of DateTimeFormat#format / formatToParts: after the calendar check (checkTemporalCalendar) it gives the formatter handle and time value.
 * Returns undefined for a non-Temporal value, or for an Instant that uses the formatter's own fields.
 */
function resolveTemporalFormat(st: DateTimeState, value: unknown): [Opaque, number] | undefined {
  if (value instanceof ZonedDateTime) {
    throw new TypeError("Invalid argument for Temporal [object Temporal.ZonedDateTime]");
  }
  if (value instanceof Instant) {
    checkTemporalCalendar(st, T_INSTANT, "iso8601");
    if (!st.hasExplicit) {
      const h = buildHandleFromState(st, "", "", "", "", "numeric", "numeric", "numeric", "numeric", "numeric", "numeric", "", st.timeZone, 0);
      return [h, value.epochMilliseconds];
    }
    return undefined;
  }
  if (value instanceof PlainDate) {
    checkTemporalCalendar(st, T_DATE, value.calendarId);
    const iso = value.withCalendar("iso8601");
    const ms = daysFromCivil(iso.year, iso.month, iso.day) * 86400000;
    return [resolveTemporalHandle(st, T_DATE, " in DateTimeFormat"), ms];
  }
  if (value instanceof PlainTime) {
    const ms = ((value.hour * 60 + value.minute) * 60 + value.second) * 1000 + value.millisecond;
    return [resolveTemporalHandle(st, T_TIME, " in DateTimeFormat"), ms];
  }
  if (value instanceof PlainDateTime) {
    checkTemporalCalendar(st, T_DATETIME, value.calendarId);
    const iso = value.toPlainDate().withCalendar("iso8601");
    const ms = daysFromCivil(iso.year, iso.month, iso.day) * 86400000 +
      ((value.hour * 60 + value.minute) * 60 + value.second) * 1000 + value.millisecond;
    return [resolveTemporalHandle(st, T_DATETIME, " in DateTimeFormat"), ms];
  }
  if (value instanceof PlainYearMonth) {
    checkTemporalCalendar(st, T_YEARMONTH, value.calendarId);
    const iso = value.toPlainDate({ day: 1 }).withCalendar("iso8601");
    const ms = daysFromCivil(iso.year, iso.month, iso.day) * 86400000;
    return [resolveTemporalHandle(st, T_YEARMONTH, " in DateTimeFormat"), ms];
  }
  if (value instanceof PlainMonthDay) {
    checkTemporalCalendar(st, T_MONTHDAY, value.calendarId);
    const iso = value.toPlainDate({ year: 1972 }).withCalendar("iso8601");
    const ms = daysFromCivil(iso.year, iso.month, iso.day) * 86400000;
    return [resolveTemporalHandle(st, T_MONTHDAY, " in DateTimeFormat"), ms];
  }
  return undefined;
}

export class DateTimeFormat extends __PlatformObject {
  get "@@toStringTag"(): string { return "Intl.DateTimeFormat"; }
  #h: Opaque;
  #st: DateTimeState;

  constructor(locales?: unknown, options?: unknown) {
    super();
    const r = createDateTimeFormat(locales, options, 0, 0);
    this.#h = r[0];
    this.#st = r[1];
  }

  // JS format is a getter giving a function bound to this formatter (`dates.map(f.format)`); built on first access, then reused
  #bound: ((date?: unknown) => string) | null = null;
  get format(): (date?: unknown) => string {
    let f = this.#bound;
    if (f === null) {
      const h = this.#h;
      const st = this.#st;
      f = (date?: unknown): string => {
        if (date instanceof Instant) {
          const custom = resolveTemporalFormat(st, date);
          return custom ? intlDatetimeFormat(custom[0], custom[1]) : intlDatetimeFormat(h, date.epochMilliseconds);
        }
        if (date !== null && typeof date === "object" && !(date instanceof Date)) {
          const custom = resolveTemporalFormat(st, date);
          if (custom) return intlDatetimeFormat(custom[0], custom[1]);
        }
        return intlDatetimeFormat(h, timeValueOf(date));
      };
      this.#bound = f;
    }
    return f;
  }

  formatToParts(date?: unknown): { type: string; value: string }[] {
    if (date instanceof Instant) {
      const custom = resolveTemporalFormat(this.#st, date);
      return __intl_parts(custom ? intlDatetimeParts(custom[0], custom[1]) : intlDatetimeParts(this.#h, date.epochMilliseconds));
    }
    if (date !== null && typeof date === "object" && !(date instanceof Date)) {
      const custom = resolveTemporalFormat(this.#st, date);
      if (custom) return __intl_parts(intlDatetimeParts(custom[0], custom[1]));
    }
    return __intl_parts(intlDatetimeParts(this.#h, timeValueOf(date)));
  }

  resolvedOptions(): unknown {
    const st = this.#st;
    const o = __newObject();
    __objSet(o, "locale", st.locale);
    __objSet(o, "calendar", calendarOf(st));
    __objSet(o, "numberingSystem", st.numberingSystem);
    __objSet(o, "timeZone", st.timeZone);
    if (st.hourCycle.length > 0) {
      __objSet(o, "hourCycle", st.hourCycle);
      __objSet(o, "hour12", st.hourCycle === "h11" || st.hourCycle === "h12");
    }
    // dayPeriod is not reported: it has no effect 
    const comps = ["weekday", "era", "year", "month", "day", "hour", "minute", "second"];
    const vals = [st.weekday, st.era, st.year, st.month, st.day, st.hour, st.minute, st.second];
    for (let i = 0; i < comps.length; i++) if (vals[i]!.length > 0) __objSet(o, comps[i]!, vals[i]!);
    if (st.fsd > 0) __objSet(o, "fractionalSecondDigits", st.fsd);
    if (st.timeZoneName.length > 0) __objSet(o, "timeZoneName", st.timeZoneName);
    if (st.dateStyle.length > 0) __objSet(o, "dateStyle", st.dateStyle);
    if (st.timeStyle.length > 0) __objSet(o, "timeStyle", st.timeStyle);
    return o;
  }

  static supportedLocalesOf(locales: unknown, options?: unknown): string[] {
    return __intl_supportedLocalesOf(locales, options, DTF);
  }
}

/** Date.prototype.toLocaleString / toLocaleDateString / toLocaleTimeString (kind 0 / 1 / 2). */
export function __date_toLocale(t: number, locales: unknown, options: unknown, kind: number): string {
  if (t !== t) return "Invalid Date";
  // ToDateTimeOptions: toLocaleString is any / all, toLocaleDateString date / date, toLocaleTimeString time / time
  const r = createDateTimeFormat(locales, options, kind, kind === 0 ? 2 : kind === 1 ? 0 : 1);
  return intlDatetimeFormat(r[0], t);
}

/**
 * toLocaleString of each Temporal class (kind is T_INSTANT … T_ZONED): the calendar check goes through checkTemporalCalendar, as for DateTimeFormat#format.
 */
export function __temporal_toLocaleString(
  kind: number,
  epochMs: number,
  calendarId: string,
  timeZoneId: string,
  locales: unknown,
  options: unknown,
): string {
  if (kind === T_INSTANT) {
    const r = createDateTimeFormat(locales, options, 0, 2);
    checkTemporalCalendar(r[1], T_INSTANT, calendarId);
    return intlDatetimeFormat(r[0], epochMs);
  }
  const has = __intl_optionsObject(options);
  const o = has ? options as DateTimeOptions : ({} as DateTimeOptions);
  if (kind === T_ZONED) {
    if (!is.undefined(o.timeZone)) throw new TypeError(`Invalid time zone specified: ${timeZoneId}`);
    const copy: DateTimeOptions = {
      localeMatcher: o.localeMatcher, calendar: o.calendar, numberingSystem: o.numberingSystem,
      hour12: o.hour12, hourCycle: o.hourCycle, timeZone: timeZoneId,
      weekday: o.weekday, era: o.era, year: o.year, month: o.month, day: o.day, dayPeriod: o.dayPeriod,
      hour: o.hour, minute: o.minute, second: o.second, fractionalSecondDigits: o.fractionalSecondDigits,
      timeZoneName: o.timeZoneName, formatMatcher: o.formatMatcher, dateStyle: o.dateStyle, timeStyle: o.timeStyle,
    };
    const hasAny = !is.undefined(copy.weekday) || !is.undefined(copy.era) || !is.undefined(copy.year) || !is.undefined(copy.month) ||
      !is.undefined(copy.day) || !is.undefined(copy.dayPeriod) || !is.undefined(copy.hour) || !is.undefined(copy.minute) ||
      !is.undefined(copy.second) || !is.undefined(copy.fractionalSecondDigits) || !is.undefined(copy.timeZoneName) ||
      !is.undefined(copy.dateStyle) || !is.undefined(copy.timeStyle);
    if (!hasAny) copy.timeZoneName = "short";
    const r = createDateTimeFormat(locales, copy, 0, 2);
    checkTemporalCalendar(r[1], T_ZONED, calendarId);
    return intlDatetimeFormat(r[0], epochMs);
  }
  const r = createDateTimeFormat(locales, options, 0, 0);
  const st = r[1];
  // Same as required (date / time) of CreateDateTimeFormat: the TypeError of style options precedes the calendar check
  if (kind === T_TIME) {
    if (st.dateStyle.length > 0) throw new TypeError("Invalid option : dateStyle");
  } else if (kind !== T_DATETIME && st.timeStyle.length > 0) throw new TypeError("Invalid option : timeStyle");
  checkTemporalCalendar(st, kind, calendarId);
  return intlDatetimeFormat(resolveTemporalHandle(st, kind, ""), epochMs);
}

function resolveTemporalHandle(st: DateTimeState, kind: number, context: string): Opaque {
  if (st.hasExplicit && kind !== T_DATETIME) {
    if (kind === T_TIME) {
      if (!st.timeStyle && st.dateStyle) throw new TypeError("Invalid option : dateStyle");
    } else if (!st.dateStyle && st.timeStyle) throw new TypeError("Invalid option : timeStyle");
  }
  if (kind === T_DATE) {
    if (!st.hasExplicit) return buildHandleFromState(st, "", "", "", "", "numeric", "numeric", "numeric", "", "", "", "", "UTC", 0);
    if (st.dateStyle.length > 0) return buildHandleFromState(st, st.dateStyle, "", "", "", "", "", "", "", "", "", "", "UTC", 0);
    if (!st.weekday && !st.era && !st.year && !st.month && !st.day) throw new TypeError("No date fields" + context + " for PlainDate");
    return buildHandleFromState(st, "", "", st.weekday, st.era, st.year, st.month, st.day, "", "", "", "", "UTC", 0);
  }
  if (kind === T_TIME) {
    if (!st.hasExplicit) return buildHandleFromState(st, "", "", "", "", "", "", "", "numeric", "numeric", "numeric", "", "UTC", 0);
    if (st.timeStyle.length > 0) return buildHandleFromState(st, "", st.timeStyle, "", "", "", "", "", "", "", "", "", "UTC", 0);
    if (!st.dayPeriod && !st.hour && !st.minute && !st.second && st.fsd === 0) throw new TypeError("No time fields" + context + " for PlainTime");
    return buildHandleFromState(st, "", "", "", "", "", "", "", st.hour, st.minute, st.second, "", "UTC", st.fsd);
  }
  if (kind === T_DATETIME) {
    if (!st.hasExplicit) return buildHandleFromState(st, "", "", "", "", "numeric", "numeric", "numeric", "numeric", "numeric", "numeric", "", "UTC", 0);
    return buildHandleFromState(st, st.dateStyle, st.timeStyle, st.weekday, st.era, st.year, st.month, st.day, st.hour, st.minute, st.second, "", "UTC", st.fsd);
  }
  if (kind === T_YEARMONTH) {
    if (!st.hasExplicit) return buildHandleFromState(st, "", "", "", "", "numeric", "numeric", "", "", "", "", "", "UTC", 0);
    if (st.dateStyle.length > 0) {
      const m = st.dateStyle === "full" || st.dateStyle === "long" ? "long" : st.dateStyle === "medium" ? "short" : "numeric";
      return buildHandleFromState(st, "", "", "", "", "numeric", m, "", "", "", "", "", "UTC", 0);
    }
    if (!st.era && !st.year && !st.month) throw new TypeError("No year/month fields for PlainYearMonth");
    return buildHandleFromState(st, "", "", "", st.era, st.year, st.month, "", "", "", "", "", "UTC", 0);
  }
  if (!st.hasExplicit) return buildHandleFromState(st, "", "", "", "", "", "numeric", "numeric", "", "", "", "", "UTC", 0);
  if (st.dateStyle.length > 0) {
    const m = st.dateStyle === "full" || st.dateStyle === "long" ? "long" : st.dateStyle === "medium" ? "short" : "numeric";
    return buildHandleFromState(st, "", "", "", "", "", m, "numeric", "", "", "", "", "UTC", 0);
  }
  if (!st.month && !st.day) throw new TypeError("No month/day fields for PlainMonthDay");
  return buildHandleFromState(st, "", "", "", "", "", st.month, st.day, "", "", "", "", "UTC", 0);
}

// ---- RelativeTimeFormat ----------------------------------------------------------------------------------

const RTF = "Intl.RelativeTimeFormat";

/** Unit (plural spelling with the s removed); RangeError if unknown */
function singularUnit(unit: unknown): string {
  const s = __rt_toString(unit);
  const units = ["year", "quarter", "month", "week", "day", "hour", "minute", "second"];
  if (units.indexOf(s) >= 0) return s;
  if (s.length > 1 && s.charCodeAt(s.length - 1) === 115) {
    const u = s.substring(0, s.length - 1);
    if (units.indexOf(u) >= 0) return u;
  }
  throw new RangeError(`Invalid unit argument for ${RTF}.prototype.format() '${s}'`);
}

export class RelativeTimeFormat extends __PlatformObject {
  get "@@toStringTag"(): string { return "Intl.RelativeTimeFormat"; }
  #h: Opaque;
  #locale: string;
  #style: string;
  #numeric: string;
  #numberingSystem: string;

  constructor(locales?: unknown, options?: unknown) {
    super();
    const req = __intl_requestedLocales(locales);
    const has = __intl_optionsObject(options);
    const o = has ? options as { localeMatcher?: unknown; numberingSystem?: unknown; style?: unknown; numeric?: unknown } : {};
    __intl_stringOption(o.localeMatcher, ["lookup", "best fit"], "localeMatcher", RTF, "best fit");
    const nuOption = o.numberingSystem;
    let n = "";
    if (!is.undefined(nuOption)) {
      n = __rt_toString(nuOption);
      if (!isUnicodeType(n)) throw new RangeError(`Invalid numberingSystem : ${n}`);
    }
    const nu = resolveNumberingSystem(__intl_resolveLocale(req, ["nu"]), n);
    this.#style = __intl_stringOption(o.style, ["long", "short", "narrow"], "style", RTF, "long");
    this.#numeric = __intl_stringOption(o.numeric, ["always", "auto"], "numeric", RTF, "always");
    this.#h = intlRelativeNew(nu.format, this.#style, this.#numeric === "auto");
    const used = intlRelativeLocale(this.#h);
    this.#locale = nu.locale === nu.format ? used : dropUnicodeKeyword(used, "nu");
    this.#numberingSystem = nu.system.length > 0 ? nu.system : "latn";
  }

  #arguments(value: unknown, unit: unknown): { v: number; u: string } {
    const v = __toNumber(value);
    const u = singularUnit(unit);
    if (v - v !== 0) throw new RangeError(`Value need to be finite number for ${RTF}.prototype.format()`);
    return { v, u };
  }

  format(value: unknown, unit: unknown): string {
    const args = this.#arguments(value, unit);
    return intlRelativeFormat(this.#h, args.v, args.u);
  }

  formatToParts(value: unknown, unit: unknown): { type: string; value: string; unit?: string }[] {
    const args = this.#arguments(value, unit);
    return __intl_parts(intlRelativeParts(this.#h, args.v, args.u), args.u);
  }

  resolvedOptions(): unknown {
    const o = __newObject();
    __objSet(o, "locale", this.#locale);
    __objSet(o, "style", this.#style);
    __objSet(o, "numeric", this.#numeric);
    __objSet(o, "numberingSystem", this.#numberingSystem);
    return o;
  }

  static supportedLocalesOf(locales: unknown, options?: unknown): string[] {
    return __intl_supportedLocalesOf(locales, options, RTF);
  }
}

export {
  DateTimeFormat as __lib_Intl$DateTimeFormat,
  RelativeTimeFormat as __lib_Intl$RelativeTimeFormat,
};
