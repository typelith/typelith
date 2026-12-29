// @deviation: #59 — lith-intl's DateTimeFormat formats the Gregorian calendar only (ICU4X FixedCalendar<Gregorian>). When a Temporal value passes the calendar check and the formatter calendar is not gregory (an -u-ca- / options.calendar calendar, the locale default buddhist / persian, or iso8601, whose CLDR patterns are 2024-03-15), lith throws RangeError "Unsupported calendar for Temporal formatting: <calendar>" from DateTimeFormat#format / formatToParts and toLocaleString alike; Node formats in that calendar. Never Gregorian text under another calendar's name.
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

// Temporal.Instant carries no calendar: the formatter's calendar decides, so a non-Gregorian one is unsupported
both("Instant ja-JP-u-ca-japanese", inst, "ja-JP-u-ca-japanese", utc);
both("Instant en-US-u-ca-buddhist", inst, "en-US-u-ca-buddhist", utc);
both("Instant ar-SA-u-ca-islamic-umalqura", inst, "ar-SA-u-ca-islamic-umalqura", utc);
both("Instant en-US option iso8601", inst, "en-US", { calendar: "iso8601", timeZone: "UTC" });
both("Instant th-TH", inst, "th-TH", utc);
both("Instant fa-IR", inst, "fa-IR", utc);
both("Instant en-US explicit fields -u-ca-japanese", inst, "en-US-u-ca-japanese", { year: "numeric", timeZone: "UTC" });
// matching calendars that are not gregory, multi-subtag names included
both("islamic-umalqura under -u-ca-islamic-umalqura", isoPD.withCalendar("islamic-umalqura"), "ar-SA-u-ca-islamic-umalqura", {});
both("islamic-tbla under option islamic-tbla", isoPD.withCalendar("islamic-tbla"), "en-US", { calendar: "islamic-tbla" });
both("ethioaa under -u-ca-ethiopic-amete-alem", isoPD.withCalendar("ethiopic-amete-alem"), "en-u-ca-ethiopic-amete-alem", {});
both("japanese PlainDate ja-JP-u-ca-japanese", isoPD.withCalendar("japanese"), "ja-JP-u-ca-japanese", {});
both("iso PlainDate ja-JP-u-ca-japanese", isoPD, "ja-JP-u-ca-japanese", {});
// iso8601 formatter: ISO values match it
const isoOpt: Intl.DateTimeFormatOptions = { calendar: "iso8601", timeZone: "UTC" };
both("iso8601 iso PlainDate", isoPD, "en-US", isoOpt);
both("iso8601 iso PlainYearMonth", isoYM, "en-US", isoOpt);
both("iso8601 iso PlainMonthDay", isoMD, "en-US", isoOpt);
both("iso8601 iso PlainDateTime", isoPDT, "en-US", isoOpt);
t("iso8601 ZonedDateTime", () => zdt.toLocaleString("en-US", { calendar: "iso8601" }));
// the locale default calendar (this program's package.json adds th and fa to lith.locales)
both("th-TH iso PlainDate", isoPD, "th-TH", {});
both("fa-IR iso PlainDate", isoPD, "fa-IR", {});
both("th buddhist PlainDate", isoPD.withCalendar("buddhist"), "th", {});
both("fa persian PlainYearMonth", Temporal.PlainYearMonth.from({ year: 1402, month: 12, calendar: "persian" }), "fa", {});
t("th-TH ZonedDateTime", () => zdt.toLocaleString("th-TH"));
