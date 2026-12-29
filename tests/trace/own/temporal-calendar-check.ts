// One calendar check for Temporal values. DateTimeFormat#format / formatToParts and Temporal toLocaleString give the
// same answer; -u-ca- values with several subtags are read whole; { calendar: "iso8601" } resolves to iso8601 (ECMA-402 §15.11.2).
// Only cases whose Node 26 result is reachable here: when the calendars match and the formatter calendar is not gregory, Node
// formats in that calendar and lith throws RangeError "Unsupported calendar…" (own/deviation-temporal-gregorian-only).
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
function both(label: string, v: TV, f: Intl.DateTimeFormat,
  locale: string, options: Intl.DateTimeFormatOptions): void {
  t(label + " df", () => dfFormat(f, v));
  t(label + " parts", () => dfParts(f, v));
  t(label + " toLocaleString", () => v.toLocaleString(locale, options));
}
const isoPD = new Temporal.PlainDate(2024, 3, 15);
const gPD = new Temporal.PlainDate(2024, 3, 15, "gregory");
const isoYM = new Temporal.PlainYearMonth(2024, 3);
const gYM = new Temporal.PlainYearMonth(2024, 3, "gregory");
const gMD = new Temporal.PlainMonthDay(3, 15, "gregory");
const isoMD = new Temporal.PlainMonthDay(3, 15);
const gPDT = new Temporal.PlainDateTime(2024, 3, 15, 12, 30, 0, 0, 0, 0, "gregory");
const inst = Temporal.Instant.from("2024-03-15T12:30:00Z");
const pt = new Temporal.PlainTime(12, 30);
const ethPD = isoPD.withCalendar("ethiopic");
const uPD = isoPD.withCalendar("islamic-umalqura");
const tPD = isoPD.withCalendar("islamic-tbla");
const jpPD = isoPD.withCalendar("japanese");

// resolvedOptions().calendar is [[Calendar]]: options.calendar, then -u-ca- (whole, several subtags), then the locale's default
for (const loc of ["en-US", "ja-JP", "ar-SA", "en-US-u-ca-islamic-umalqura", "ar-SA-u-ca-islamic-tbla", "en-u-ca-ethiopic-amete-alem",
  "en-u-ca-ethioaa", "en-u-ca-iso8601", "en-u-ca-foo", "en-u-ca-islamicc", "ja-JP-u-ca-japanese", "en-u-nu-arab-ca-islamic-civil-hc-h23"]) {
  t("calendar " + loc, () => String(new Intl.DateTimeFormat(loc).resolvedOptions().calendar));
}
for (const c of ["iso8601", "ISO8601", "islamic-umalqura", "islamic-tbla", "ethiopic-amete-alem", "foo", "gregory", "islamicc"]) {
  t("calendar option " + c, () => String(new Intl.DateTimeFormat("en-US", { calendar: c }).resolvedOptions().calendar));
}
t("option beats -u-ca", () => String(new Intl.DateTimeFormat("en-u-ca-buddhist", { calendar: "japanese" }).resolvedOptions().calendar));
t("invalid option", () => String(new Intl.DateTimeFormat("en-US", { calendar: "gregorian" }).resolvedOptions().calendar));

// multi-subtag names are not cut to "ethiopic" / "islamic": the ethiopic value does not match ethioaa
const ea = "en-u-ca-ethiopic-amete-alem";
both("ethiopic under ethiopic-amete-alem", ethPD, new Intl.DateTimeFormat(ea), ea, {});
const ut = "en-US-u-ca-islamic-umalqura";
both("islamic-tbla under islamic-umalqura", tPD, new Intl.DateTimeFormat(ut), ut, {});
both("gregory under islamic-umalqura", gPD, new Intl.DateTimeFormat(ut), ut, {});
both("islamic-umalqura under islamic-tbla", uPD, new Intl.DateTimeFormat("en-u-ca-islamic-tbla"), "en-u-ca-islamic-tbla", {});
both("islamic-umalqura under en-US", uPD, new Intl.DateTimeFormat("en-US"), "en-US", {});

// iso8601: a gregory value or a gregory PlainYearMonth / PlainMonthDay does not match it
const isoOpt: Intl.DateTimeFormatOptions = { calendar: "iso8601", timeZone: "UTC" };
const isoF = new Intl.DateTimeFormat("en-US", isoOpt);
t("iso8601 resolved", () => String(isoF.resolvedOptions().calendar));
both("iso8601 gregory PlainDate", gPD, isoF, "en-US", isoOpt);
both("iso8601 gregory PlainYearMonth", gYM, isoF, "en-US", isoOpt);
both("iso8601 gregory PlainMonthDay", gMD, isoF, "en-US", isoOpt);
both("iso8601 gregory PlainDateTime", gPDT, isoF, "en-US", isoOpt);
both("iso8601 PlainTime", pt, isoF, "en-US", isoOpt);
t("iso8601 ZonedDateTime gregory", () => gPDT.toZonedDateTime("UTC").toLocaleString("en-US", { calendar: "iso8601" }));

// a gregory formatter (no -u-ca-, en / ja / ar default to gregory)
const enO: Intl.DateTimeFormatOptions = { timeZone: "UTC" };
const enF = new Intl.DateTimeFormat("en-US", enO);
both("en-US iso PlainDate", isoPD, enF, "en-US", enO);
both("en-US gregory PlainDate", gPD, enF, "en-US", enO);
both("en-US iso PlainYearMonth", isoYM, enF, "en-US", enO);
both("en-US gregory PlainYearMonth", gYM, enF, "en-US", enO);
both("en-US iso PlainMonthDay", isoMD, enF, "en-US", enO);
both("en-US gregory PlainMonthDay", gMD, enF, "en-US", enO);
both("en-US gregory PlainDateTime", gPDT, enF, "en-US", enO);
both("en-US Instant", inst, enF, "en-US", enO);
both("en-US PlainTime", pt, enF, "en-US", enO);
both("en-US japanese PlainDate", jpPD, enF, "en-US", enO);
const enG = "en-US-u-ca-gregory";
both("en-US-u-ca-gregory Instant", inst, new Intl.DateTimeFormat(enG, enO), enG, enO);
const gOpt: Intl.DateTimeFormatOptions = { calendar: "gregory", timeZone: "UTC" };
both("en-US-u-ca-japanese option gregory", gPDT, new Intl.DateTimeFormat("en-US-u-ca-japanese", gOpt), "en-US-u-ca-japanese", gOpt);
both("ja-u-ca-japanese gregory PlainDate", gPD, new Intl.DateTimeFormat("ja-JP-u-ca-japanese"), "ja-JP-u-ca-japanese", {});
both("ja-u-ca-japanese PlainTime", pt, new Intl.DateTimeFormat("ja-JP-u-ca-japanese"), "ja-JP-u-ca-japanese", {});
// style options throw before the calendar check in toLocaleString (CreateDateTimeFormat's required)
t("timeStyle before calendar", () => jpPD.toLocaleString("en-US", { timeStyle: "short" }));
t("dateStyle PlainTime", () => pt.toLocaleString("ja-JP-u-ca-japanese", { dateStyle: "short" }));
