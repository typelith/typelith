// @deviation: #38 — The semantic field sets of ICU4X cannot express some ECMA-402 component combinations, which are formatted with the nearest field set: month only or year-month with time carries the whole date, combinations with gaps are filled (year plus day or time brings month and day, hour plus second brings minute), narrow month and weekday give abbreviations, weekday width follows the overall length, weekday and time are joined differently (long uses at; short has the comma the other way round); with only a time zone name and no time field there is no comma to date or weekday (zh-CN puts the name first); time zone names and hour width use CLDR 49 data (h24 hour-minute pads like h23; zh-CN pads the 24-hour hour and has a space between long zone name and time)
// Component option combinations of Intl.DateTimeFormat: all date combinations × some time ones, all time combinations × some date ones, weekday only × all time ones (en-US, zh-CN).
// This locks the native ICU4X output (.expected is native, not Node's); minutes and seconds without hour agree with V8 and are no longer part of the deviation
type W = "narrow" | "short" | "long" | undefined;
type N = "numeric" | "2-digit" | undefined;
type M = "numeric" | "2-digit" | "narrow" | "short" | "long" | undefined;
type Z = "short" | "long" | undefined;
const WS: W[] = [undefined, "narrow", "short", "long"];
const NS: N[] = [undefined, "numeric", "2-digit"];
const MS: M[] = [undefined, "numeric", "2-digit", "narrow", "short", "long"];
const ZS: Z[] = [undefined, "short", "long"];
const times = [Date.UTC(2020, 0, 2, 3, 4, 5, 6), Date.UTC(1999, 11, 31, 0, 0, 9), Date.UTC(2024, 6, 15, 12, 30, 0)];

class DateKey {
  constructor(readonly weekday: W, readonly year: N, readonly month: M, readonly day: N) {}
}
class TimeKey {
  constructor(readonly hour: N, readonly minute: N, readonly second: N, readonly zone: Z, readonly hc: number) {}
}

function fmt(loc: string, dk: DateKey, tk: TimeKey): string {
  const o: Intl.DateTimeFormatOptions = { weekday: dk.weekday, year: dk.year, month: dk.month, day: dk.day, hour: tk.hour, minute: tk.minute, second: tk.second, timeZoneName: tk.zone, timeZone: "UTC" };
  if (tk.hc === 1) o.hour12 = true;
  if (tk.hc === 2) o.hour12 = false;
  if (tk.hc === 3) o.hourCycle = "h11";
  if (tk.hc === 4) o.hourCycle = "h12";
  if (tk.hc === 5) o.hourCycle = "h23";
  if (tk.hc === 6) o.hourCycle = "h24";
  const f = new Intl.DateTimeFormat(loc, o);
  return times.map((t) => f.format(t)).join("~");
}

const dates: DateKey[] = [];
for (const w of WS) for (const y of NS) for (const m of MS) for (const d of NS) dates.push(new DateKey(w, y, m, d));
const allTimes: TimeKey[] = [];
for (const h of NS) for (const mi of NS) for (const s of NS) for (const z of ZS) for (let hc = 0; hc < 7; hc++) allTimes.push(new TimeKey(h, mi, s, z, hc));
const someTimes = [new TimeKey(undefined, undefined, undefined, undefined, 0), new TimeKey("numeric", "2-digit", undefined, undefined, 0), new TimeKey("2-digit", "numeric", "numeric", "short", 2),
  new TimeKey(undefined, "numeric", "2-digit", "long", 1), new TimeKey("numeric", undefined, undefined, undefined, 6)];
const someDates = [new DateKey(undefined, undefined, undefined, undefined), new DateKey(undefined, "numeric", "short", "numeric"), new DateKey("long", "2-digit", "long", "2-digit"),
  new DateKey(undefined, undefined, "narrow", undefined), new DateKey("short", "numeric", "2-digit", undefined)];

for (const loc of ["en-US", "zh-CN"]) {
  for (const dk of dates) console.log(loc, "D", dk.weekday, dk.year, dk.month, dk.day, someTimes.map((tk) => fmt(loc, dk, tk)).join(" | "));
  for (const dk of someDates) {
    const out: string[] = [];
    for (const tk of allTimes) out.push(fmt(loc, dk, tk));
    console.log(loc, "T", dk.weekday, dk.year, dk.month, dk.day, out.join(" | "));
  }
  for (const w of WS) {
    if (w === undefined) continue;
    const out: string[] = [];
    for (const tk of allTimes) out.push(fmt(loc, new DateKey(w, undefined, undefined, undefined), tk));
    console.log(loc, "W", w, out.join(" | "));
  }
}
