// Intl.NumberFormat and Number.prototype.toLocaleString: grouping, fraction digits (halfExpand on the shortest round-trip representation), minimum integer digits, percent, compact notation
const nums = [0, 1, -1, 0.5, 1.005, 1.5, 2.5, -2.5, 0.125, 1234.5678, 1e21, 1e-7, 123456789.123, NaN, Infinity, -Infinity, 999.9995, 0.000123, 12, 999, 1000, 1499, 1500,
  9999, 99999, 999999, 1000000, 1234567, 1e9, 1.5e12, 1e15, 1e16, -12345, 0.1 + 0.2, 5e-324, 1.7976931348623157e308, -0.0001, 999950, 99950, 9995, 99999999, 2 ** 53,
  -999.5, 0.0005, 0.9995, 123.456e10];
const opts: Intl.NumberFormatOptions[] = [{}, { maximumFractionDigits: 0 }, { minimumFractionDigits: 2 }, { maximumFractionDigits: 2 }, { minimumFractionDigits: 1, maximumFractionDigits: 3 },
  { useGrouping: false }, { minimumIntegerDigits: 3 }, { minimumIntegerDigits: 3, useGrouping: false }, { style: "percent" }, { style: "percent", maximumFractionDigits: 1 },
  { style: "percent", minimumFractionDigits: 2 }, { notation: "compact" }, { notation: "compact", maximumFractionDigits: 2 }, { notation: "compact", compactDisplay: "short" },
  { maximumFractionDigits: 20 }, { minimumFractionDigits: 20 }, { notation: "compact", useGrouping: false }, { style: "decimal", minimumFractionDigits: 0, maximumFractionDigits: 0 }];
for (const loc of ["en-US", "zh-CN"]) {
  for (const o of opts) {
    const f = new Intl.NumberFormat(loc, o);
    console.log(loc, JSON.stringify(o), nums.map((n) => f.format(n)).join(" | "));
  }
}
console.log((1234.5).toLocaleString(), (1234.5).toLocaleString("zh-CN", { style: "percent" }), (0.256).toLocaleString("en", { style: "percent" }), (12345.678).toLocaleString("en", { maximumFractionDigits: 1 }));
const r = new Intl.NumberFormat("zh", { style: "percent" }).resolvedOptions();
console.log(r.locale, r.numberingSystem, r.style, r.minimumIntegerDigits, r.minimumFractionDigits, r.maximumFractionDigits);
const r2 = new Intl.NumberFormat("en", { minimumFractionDigits: 4 }).resolvedOptions();
console.log(r2.minimumFractionDigits, r2.maximumFractionDigits, new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).resolvedOptions().minimumFractionDigits);
console.log(Intl.NumberFormat.supportedLocalesOf("zh-CN").join(), new Intl.NumberFormat().format(1e6), new Intl.NumberFormat(["xx", "zh-CN"]).resolvedOptions().locale);
const bad: (() => unknown)[] = [() => new Intl.NumberFormat("en", { minimumFractionDigits: 3, maximumFractionDigits: 1 }), () => new Intl.NumberFormat("en", { maximumFractionDigits: 101 }),
  () => new Intl.NumberFormat("en", { minimumIntegerDigits: 0 }), () => new Intl.NumberFormat("en", { minimumIntegerDigits: 22 }), () => (1).toLocaleString("e")];
for (const f of bad) {
  try {
    console.log("ok", f());
  } catch (e) {
    console.log(e instanceof RangeError ? "RangeError" : "other");
  }
}
// format is a bound function
const nf = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
console.log([1234.56, 0.05, -7].map(nf.format).join(" "), nf.format === nf.format);
