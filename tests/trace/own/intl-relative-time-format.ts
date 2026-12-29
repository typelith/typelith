// Intl.RelativeTimeFormat (ICU4X): several languages, numeric always / auto, style long / short / narrow, all units and plural forms,
// fractions, formatToParts, resolvedOptions, errors
const units = ["year", "quarter", "month", "week", "day", "hour", "minute", "second"] as const;
const vals = [-2, -1, 0, 1, 2, 5, -1.5, 21];
for (const loc of ["en", "de", "fr", "es", "ru", "ja", "ko", "zh-Hans", "zh-Hant", "ar"]) {
  for (const style of ["long", "short", "narrow"] as const) {
    for (const numeric of ["always", "auto"] as const) {
      const f = new Intl.RelativeTimeFormat(loc, { style, numeric });
      console.log(loc, style, numeric, units.map((u) => vals.map((v) => f.format(v, u)).join(", ")).join(" | "));
    }
  }
}
const f = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
console.log(f.format(-1, "days"), f.format(3, "hours"), f.format(-0, "second"), f.format(1234.5678, "minute"));
console.log(JSON.stringify(new Intl.RelativeTimeFormat("en").formatToParts(-1234.5, "day")), JSON.stringify(f.formatToParts(1, "day")));
console.log(JSON.stringify(new Intl.RelativeTimeFormat("de", { style: "short" }).formatToParts(3, "month")));
console.log(JSON.stringify(new Intl.RelativeTimeFormat("ja", { numeric: "auto", style: "narrow" }).resolvedOptions()));
console.log(Intl.RelativeTimeFormat.supportedLocalesOf(["fr-CA", "es-MX", "zh-TW"]).join());
const bad: (() => unknown)[] = [
  () => new Intl.RelativeTimeFormat("en").format(Infinity, "day"),
];
for (const g of bad) {
  try {
    console.log("ok", g());
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
}
