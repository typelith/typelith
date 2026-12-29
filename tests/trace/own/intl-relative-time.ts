// Intl.RelativeTimeFormat: en / zh, numeric always / auto, style long / short / narrow, singular and plural unit spellings
const units: Intl.RelativeTimeFormatUnit[] = ["year", "quarter", "month", "week", "day", "hour", "minute", "second", "years", "days", "seconds"];
const values = [-2, -1, 0, 1, 2, 1.5, -1.5, 1000, -0.5, 21, 1.0001, -1234567.891, 3];
for (const loc of ["en", "en-US", "zh", "zh-CN"]) for (const numeric of ["always", "auto"] as const) for (const style of ["long", "short", "narrow"] as const) {
  const f = new Intl.RelativeTimeFormat(loc, { numeric, style });
  for (const u of units) console.log(loc, numeric, style, u, values.map((v) => f.format(v, u)).join(" | "));
}
console.log(new Intl.RelativeTimeFormat().format(1, "days"), new Intl.RelativeTimeFormat("zh").format(-3, "hours"), Intl.RelativeTimeFormat.supportedLocalesOf(["en", "zh-CN"]).join());
const bad: (() => unknown)[] = [() => new Intl.RelativeTimeFormat("en").format(NaN, "day"), () => new Intl.RelativeTimeFormat("en").format(Infinity, "day")];
for (const f of bad) {
  try {
    console.log("ok", f());
  } catch (e) {
    console.log(e instanceof RangeError ? "RangeError" : "other");
  }
}
