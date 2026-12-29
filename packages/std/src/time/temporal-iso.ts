// Temporal ISO productions. Validate even components discarded by the target.
// Zone resolution stays in temporal.ts so plain values never need the tz database.
import { RangeError } from "../values/errors.js";
import { monthLength, parseOffsetNanos } from "./temporal-math.js";

export interface IsoString {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  fraction: number;
  calendar: string;
  zone: string;
  offset: bigint | undefined;
  // the offset was written without seconds
  offsetToMinute: boolean;
  utc: boolean;
}

function invalid(): never { throw new RangeError("Invalid Temporal string"); }

function zoneSyntax(s: string): boolean {
  if (/^[+-]/.test(s)) return s.length <= 6 && parseOffsetNanos(s) !== undefined;
  return /^[A-Za-z._][A-Za-z0-9._+-]*(?:\/[A-Za-z._][A-Za-z0-9._+-]*)*$/.test(s);
}

function annotations(text: string, result: IsoString): string {
  const parts = text.split("[");
  let criticalCalendar = false;
  let seenCalendar = false;
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i]!;
    if (!part.endsWith("]")) return invalid();
    const critical = part[0] === "!";
    const name = part.slice(critical ? 1 : 0, -1);
    const eq = name.indexOf("=");
    if (eq < 0) {
      if (i !== 1 || !zoneSyntax(name)) return invalid();
      result.zone = name;
      continue;
    }
    const key = name.slice(0, eq);
    const value = name.slice(eq + 1);
    if (!/^[a-z_][a-z_0-9-]*$/.test(key) || !/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(value)) return invalid();
    if (key === "u-ca") {
      if (seenCalendar && (criticalCalendar || critical)) return invalid();
      if (!seenCalendar) result.calendar = value.toLowerCase();
      seenCalendar = true;
      criticalCalendar = critical;
    } else if (critical) return invalid();
  }
  return parts[0]!;
}

function validDate(y: number, m: number, d: number): boolean {
  return m >= 1 && m <= 12 && d >= 1 && d <= monthLength(y, m);
}

type Target = "date" | "yearMonth" | "monthDay" | "time" | "instant" | "zoned" | "zone" | "calendar" | "relative";

export function parseIso(text: string, target: Target): IsoString {
  const r: IsoString = {
    year: 1972, month: 1, day: 1, hour: 0, minute: 0, second: 0, fraction: 0,
    calendar: "iso8601", zone: "", utc: false, offset: undefined, offsetToMinute: false,
  };
  const body = annotations(text, r);
  const general = target === "calendar" || target === "zone";
  const date = /^([+-]\d{6}|\d{4})(?:-(\d{2})-(\d{2})|(\d{2})(\d{2}))(?:[Tt ](.+))?$/.exec(body);
  let clock = body;
  if (date) {
    if (date[1] === "-000000") return invalid();
    r.year = Number(date[1]);
    r.month = Number(date[2] ?? date[4]);
    r.day = Number(date[3] ?? date[5]);
    if (!validDate(r.year, r.month, r.day)) return invalid();
    if (date[6] === undefined && (target === "time" || target === "instant")) return invalid();
    clock = date[6] ?? "";
  } else {
    // An unprefixed wall time cannot also be a valid MonthDay or YearMonth.
    const md = /^(?:--)?(\d{2})-?(\d{2})/.exec(body);
    const ym = /^([+-]\d{6}|\d{4})-?(\d{2})/.exec(body);
    if (md && (md[0] === body || target === "time") && validDate(1972, Number(md[1]), Number(md[2]))) {
      if (md[0] !== body || (!general && target !== "monthDay") || r.calendar !== "iso8601") return invalid();
      r.month = Number(md[1]);
      r.day = Number(md[2]);
      return r;
    }
    if (ym && ym[1] !== "-000000" && validDate(Number(ym[1]), Number(ym[2]), 1)) {
      if (ym[0] !== body || (!general && target !== "yearMonth") || r.calendar !== "iso8601") return invalid();
      r.year = Number(ym[1]);
      r.month = Number(ym[2]);
      return r;
    }
    if (!general && target !== "time") return invalid();
    clock = body.replace(/^[Tt]/, "");
    if (!clock) return invalid();
  }
  if (clock) {
    const t = /^(\d{2})(?:(:?)(\d{2})(?:(:?)(\d{2})(?:[.,](\d{1,9}))?)?)?([Zz]|[+-].+)?$/.exec(clock);
    if (!t || (t[4] !== undefined && t[2] !== t[4])) return invalid();
    r.hour = Number(t[1]);
    r.minute = Number(t[3] ?? 0);
    r.second = Number(t[5] ?? 0);
    if (r.hour > 23 || r.minute > 59 || r.second > 60) return invalid();
    if (r.second === 60) r.second = 59;
    r.fraction = Number((t[6] ?? "").padEnd(9, "0"));
    const suffix = t[7];
    if (suffix === "Z" || suffix === "z") {
      if (!general && target !== "instant" && target !== "zoned" && !(target === "relative" && r.zone)) return invalid();
      r.utc = true;
      r.offset = 0n;
      if (target === "zone" && !r.zone) r.zone = "UTC";
    } else if (suffix !== undefined) {
      r.offset = parseOffsetNanos(suffix);
      r.offsetToMinute = suffix.length <= 6;
      if (r.offset === undefined) return invalid();
      if (target === "zone" && !r.zone) {
        if (suffix.length > 6) return invalid();
        r.zone = suffix;
      }
    }
  }
  if (target === "instant" && r.offset === undefined) return invalid();
  if ((target === "zoned" || target === "zone") && !r.zone) return invalid();
  return r;
}

export function calendarString(s: string): string {
  return /^[A-Za-z][A-Za-z0-9-]*$/.test(s) && !/^[Tt]\d/.test(s) ? s.toLowerCase() : parseIso(s, "calendar").calendar;
}

export function timeZoneString(s: string): string {
  if (zoneSyntax(s) && !/^[Tt]\d/.test(s)) return s;
  const zone = parseIso(s, "zone").zone;
  if (!zone) return invalid();
  return zone;
}
