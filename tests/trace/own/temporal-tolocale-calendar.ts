// Temporal toLocaleString resolves the DateTimeFormat calendar first, then checks calendarId (ECMA-402 §15.11.2).
function t(label: string, f: () => string): void {
  try { console.log(label + ":", f()); } catch (e) { console.log(label + ":", (e as Error).name, (e as Error).message); }
}
const jpYM = new Temporal.PlainYearMonth(2024, 3, "japanese");
const jpMD = new Temporal.PlainMonthDay(3, 15, "japanese");
const jpPD = new Temporal.PlainDate(2024, 3, 15, "japanese");
const jpPDT = new Temporal.PlainDateTime(2024, 3, 15, 12, 30, 0, 0, 0, 0, "japanese");
const gPD = new Temporal.PlainDate(2024, 3, 15, "gregory");
const isoPD = new Temporal.PlainDate(2024, 3, 15);
const gYM = new Temporal.PlainYearMonth(2024, 3, "gregory");
const isoYM = new Temporal.PlainYearMonth(2024, 3);

// gregory under a japanese formatter: mismatch
// NOT covered (lith-intl's DateTimeFormat is Gregorian-only, so matching non-Gregorian formatting is unsupported and throws
// RangeError "Unsupported calendar"): jp ym/md/pd/pdt under ja-JP-u-ca-japanese, iso PlainDate under ja-JP-u-ca-japanese,
// buddhist under th-TH-u-ca-buddhist, islamic-umalqura under ar-SA-u-ca-islamic-umalqura.
t("g pd ja-u-ca", () => gPD.toLocaleString("ja-JP-u-ca-japanese"));
t("g ym ja-u-ca", () => gYM.toLocaleString("ja-JP-u-ca-japanese"));
// iso8601 PlainDate/PlainDateTime is exempt, PlainYearMonth is not
t("iso ym ja-u-ca", () => isoYM.toLocaleString("ja-JP-u-ca-japanese"));
// japanese value under a gregory formatter: mismatch
t("jp pd en-US", () => jpPD.toLocaleString("en-US"));
t("jp ym ja-JP", () => jpYM.toLocaleString("ja-JP"));
// NOT covered: ja-JP-u-ca-gregory PlainDate prints 2024/03/15 in lith vs 2024/3/15 in Node (unrelated ICU4X ja numeric padding divergence)
t("g pd en-US", () => gPD.toLocaleString("en-US"));
// buddhist / islamic-umalqura
const bPD = new Temporal.PlainDate(2024, 3, 15, "buddhist");
const uPD = new Temporal.PlainDate(2024, 3, 15, "islamic-umalqura");
t("b pd en-US mismatch", () => bPD.toLocaleString("en-US"));
t("u pd en-US mismatch", () => uPD.toLocaleString("en-US"));
