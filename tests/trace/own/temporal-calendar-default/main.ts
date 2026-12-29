// Without options.calendar or -u-ca- the formatter calendar is the locale's CLDR default (th → buddhist,
// fa → persian), not "gregory". This program's package.json adds th and fa to lith.locales. A gregory value under such
// a formatter is a mismatch; with an explicit gregory calendar it formats. Cases that format in buddhist / persian are in
// own/deviation-temporal-gregorian-only (lith-intl formats the Gregorian calendar only).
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
const gPD = new Temporal.PlainDate(2024, 3, 15, "gregory");
const gYM = new Temporal.PlainYearMonth(2024, 3, "gregory");
const gMD = new Temporal.PlainMonthDay(3, 15, "gregory");
const gPDT = new Temporal.PlainDateTime(2024, 3, 15, 12, 30, 0, 0, 0, 0, "gregory");
const bPD = new Temporal.PlainDate(2024, 3, 15, "buddhist");
const pt = new Temporal.PlainTime(12, 30);
for (const loc of ["th-TH", "th", "fa-IR", "fa", "fa-AF", "th-u-ca-foo", "th-TH-u-ca-gregory", "fa-u-ca-islamic-civil"]) {
  t("calendar " + loc, () => String(new Intl.DateTimeFormat(loc).resolvedOptions().calendar));
  t("calendar " + loc + " option gregory", () => String(new Intl.DateTimeFormat(loc, { calendar: "gregory" }).resolvedOptions().calendar));
}
for (const loc of ["th-TH", "th", "fa-IR", "fa"]) {
  const f = new Intl.DateTimeFormat(loc);
  t(loc + " gregory PlainDate df", () => dfFormat(f, gPD));
  t(loc + " gregory PlainDate parts", () => dfParts(f, gPD));
  t(loc + " gregory PlainDate toLocaleString", () => gPD.toLocaleString(loc));
  t(loc + " gregory PlainYearMonth df", () => dfFormat(f, gYM));
  t(loc + " gregory PlainYearMonth toLocaleString", () => gYM.toLocaleString(loc));
  t(loc + " gregory PlainMonthDay df", () => dfFormat(f, gMD));
  t(loc + " gregory PlainMonthDay toLocaleString", () => gMD.toLocaleString(loc));
  t(loc + " gregory PlainDateTime df", () => dfFormat(f, gPDT));
  t(loc + " gregory PlainDateTime toLocaleString", () => gPDT.toLocaleString(loc));
  t(loc + " gregory ZonedDateTime toLocaleString", () => gPDT.toZonedDateTime("UTC").toLocaleString(loc));
  t(loc + " PlainTime df", () => dfFormat(f, pt));
  t(loc + " PlainTime toLocaleString", () => pt.toLocaleString(loc));
}
t("th buddhist PlainDate under fa", () => bPD.toLocaleString("fa"));
t("th buddhist PlainDate under th-u-ca-gregory", () => bPD.toLocaleString("th-u-ca-gregory"));
const thG = new Intl.DateTimeFormat("th-TH", { calendar: "gregory" });
t("th option gregory PlainDate df", () => dfFormat(thG, gPD));
t("th option gregory PlainDate toLocaleString", () => gPD.toLocaleString("th-TH", { calendar: "gregory" }));
t("th -u-ca-gregory PlainDate toLocaleString", () => gPD.toLocaleString("th-TH-u-ca-gregory"));
t("th option gregory PlainYearMonth toLocaleString", () => gYM.toLocaleString("th-TH", { calendar: "gregory" }));
t("th timeStyle before calendar", () => gPD.toLocaleString("th-TH", { timeStyle: "short" }));
