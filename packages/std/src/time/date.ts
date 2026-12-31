import { __isWhiteSpace } from "../numbers/numconv.js";
import { SHOWN_TEXT, __PlatformObject, __Shown } from "../values/platform.js";
import { internal, is } from "lith:internal:core";
// Date: ECMAScript time values and calendar algorithms (ECMA-262 §21.4), local time zone,
// Date.parse (following V8's DateParser: the ES date time format, else V8's "legacy" rules) and the toString family (V8's formats).
// toLocale* and Intl are in intl/datetime.ts.
//
// The local time zone comes from the system tzdata through the hostTz* entries of the runtime. Zone display names
// ("China Standard Time" etc.) are a table of common zones (metaNames); other zones use ICU's GMT format ("GMT+08:00").
import { hostTimeNow, hostTzDst, hostTzName, hostTzOffset } from "lith:internal:runtime";
import { RangeError } from "../values/errors.js";
import { __className, __toNumber } from "../values/core.js";
import { __date_toLocale } from "../intl/datetime.js";
import { Instant } from "./temporal.js";

// A module-level const / let is one global each, present (uninitialized) even in programs without Date: constants use const enum, tables and state live in DateData,
// built on first use
const enum C {
  MsPerDay = 86400000,
  MaxTime = 8.64e15,
  // V8's kMaxTimeBeforeUTCInMs: the range allowed before local time is converted to UTC (10 extra days)
  MaxLocalTime = 8640000864000000,
  // V8's kMaxEpochTimeInMs
  MaxEpochTime = 2147483647000,
  // kNone of V8's DateParser
  None = 2147483647,
}

// Tables and state (built on first use, see the file header)
class DateData {
  // Result of civil() (single thread, no allocation)
  civilYear = 0;
  civilMonth = 0; // 0..11
  civilDate = 1;
  localZone: string | null = null;
  readonly dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  readonly monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  // Keywords of Date.parse (V8 KeywordTable: first three characters, kind, value)
  readonly keywords = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec", "am", "pm", "ut", "utc", "z", "gmt", "cdt", "cst", "edt", "est", "mdt", "mst", "pdt", "pst", "t"];
  readonly keywordTypes = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 4];
  readonly keywordValues = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 0, 12, 0, 0, 0, 0, -5, -6, -4, -5, -6, -7, -7, -8, 0];
  // Display names of common zones (ICU 78 / CLDR 48, output of Node 26): [English standard, English daylight, Chinese standard, Chinese daylight, English abbreviation (standard), English abbreviation (daylight)].
  // Only North American zones have abbreviations (commonlyUsed of en); the others abbreviate as offsets ("GMT+8").
  readonly metaNames: string[][] = [
    ["Coordinated Universal Time", "Coordinated Universal Time", "协调世界时", "协调世界时", "UTC", "UTC"],
    ["China Standard Time", "China Daylight Time", "中国标准时间", "中国夏令时间", "", ""],
    ["Hong Kong Standard Time", "Hong Kong Summer Time", "香港标准时间", "香港夏令时间", "", ""],
    ["Taiwan Standard Time", "Taiwan Daylight Time", "台北标准时间", "台北夏令时间", "", ""],
    ["Japan Standard Time", "Japan Daylight Time", "日本标准时间", "日本夏令时间", "", ""],
    ["Korean Standard Time", "Korean Daylight Time", "韩国标准时间", "韩国夏令时间", "", ""],
    ["Singapore Standard Time", "Singapore Standard Time", "新加坡标准时间", "新加坡标准时间", "", ""],
    ["India Standard Time", "India Standard Time", "印度时间", "印度时间", "", ""],
    ["Gulf Standard Time", "Gulf Standard Time", "海湾标准时间", "海湾标准时间", "", ""],
    ["Greenwich Mean Time", "British Summer Time", "格林尼治标准时间", "英国夏令时间", "", ""],
    ["Greenwich Mean Time", "Irish Standard Time", "格林尼治标准时间", "爱尔兰标准时间", "", ""],
    ["Central European Standard Time", "Central European Summer Time", "中欧标准时间", "中欧夏令时间", "", ""],
    ["Eastern European Standard Time", "Eastern European Summer Time", "东欧标准时间", "东欧夏令时间", "", ""],
    ["Moscow Standard Time", "Moscow Summer Time", "莫斯科标准时间", "莫斯科夏令时间", "", ""],
    ["Eastern Standard Time", "Eastern Daylight Time", "北美东部标准时间", "北美东部夏令时间", "EST", "EDT"],
    ["Central Standard Time", "Central Daylight Time", "北美中部标准时间", "北美中部夏令时间", "CST", "CDT"],
    ["Mountain Standard Time", "Mountain Daylight Time", "北美山区标准时间", "北美山区夏令时间", "MST", "MDT"],
    ["Pacific Standard Time", "Pacific Daylight Time", "北美太平洋标准时间", "北美太平洋夏令时间", "PST", "PDT"],
    ["Alaska Standard Time", "Alaska Daylight Time", "阿拉斯加标准时间", "阿拉斯加夏令时间", "AKST", "AKDT"],
    ["Hawaii-Aleutian Standard Time", "Hawaii-Aleutian Daylight Time", "夏威夷-阿留申标准时间", "夏威夷-阿留申夏令时间", "HST", "HDT"],
    ["Brasilia Standard Time", "Brasilia Summer Time", "巴西利亚标准时间", "巴西利亚夏令时间", "", ""],
    ["Australian Eastern Standard Time", "Australian Eastern Daylight Time", "澳大利亚东部标准时间", "澳大利亚东部夏令时间", "", ""],
    ["New Zealand Standard Time", "New Zealand Daylight Time", "新西兰标准时间", "新西兰夏令时间", "", ""],
  ];

  // IANA name → index into metaNames
  readonly zoneIds: string[] = [
    "UTC", "Etc/UTC", "Etc/UCT", "UCT", "Etc/Universal", "Universal", "Etc/Zulu", "Zulu", "GMT", "Etc/GMT", "GMT0", "Etc/GMT0", "Etc/GMT+0", "Etc/GMT-0", "GMT+0", "GMT-0", "Greenwich", "Etc/Greenwich",
    "Asia/Shanghai", "PRC", "Asia/Chongqing", "Asia/Chungking", "Asia/Harbin",
    "Asia/Hong_Kong", "Hongkong",
    "Asia/Taipei", "ROC",
    "Asia/Tokyo", "Japan",
    "Asia/Seoul", "ROK",
    "Asia/Singapore", "Singapore",
    "Asia/Kolkata", "Asia/Calcutta",
    "Asia/Dubai",
    "Europe/London", "GB", "GB-Eire",
    "Europe/Dublin", "Eire",
    "Europe/Berlin", "Europe/Paris", "Europe/Rome", "Europe/Madrid", "Europe/Amsterdam", "Europe/Brussels", "Europe/Vienna", "Europe/Zurich", "Europe/Stockholm", "Europe/Oslo", "Europe/Copenhagen", "Europe/Warsaw", "Europe/Prague", "Europe/Budapest",
    "Europe/Kyiv", "Europe/Kiev", "Europe/Athens", "Europe/Helsinki", "Europe/Bucharest", "Africa/Cairo", "Egypt",
    "Europe/Moscow", "W-SU",
    "America/New_York", "US/Eastern", "America/Detroit", "America/Toronto",
    "America/Chicago", "US/Central",
    "America/Denver", "US/Mountain", "America/Phoenix", "US/Arizona", "America/Edmonton",
    "America/Los_Angeles", "US/Pacific", "America/Vancouver",
    "America/Anchorage", "US/Alaska",
    "Pacific/Honolulu", "US/Hawaii",
    "America/Sao_Paulo",
    "Australia/Sydney", "Australia/Melbourne", "Australia/Brisbane", "Australia/Hobart", "Australia/Canberra", "Australia/ACT", "Australia/NSW",
    "Pacific/Auckland", "NZ",
  ];
  readonly zoneMeta: number[] = [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    1, 1, 1, 1, 1,
    2, 2,
    3, 3,
    4, 4,
    5, 5,
    6, 6,
    7, 7,
    8,
    9, 9, 9,
    10, 10,
    11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11,
    12, 12, 12, 12, 12, 12, 12,
    13, 13,
    14, 14, 14, 14,
    15, 15,
    16, 16, 16, 16, 16,
    17, 17, 17,
    18, 18,
    19, 19,
    20,
    21, 21, 21, 21, 21, 21, 21,
    22, 22,
  ];

}

let dateData: DateData | null = null;

function dd(): DateData {
  let d = dateData;
  if (d === null) {
    d = new DateData();
    dateData = d;
  }
  return d;
}

function finite(x: number): boolean {
  return x - x === 0;
}

function toInteger(x: number): number {
  return Math.trunc(x);
}

// ---- Calendar (proleptic Gregorian, years may be negative; Howard Hinnant's days_from_civil / civil_from_days) ----------------

export function __date_day(t: number): number {
  return Math.floor(t / C.MsPerDay);
}

export function __date_timeWithinDay(t: number): number {
  const r = t % C.MsPerDay;
  return r < 0 ? r + C.MsPerDay : r + 0;
}

/** Days since 1970-01-01; m is 1..12. */
export function daysFromCivil(year: number, m: number, d: number): number {
  const y = m <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = m > 2 ? m - 3 : m + 9;
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}


function civil(days: number): void {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const r = dd();
  r.civilDate = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  r.civilMonth = m - 1;
  r.civilYear = yoe + era * 400 + (m <= 2 ? 1 : 0);
}

export function __date_yearFromTime(t: number): number {
  civil(__date_day(t));
  return dd().civilYear;
}

export function __date_monthFromTime(t: number): number {
  civil(__date_day(t));
  return dd().civilMonth;
}

export function __date_dateFromTime(t: number): number {
  civil(__date_day(t));
  return dd().civilDate;
}

export function __date_weekDay(t: number): number {
  const r = (__date_day(t) + 4) % 7;
  return r < 0 ? r + 7 : r + 0;
}

export function __date_hourFromTime(t: number): number {
  return Math.floor(__date_timeWithinDay(t) / 3600000);
}

export function __date_minFromTime(t: number): number {
  return Math.floor(__date_timeWithinDay(t) / 60000) % 60;
}

export function __date_secFromTime(t: number): number {
  return Math.floor(__date_timeWithinDay(t) / 1000) % 60;
}

export function __date_msFromTime(t: number): number {
  return __date_timeWithinDay(t) % 1000;
}

function makeTime(hour: number, min: number, sec: number, ms: number): number {
  if (!finite(hour) || !finite(min) || !finite(sec) || !finite(ms)) return NaN;
  return toInteger(hour) * 3600000 + toInteger(min) * 60000 + toInteger(sec) * 1000 + toInteger(ms);
}

function makeDay(year: number, month: number, date: number): number {
  if (!finite(year) || !finite(month) || !finite(date)) return NaN;
  const y = toInteger(year);
  const m = toInteger(month);
  const dt = toInteger(date);
  const ym = y + Math.floor(m / 12);
  if (!finite(ym) || Math.abs(ym) > 400000) return NaN; // far outside the range of time values (±275760 years): TimeClip would give NaN too
  let mn = m % 12;
  if (mn < 0) mn += 12;
  return daysFromCivil(ym, mn + 1, 1) + dt - 1;
}

function makeDate(day: number, time: number): number {
  if (!finite(day) || !finite(time)) return NaN;
  const tv = day * C.MsPerDay + time;
  return finite(tv) ? tv : NaN;
}

function timeClip(t: number): number {
  if (!finite(t) || Math.abs(t) > C.MaxTime) return NaN;
  return toInteger(t) + 0; // no -0
}

// ---- Local time zone ------------------------------------------------------------------------------------------

/** Local offset at UTC time t, in milliseconds (local − UTC). */

export function __date_localTime(t: number): number {
  return t + hostTzOffset(t);
}

/**
 * UTC time for local time tl (ECMA-262 UTC(t)). As V8 (ICU's kFormer / kFormer): a time in the skipped span (spring forward) takes the offset before the transition,
 * and in the repeated span (fall back) the earlier one. Assumes at most one transition within one day on either side.
 */
function utcFromLocal(tl: number): number {
  if (!finite(tl)) return NaN;
  const before = hostTzOffset(tl - C.MsPerDay);
  const after = hostTzOffset(tl + C.MsPerDay);
  const u1 = tl - before;
  if (before === after) {
    const o = hostTzOffset(u1);
    // Offsets one day before and after are equal but differ at this instant (very rare: forward and back within one day): use the offset at this instant
    return o === before ? u1 : tl - o;
  }
  const u2 = tl - after;
  const ok1 = hostTzOffset(u1) === before;
  const ok2 = hostTzOffset(u2) === after;
  if (ok1 && ok2) return u1 < u2 ? u1 : u2;
  if (ok1) return u1;
  if (ok2) return u2;
  return u1; // skipped time: the offset before the transition
}

function localToUtcClipped(tl: number): number {
  if (!finite(tl) || Math.abs(tl) > C.MaxLocalTime) return NaN;
  return timeClip(utcFromLocal(tl));
}


/** IANA name of the local zone (from the host, such as "Asia/Shanghai"; read once on first use). */
export function __date_localZone(): string {
  const r = dd();
  let z = r.localZone;
  if (z === null) {
    z = hostTzName();
    r.localZone = z;
  }
  return z;
}

// V8's DateCache::EquivalentTime: the "daylight time" of the display name for instants before 1970 and after 2038 is decided by a recent year with the same weekday structure
// (the offset still uses the real instant). This makes the zone name of toString match V8.
function equivalentTime(t: number): number {
  const days = __date_day(t);
  const within = t - days * C.MsPerDay;
  civil(days);
  const year = dd().civilYear;
  const month = dd().civilMonth;
  const date = dd().civilDate;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  let wd = (daysFromCivil(year, 1, 1) + 4) % 7;
  if (wd < 0) wd += 7;
  const recent = (leap ? 1956 : 1967) + ((wd * 12) % 28);
  const eq = 2008 + ((recent + 3 * 28 - 2008) % 28);
  return (daysFromCivil(eq, month + 1, 1) + date - 1) * C.MsPerDay + within;
}

/** Whether UTC time t is daylight time locally (Intl zone names use the real instant). */

export function __date_isDstForName(t: number): boolean {
  const u = t >= 0 && t <= C.MaxEpochTime ? t : equivalentTime(t);
  return hostTzDst(u);
}

/** Index of a zone id in the display name table (metaNames), -1 if not in it. */
export function __date_zoneMeta(zone: string): number {
  for (let i = 0; i < dd().zoneIds.length; i++) if (dd().zoneIds[i] === zone) return dd().zoneMeta[i]!;
  return -1;
}

/** One item of a metaNames entry: k is 0..5 (see the table header). */

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function padN(n: number, width: number): string {
  let s = `${n}`;
  while (s.length < width) s = `0${s}`;
  return s;
}

/** ICU's long GMT format: GMT+08:00, with seconds GMT+08:05:43. */
export function __date_gmtLong(offsetMs: number): string {
  const sign = offsetMs < 0 ? "-" : "+";
  const a = Math.floor(Math.abs(offsetMs) / 1000);
  const h = Math.floor(a / 3600);
  const m = Math.floor(a / 60) % 60;
  const s = a % 60;
  const base = `GMT${sign}${pad2(h)}:${pad2(m)}`;
  return s === 0 ? base : `${base}:${pad2(s)}`;
}

/** ICU's short GMT format: GMT+8, GMT+5:30, GMT-3; a zero offset is `zero` (en "GMT", zh "GMT+0"). */

/** The name in parentheses of toString / toTimeString (V8: ICU's TimeZone::getDisplayName(dst, LONG, en)). */
function localZoneLongName(t: number): string {
  const meta = __date_zoneMeta(__date_localZone());
  const dst = __date_isDstForName(t);
  if (meta >= 0) return dd().metaNames[meta]![dst ? 1 : 0]!;
  return __date_gmtLong(hostTzOffset(t));
}

// ---- String forms ------------------------------------------------------------------------------------------

function yearString(y: number): string {
  return y < 0 ? `-${padN(-y, 4)}` : padN(y, 4);
}

function dateString(tl: number): string {
  civil(__date_day(tl));
  return `${dd().dayNames[__date_weekDay(tl)]!} ${dd().monthNames[dd().civilMonth]!} ${pad2(dd().civilDate)} ${yearString(dd().civilYear)}`;
}

function timeString(t: number, tl: number): string {
  // V8: the offset is truncated to whole minutes (DateCache::TimezoneOffset)
  const off = -toInteger((t - tl) / 60000);
  const a = Math.abs(off);
  const zone = `GMT${off < 0 ? "-" : "+"}${pad2(Math.floor(a / 60))}${pad2(a % 60)}`;
  return `${pad2(__date_hourFromTime(tl))}:${pad2(__date_minFromTime(tl))}:${pad2(__date_secFromTime(tl))} ${zone} (${localZoneLongName(t)})`;
}

function isoString(t: number): string {
  civil(__date_day(t));
  const y = dd().civilYear;
  const ys = y >= 0 && y <= 9999 ? padN(y, 4) : `${y < 0 ? "-" : "+"}${padN(Math.abs(y), 6)}`;
  return `${ys}-${pad2(dd().civilMonth + 1)}-${pad2(dd().civilDate)}T${pad2(__date_hourFromTime(t))}:${pad2(__date_minFromTime(t))}:${pad2(__date_secFromTime(t))}.${padN(__date_msFromTime(t), 3)}Z`;
}

function utcString(t: number): string {
  civil(__date_day(t));
  return `${dd().dayNames[__date_weekDay(t)]!}, ${pad2(dd().civilDate)} ${dd().monthNames[dd().civilMonth]!} ${yearString(dd().civilYear)} ${pad2(__date_hourFromTime(t))}:${pad2(__date_minFromTime(t))}:${pad2(__date_secFromTime(t))} GMT`;
}

// ---- Date.parse: V8's DateParser (src/date/dateparser*.h) ------------------------------------------------

// Tokens
const enum Tok { End = 0, Number = 1, Symbol = 2, WhiteSpace = 3, Keyword = 4, Unknown = 5, Invalid = 6 }
// Keyword kinds
const enum Kw { Invalid = 0, Month = 1, AmPm = 2, Tz = 3, TSep = 4 }


class DateToken {
  constructor(readonly tag: number, readonly length: number, readonly value: number, readonly kwType: number) {}
  isNumber(): boolean { return this.tag === Tok.Number; }
  isFixedNumber(n: number): boolean { return this.tag === Tok.Number && this.length === n; }
  isSymbol(c: number): boolean { return this.tag === Tok.Symbol && this.value === c; }
  isSign(): boolean { return this.tag === Tok.Symbol && (this.value === 43 || this.value === 45); }
  sign(): number { return this.value === 45 ? -1 : 1; }
  isKeywordZ(): boolean { return this.tag === Tok.Keyword && this.kwType === Kw.Tz && this.length === 1 && this.value === 0; }
}

class DateScanner {
  pos = 0;
  next: DateToken;
  constructor(readonly s: string) {
    this.next = this.scan();
  }
  ch(): number { return this.pos < this.s.length ? this.s.charCodeAt(this.pos) : -1; }
  scan(): DateToken {
    const s = this.s;
    const start = this.pos;
    if (start >= s.length) return new DateToken(Tok.End, 0, 0, 0);
    const c = s.charCodeAt(start);
    if (c >= 48 && c <= 57) {
      let n = 0;
      while (this.pos < s.length) {
        const d = s.charCodeAt(this.pos);
        if (d < 48 || d > 57) break;
        if (n < 214748363) n = n * 10 + (d - 48); // kMaxInt / 10 - 1: stops growing after this
        this.pos++;
      }
      return new DateToken(Tok.Number, this.pos - start, n, 0);
    }
    if (c === 58 || c === 45 || c === 43 || c === 46 || c === 41) {
      this.pos++;
      return new DateToken(Tok.Symbol, 1, c, 0);
    }
    if (c >= 65 && !__isWhiteSpace(c)) {
      // Word: read until a non-letter (>= 'A') or whitespace; lowercase the first three characters and look them up
      let pre = "";
      while (this.pos < s.length) {
        const d = s.charCodeAt(this.pos);
        if (d < 65 || __isWhiteSpace(d)) break;
        if (pre.length < 3) pre = pre + String.fromCharCode(d >= 65 && d <= 90 ? d + 32 : d);
        this.pos++;
      }
      const len = this.pos - start;
      for (let i = 0; i < dd().keywords.length; i++) {
        const k = dd().keywords[i]!;
        // Same first three characters; a word longer than the keyword only counts for month names
        if (k === pre && (len <= 3 || dd().keywordTypes[i] === Kw.Month)) return new DateToken(Tok.Keyword, len, dd().keywordValues[i]!, dd().keywordTypes[i]!);
      }
      return new DateToken(Tok.Keyword, len, 0, Kw.Invalid);
    }
    if (__isWhiteSpace(c)) {
      while (this.pos < s.length && __isWhiteSpace(s.charCodeAt(this.pos))) this.pos++;
      return new DateToken(Tok.WhiteSpace, this.pos - start, 0, 0);
    }
    if (c === 40) {
      // Content of parentheses (may nest)
      let depth = 0;
      while (this.pos < s.length) {
        const d = s.charCodeAt(this.pos);
        if (d === 41) {
          depth--;
          this.pos++;
          if (depth === 0) break;
        } else {
          if (d === 40) depth++;
          this.pos++;
        }
      }
      return new DateToken(Tok.Unknown, 0, 0, 0);
    }
    this.pos++;
    return new DateToken(Tok.Unknown, 0, 0, 0);
  }
  take(): DateToken {
    const t = this.next;
    this.next = this.scan();
    return t;
  }
  peek(): DateToken { return this.next; }
  skipSymbol(c: number): boolean {
    if (this.next.isSymbol(c)) {
      this.take();
      return true;
    }
    return false;
  }
}

function between(x: number, lo: number, hi: number): boolean {
  return x >= lo && x <= hi;
}

class DayComposer {
  comp: number[] = [0, 0, 0];
  index = 0;
  namedMonth: number = C.None;
  isoDate = false;
  add(n: number): boolean {
    if (this.index < 3) {
      this.comp[this.index] = n;
      this.index++;
      return true;
    }
    return false;
  }
  // [year, month(0..11), day], null on failure
  write(): number[] | null {
    if (this.index < 1) return null;
    while (this.index < 3) this.comp[this.index++] = 1;
    const c = this.comp;
    let year = 0;
    let month: number = C.None;
    let day: number = C.None;
    if (this.namedMonth === C.None) {
      if (this.isoDate || (this.index === 3 && !between(c[0]!, 1, 31))) {
        year = c[0]!; month = c[1]!; day = c[2]!;
      } else {
        month = c[0]!; day = c[1]!;
        if (this.index === 3) year = c[2]!;
      }
    } else {
      month = this.namedMonth;
      if (this.index === 1) {
        day = c[0]!;
      } else if (!between(c[0]!, 1, 31)) {
        year = c[0]!; day = c[1]!;
      } else {
        day = c[0]!; year = c[1]!;
      }
    }
    if (!this.isoDate) {
      if (between(year, 0, 49)) year += 2000;
      else if (between(year, 50, 99)) year += 1900;
    }
    if (!between(year, -1073741824, 1073741823) || !between(month, 1, 12) || !between(day, 1, 31)) return null;
    return [year, month - 1, day];
  }
}

class TimeComposer {
  comp: number[] = [0, 0, 0, 0];
  index = 0;
  hourOffset: number = C.None;
  isEmpty(): boolean { return this.index === 0; }
  isExpecting(n: number): boolean {
    return (this.index === 1 && between(n, 0, 59)) || (this.index === 2 && between(n, 0, 59)) || (this.index === 3 && between(n, 0, 999));
  }
  add(n: number): boolean {
    if (this.index < 4) {
      this.comp[this.index++] = n;
      return true;
    }
    return false;
  }
  addFinal(n: number): boolean {
    if (!this.add(n)) return false;
    while (this.index < 4) this.comp[this.index++] = 0;
    return true;
  }
  write(): number[] | null {
    while (this.index < 4) this.comp[this.index++] = 0;
    let hour = this.comp[0]!;
    const minute = this.comp[1]!;
    const second = this.comp[2]!;
    const ms = this.comp[3]!;
    if (this.hourOffset !== C.None) {
      if (!between(hour, 0, 12)) return null;
      hour = (hour % 12) + this.hourOffset;
    }
    if (!between(hour, 0, 23) || !between(minute, 0, 59) || !between(second, 0, 59) || !between(ms, 0, 999)) {
      if (hour !== 24 || minute !== 0 || second !== 0 || ms !== 0) return null;
    }
    return [hour, minute, second, ms];
  }
}

class TzComposer {
  sign: number = C.None;
  hour: number = C.None;
  minute: number = C.None;
  set(offsetHours: number): void {
    this.sign = offsetHours < 0 ? -1 : 1;
    this.hour = offsetHours * this.sign;
    this.minute = 0;
  }
  setSign(s: number): void { this.sign = s < 0 ? -1 : 1; }
  isExpecting(n: number): boolean { return this.hour !== C.None && this.minute === C.None && between(n, 0, 59); }
  isUTC(): boolean { return this.hour === 0 && this.minute === 0; }
  isEmpty(): boolean { return this.hour === C.None; }
  // UTC offset (seconds), NaN = local time
  write(): number {
    if (this.sign === C.None) return NaN;
    if (this.hour === C.None) this.hour = 0;
    if (this.minute === C.None) this.minute = 0;
    const total = this.hour * 3600 + this.minute * 60;
    return this.sign < 0 ? -total : total;
  }
}

function readMilliseconds(tok: DateToken): number {
  let n = tok.value;
  let len = tok.length;
  if (len === 1) n *= 100;
  else if (len === 2) n *= 10;
  else if (len > 3) {
    if (len > 9) len = 9;
    let factor = 1;
    do {
      factor *= 10;
      len--;
    } while (len > 3);
    n = Math.trunc(n / factor);
  }
  return n;
}


// ES date time format: [+-]YYYYYY | YYYY [-MM [-DD]] [THH:mm [:ss [.s+]] [Z | +-HH:mm | +-HHmm]].
// Returns the next unprocessed token (Tok.End: the whole string has this format; Tok.Invalid: failure, the result is NaN).
function parseES5(sc: DateScanner, day: DayComposer, time: TimeComposer, tz: TzComposer): DateToken {
  if (sc.peek().isSign()) {
    const signTok = sc.take();
    if (!sc.peek().isFixedNumber(6)) return signTok;
    const sign = signTok.sign();
    const year = sc.take().value;
    if (sign < 0 && year === 0) return signTok;
    day.add(sign * year);
  } else if (sc.peek().isFixedNumber(4)) {
    day.add(sc.take().value);
  } else {
    return sc.take();
  }
  if (sc.skipSymbol(45)) {
    if (!sc.peek().isFixedNumber(2) || !between(sc.peek().value, 1, 12)) return sc.take();
    day.add(sc.take().value);
    if (sc.skipSymbol(45)) {
      if (!sc.peek().isFixedNumber(2) || !between(sc.peek().value, 1, 31)) return sc.take();
      day.add(sc.take().value);
    }
  }
  const p = sc.peek();
  if (!(p.tag === Tok.Keyword && p.kwType === Kw.TSep)) {
    if (p.tag !== Tok.End) return sc.take();
  } else {
    sc.take();
    if (!sc.peek().isFixedNumber(2) || !between(sc.peek().value, 0, 24)) return new DateToken(Tok.Invalid, 0, 0, 0);
    const hour24 = sc.peek().value === 24;
    time.add(sc.take().value);
    if (!sc.skipSymbol(58)) return new DateToken(Tok.Invalid, 0, 0, 0);
    if (!sc.peek().isFixedNumber(2) || !between(sc.peek().value, 0, 59) || (hour24 && sc.peek().value > 0)) return new DateToken(Tok.Invalid, 0, 0, 0);
    time.add(sc.take().value);
    if (sc.skipSymbol(58)) {
      if (!sc.peek().isFixedNumber(2) || !between(sc.peek().value, 0, 59) || (hour24 && sc.peek().value > 0)) return new DateToken(Tok.Invalid, 0, 0, 0);
      time.add(sc.take().value);
      if (sc.skipSymbol(46)) {
        if (!sc.peek().isNumber() || (hour24 && sc.peek().value > 0)) return new DateToken(Tok.Invalid, 0, 0, 0);
        time.add(readMilliseconds(sc.take()));
      }
    }
    if (sc.peek().isKeywordZ()) {
      sc.take();
      tz.set(0);
    } else if (sc.peek().isSign()) {
      tz.setSign(sc.take().sign());
      if (sc.peek().isFixedNumber(4)) {
        const hm = sc.take().value;
        const h = Math.trunc(hm / 100);
        const m = hm % 100;
        if (!between(h, 0, 23) || !between(m, 0, 59)) return new DateToken(Tok.Invalid, 0, 0, 0);
        tz.hour = h;
        tz.minute = m;
      } else {
        if (!sc.peek().isFixedNumber(2) || !between(sc.peek().value, 0, 23)) return new DateToken(Tok.Invalid, 0, 0, 0);
        tz.hour = sc.take().value;
        if (!sc.skipSymbol(58)) return new DateToken(Tok.Invalid, 0, 0, 0);
        if (!sc.peek().isFixedNumber(2) || !between(sc.peek().value, 0, 59)) return new DateToken(Tok.Invalid, 0, 0, 0);
        tz.minute = sc.take().value;
      }
    }
    if (sc.peek().tag !== Tok.End) return new DateToken(Tok.Invalid, 0, 0, 0);
  }
  // Without an offset, a date-only form is UTC and a form with time is local time
  if (tz.isEmpty() && time.isEmpty()) tz.set(0);
  day.isoDate = true;
  return new DateToken(Tok.End, 0, 0, 0);
}

function parseDate(s: string): number {
  const sc = new DateScanner(s);
  const day = new DayComposer();
  const time = new TimeComposer();
  const tz = new TzComposer();
  let token = parseES5(sc, day, time, tz);
  if (token.tag === Tok.Invalid) return NaN;
  let hasReadNumber = day.index > 0;
  for (; token.tag !== Tok.End; token = sc.take()) {
    if (token.isNumber()) {
      hasReadNumber = true;
      const n = token.value;
      if (sc.skipSymbol(58)) {
        if (sc.skipSymbol(58)) {
          if (!time.isEmpty()) return NaN;
          time.add(n);
          time.add(0);
        } else {
          if (!time.add(n)) return NaN;
          if (sc.peek().isSymbol(46)) sc.take();
        }
      } else if (sc.peek().isSymbol(46) && time.isExpecting(n)) {
        sc.take();
        time.add(n);
        if (!sc.peek().isNumber()) return NaN;
        const ms = readMilliseconds(sc.take());
        if (ms < 0) return NaN;
        time.addFinal(ms);
      } else if (tz.isExpecting(n)) {
        tz.minute = n;
      } else if (time.isExpecting(n)) {
        time.addFinal(n);
        // After the time only end of string, whitespace, Z or a sign may follow
        const pk = sc.peek();
        if (!(pk.tag === Tok.End) && !(pk.tag === Tok.WhiteSpace) && !pk.isKeywordZ() && !pk.isSign()) return NaN;
      } else {
        if (!day.add(n)) return NaN;
        sc.skipSymbol(45);
      }
    } else if (token.tag === Tok.Keyword) {
      if (token.kwType === Kw.AmPm && !time.isEmpty()) {
        time.hourOffset = token.value;
      } else if (token.kwType === Kw.Month) {
        day.namedMonth = token.value;
        sc.skipSymbol(45);
      } else if (token.kwType === Kw.Tz && hasReadNumber) {
        tz.set(token.value);
      } else {
        // An unknown word after a number is an error; the first number must be separated from a preceding word
        if (hasReadNumber) return NaN;
        if (sc.peek().isNumber()) return NaN;
      }
    } else if (token.isSign() && (tz.isUTC() || !time.isEmpty())) {
      tz.setSign(token.sign());
      let n = 0;
      let length = 0;
      if (sc.peek().isNumber()) {
        const t = sc.take();
        length = t.length;
        n = t.value;
      }
      hasReadNumber = true;
      if (sc.peek().isSymbol(58)) {
        tz.hour = n;
        tz.minute = C.None;
      } else if (length === 2 || length === 1) {
        tz.hour = n;
        tz.minute = 0;
      } else if (length === 4 || length === 3) {
        tz.hour = Math.trunc(n / 100);
        tz.minute = n % 100;
      } else {
        return NaN;
      }
    } else if ((token.isSign() || token.isSymbol(41)) && hasReadNumber) {
      return NaN;
    }
    // Other characters and whitespace are ignored
  }
  const ymd = day.write();
  if (ymd === null) return NaN;
  const hms = time.write();
  if (hms === null) return NaN;
  const offset = tz.write();
  const date = makeDate(makeDay(ymd[0]!, ymd[1]!, ymd[2]!), makeTime(hms[0]!, hms[1]!, hms[2]!, hms[3]!));
  if (offset !== offset) return localToUtcClipped(date);
  const u = date - offset * 1000;
  if (!finite(u) || Math.abs(u) > C.MaxTime) return NaN;
  return timeClip(u);
}

// ---- Date ------------------------------------------------------------------------------------------------


function numberArg(args: unknown[], i: number, dflt: number): number {
  return i < args.length ? __toNumber(args[i]) : dflt;
}

function numArg(args: number[], i: number, dflt: number): number {
  return i < args.length ? args[i]! : dflt;
}

export class Date extends __PlatformObject {
  #t: number;

  constructor(...args: unknown[]) {
    super();
    const n = args.length;
    if (n === 0) {
      this.#t = Math.floor(hostTimeNow());
    } else if (n === 1) {
      const v = args[0];
      if (v instanceof Date) this.#t = (v as Date).#t;
      else if (is.string(v)) this.#t = parseDate(v as string);
      else this.#t = timeClip(__toNumber(v));
    } else {
      const y = __toNumber(args[0]);
      const m = __toNumber(args[1]);
      const dt = numberArg(args, 2, 1);
      const h = numberArg(args, 3, 0);
      const min = numberArg(args, 4, 0);
      const s = numberArg(args, 5, 0);
      const ms = numberArg(args, 6, 0);
      let yr = y;
      if (y === y) {
        const yi = toInteger(y);
        if (yi >= 0 && yi <= 99) yr = 1900 + yi;
      }
      this.#t = localToUtcClipped(makeDate(makeDay(yr, m, dt), makeTime(h, min, s, ms)));
    }
  }

  static now(): number {
    return Math.floor(hostTimeNow());
  }

  static parse(s: string): number {
    return parseDate(`${s}`);
  }

  static UTC(...args: number[]): number {
    const n = args.length;
    const y = n > 0 ? args[0]! : NaN;
    const m = numArg(args, 1, 0);
    const dt = numArg(args, 2, 1);
    const h = numArg(args, 3, 0);
    const min = numArg(args, 4, 0);
    const s = numArg(args, 5, 0);
    const ms = numArg(args, 6, 0);
    let yr = y;
    if (y === y) {
      const yi = toInteger(y);
      if (yi >= 0 && yi <= 99) yr = 1900 + yi;
    }
    return timeClip(makeDate(makeDay(yr, m, dt), makeTime(h, min, s, ms)));
  }

  getTime(): number { return this.#t; }
  valueOf(): number { return this.#t; }

  getFullYear(): number { const t = this.#t; return t === t ? __date_yearFromTime(__date_localTime(t)) : NaN; }
  getMonth(): number { const t = this.#t; return t === t ? __date_monthFromTime(__date_localTime(t)) : NaN; }
  getDate(): number { const t = this.#t; return t === t ? __date_dateFromTime(__date_localTime(t)) : NaN; }
  getDay(): number { const t = this.#t; return t === t ? __date_weekDay(__date_localTime(t)) : NaN; }
  getHours(): number { const t = this.#t; return t === t ? __date_hourFromTime(__date_localTime(t)) : NaN; }
  getMinutes(): number { const t = this.#t; return t === t ? __date_minFromTime(__date_localTime(t)) : NaN; }
  getSeconds(): number { const t = this.#t; return t === t ? __date_secFromTime(__date_localTime(t)) : NaN; }
  getMilliseconds(): number { const t = this.#t; return t === t ? __date_msFromTime(__date_localTime(t)) : NaN; }
  getUTCFullYear(): number { const t = this.#t; return t === t ? __date_yearFromTime(t) : NaN; }
  getUTCMonth(): number { const t = this.#t; return t === t ? __date_monthFromTime(t) : NaN; }
  getUTCDate(): number { const t = this.#t; return t === t ? __date_dateFromTime(t) : NaN; }
  getUTCDay(): number { const t = this.#t; return t === t ? __date_weekDay(t) : NaN; }
  getUTCHours(): number { const t = this.#t; return t === t ? __date_hourFromTime(t) : NaN; }
  getUTCMinutes(): number { const t = this.#t; return t === t ? __date_minFromTime(t) : NaN; }
  getUTCSeconds(): number { const t = this.#t; return t === t ? __date_secFromTime(t) : NaN; }
  getUTCMilliseconds(): number { const t = this.#t; return t === t ? __date_msFromTime(t) : NaN; }

  // V8: (t − LocalTime(t)) / 60000 truncated toward zero to whole minutes
  @internal override __clone(): Date { return new Date(this.getTime()); }
  @internal override __shown(): __Shown {
    const cls = __className(this), t = this.getTime(), text = t !== t ? "Invalid Date" : this.toISOString();
    return new __Shown(SHOWN_TEXT, [], cls === "Date" ? text : cls + " " + text, "[" + cls + "]");
  }

  getTimezoneOffset(): number {
    const t = this.#t;
    if (t !== t) return NaN;
    return toInteger(-hostTzOffset(t) / 60000) + 0; // no -0
  }

  setTime(time: number): number {
    this.#t = timeClip(__toNumber(time));
    return this.#t;
  }

  // Component setters for local / UTC: omitted components keep the old value; with an old value of NaN the result is NaN (except setFullYear, which starts from +0)
  #setTime(local: boolean, args: number[], first: number): number {
    // first: 0 = hours, 1 = minutes, 2 = seconds, 3 = milliseconds
    const t0 = this.#t;
    const t = local ? __date_localTime(t0) : t0;
    const n = args.length;
    const hour = first === 0 ? numArg(args, 0, NaN) : __date_hourFromTime(t);
    const min = first <= 1 ? numArg(args, 1 - first, __date_minFromTime(t)) : __date_minFromTime(t);
    const sec = first <= 2 ? numArg(args, 2 - first, __date_secFromTime(t)) : __date_secFromTime(t);
    const ms = numArg(args, 3 - first, __date_msFromTime(t));
    if (n === 0) {
      this.#t = NaN;
      return NaN;
    }
    if (t0 !== t0) return NaN;
    const date = makeDate(__date_day(t), makeTime(hour, min, sec, ms));
    const u = local ? localToUtcClipped(date) : timeClip(date);
    this.#t = u;
    return u;
  }

  setMilliseconds(...args: number[]): number { return this.#setTime(true, args, 3); }
  setUTCMilliseconds(...args: number[]): number { return this.#setTime(false, args, 3); }
  setSeconds(...args: number[]): number { return this.#setTime(true, args, 2); }
  setUTCSeconds(...args: number[]): number { return this.#setTime(false, args, 2); }
  setMinutes(...args: number[]): number { return this.#setTime(true, args, 1); }
  setUTCMinutes(...args: number[]): number { return this.#setTime(false, args, 1); }
  setHours(...args: number[]): number { return this.#setTime(true, args, 0); }
  setUTCHours(...args: number[]): number { return this.#setTime(false, args, 0); }

  // first: 0 = year, 1 = month, 2 = day
  #setDay(local: boolean, args: number[], first: number): number {
    const t0 = this.#t;
    let t: number;
    if (first === 0 && t0 !== t0) t = 0;
    else t = local ? __date_localTime(t0) : t0;
    const n = args.length;
    civil(__date_day(t));
    const y0 = dd().civilYear;
    const m0 = dd().civilMonth;
    const d0 = dd().civilDate;
    const year = first === 0 ? numArg(args, 0, NaN) : y0;
    const month = first <= 1 ? numArg(args, 1 - first, m0) : m0;
    const date = numArg(args, 2 - first, d0);
    if (n === 0) {
      this.#t = NaN;
      return NaN;
    }
    if (t !== t) return NaN;
    const nd = makeDate(makeDay(year, month, date), __date_timeWithinDay(t));
    const u = local ? localToUtcClipped(nd) : timeClip(nd);
    this.#t = u;
    return u;
  }

  setDate(...args: number[]): number { return this.#setDay(true, args, 2); }
  setUTCDate(...args: number[]): number { return this.#setDay(false, args, 2); }
  setMonth(...args: number[]): number { return this.#setDay(true, args, 1); }
  setUTCMonth(...args: number[]): number { return this.#setDay(false, args, 1); }
  setFullYear(...args: number[]): number { return this.#setDay(true, args, 0); }
  setUTCFullYear(...args: number[]): number { return this.#setDay(false, args, 0); }

  toString(): string {
    const t = this.#t;
    if (t !== t) return "Invalid Date";
    const tl = __date_localTime(t);
    return `${dateString(tl)} ${timeString(t, tl)}`;
  }

  toDateString(): string {
    const t = this.#t;
    return t !== t ? "Invalid Date" : dateString(__date_localTime(t));
  }

  toTimeString(): string {
    const t = this.#t;
    return t !== t ? "Invalid Date" : timeString(t, __date_localTime(t));
  }

  toUTCString(): string {
    const t = this.#t;
    return t !== t ? "Invalid Date" : utcString(t);
  }

  toISOString(): string {
    const t = this.#t;
    if (t !== t) throw new RangeError("Invalid time value");
    return isoString(t);
  }

  // Called by JSON.stringify: an invalid date gives null
  toJSON(key?: unknown): string | null {
    const t = this.#t;
    return t !== t ? null : isoString(t);
  }

  toLocaleString(locales?: unknown, options?: unknown): string {
    return __date_toLocale(this.#t, locales, options, 0);
  }

  toLocaleDateString(locales?: unknown, options?: unknown): string {
    return __date_toLocale(this.#t, locales, options, 1);
  }

  toLocaleTimeString(locales?: unknown, options?: unknown): string {
    return __date_toLocale(this.#t, locales, options, 2);
  }

  toTemporalInstant(): Instant {
    const t = this.#t;
    if (t !== t) throw new RangeError("Invalid time value");
    return Instant.fromEpochMilliseconds(t);
  }
}

// `Date()` without new: toString of the current time
export function DateCtor$call(...args: unknown[]): string {
  return new Date().toString();
}

export {
  DateCtor$call as __lib_call_Date,
  Date as __lib_Date,
};
