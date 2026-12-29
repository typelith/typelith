// @deviation: #59 — the cases where the calendars match. lith-intl's DateTimeFormat formats the Gregorian calendar only, so when a Temporal value passes the calendar check and the formatter calendar is not gregory, lith throws RangeError "Unsupported calendar for Temporal formatting: <calendar>" from DateTimeFormat#format / formatToParts and toLocaleString alike, where Node formats in that calendar. The last case (gregory under an explicit gregory formatter) also shows a separate ja numeric padding difference: 2024/03/15 here, 2024/3/15 in Node.
type TV = Temporal.Instant | Temporal.PlainDate | Temporal.PlainTime | Temporal.PlainDateTime | Temporal.PlainYearMonth | Temporal.PlainMonthDay;
function dfFormat(f: Intl.DateTimeFormat, v: TV): string {
  if (v instanceof Temporal.Instant) return f.format(v);
  if (v instanceof Temporal.PlainDate) return f.format(v);
  if (v instanceof Temporal.PlainTime) return f.format(v);
  if (v instanceof Temporal.PlainDateTime) return f.format(v);
  if (v instanceof Temporal.PlainYearMonth) return f.format(v);
  return f.format(v);
}
function dfParts(f: Intl.DateTimeFormat, v: TV): string {
  let parts: Intl.DateTimeFormatPart[];
  if (v instanceof Temporal.Instant) parts = f.formatToParts(v);
  else if (v instanceof Temporal.PlainDate) parts = f.formatToParts(v);
  else if (v instanceof Temporal.PlainTime) parts = f.formatToParts(v);
  else if (v instanceof Temporal.PlainDateTime) parts = f.formatToParts(v);
  else if (v instanceof Temporal.PlainYearMonth) parts = f.formatToParts(v);
  else parts = f.formatToParts(v);
  return parts.map((p) => p.value).join("");
}
function t(label: string, f: () => string): void {
  try { console.log(label + ":", f()); } catch (e) { console.log(label + ":", (e as Error).name, (e as Error).message); }
}
function both(label: string, v: TV, locale: string,
  options: Intl.DateTimeFormatOptions): void {
  const f = new Intl.DateTimeFormat(locale, options);
  t(label + " df", () => dfFormat(f, v));
  t(label + " parts", () => dfParts(f, v));
  t(label + " toLocaleString", () => v.toLocaleString(locale, options));
}
const utc: Intl.DateTimeFormatOptions = { timeZone: "UTC" };
const isoPD = new Temporal.PlainDate(2024, 3, 15);
const isoYM = new Temporal.PlainYearMonth(2024, 3);
const isoMD = new Temporal.PlainMonthDay(3, 15);
const isoPDT = new Temporal.PlainDateTime(2024, 3, 15, 12, 30);
const inst = Temporal.Instant.from("2024-03-15T12:30:00Z");
const zdt = inst.toZonedDateTimeISO("UTC");

const jpLoc = "ja-JP-u-ca-japanese";
both("japanese PlainYearMonth ja-JP-u-ca-japanese", new Temporal.PlainYearMonth(2024, 3, "japanese"), jpLoc, {});
both("japanese PlainMonthDay ja-JP-u-ca-japanese", new Temporal.PlainMonthDay(3, 15, "japanese"), jpLoc, {});
both("japanese PlainDate ja-JP-u-ca-japanese", new Temporal.PlainDate(2024, 3, 15, "japanese"), jpLoc, {});
both("japanese PlainDateTime ja-JP-u-ca-japanese", new Temporal.PlainDateTime(2024, 3, 15, 12, 30, 0, 0, 0, 0, "japanese"), jpLoc, {});
both("japanese PlainDate option japanese", new Temporal.PlainDate(2024, 3, 15, "japanese"), "en-US", { calendar: "japanese" });
both("buddhist PlainDate th-TH-u-ca-buddhist", new Temporal.PlainDate(2024, 3, 15, "buddhist"), "th-TH-u-ca-buddhist", {});
both("islamic-umalqura PlainDate ar-SA-u-ca-islamic-umalqura", new Temporal.PlainDate(2024, 3, 15, "islamic-umalqura"), "ar-SA-u-ca-islamic-umalqura", {});
both("gregory PlainDate ja-JP-u-ca-gregory", new Temporal.PlainDate(2024, 3, 15, "gregory"), "ja-JP-u-ca-gregory", {});
