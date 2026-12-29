// Intl.NumberFormat (ICU4X): decimal / percent / currency / unit in several languages, scientific / engineering / compact notation, signDisplay,
// rounding (roundingMode, roundingIncrement, roundingPriority, trailingZeroDisplay), formatToParts, decimal strings, resolvedOptions, errors
const locs = ["en", "de", "fr", "es", "ru", "ja", "ko", "zh-Hans", "zh-Hant"];
const nums = [0, -0.5, 1, 1234.5678, -9876543.21, 0.000123, 1e21];
const opts: Intl.NumberFormatOptions[] = [
  {}, { style: "percent" }, { style: "currency", currency: "USD" }, { style: "currency", currency: "EUR", currencyDisplay: "code" },
  { style: "currency", currency: "JPY", currencyDisplay: "narrowSymbol" }, { style: "unit", unit: "kilometer", unitDisplay: "short" },
  { style: "unit", unit: "hour", unitDisplay: "narrow" }, { notation: "scientific" }, { notation: "engineering", maximumFractionDigits: 2 },
  { notation: "compact" }, { notation: "compact", compactDisplay: "long" }, { signDisplay: "always" }, { signDisplay: "exceptZero" },
  { maximumSignificantDigits: 3 }, { minimumIntegerDigits: 4, useGrouping: false },
];
for (const loc of locs) {
  for (const o of opts) {
    // the unit spacing of fr, the NaN spelling of ru / zh-Hant and the space between currency code and NaN / ∞ differ from V8: see dev-intl-number-data
    if (loc === "fr" && o.style === "unit") continue;
    const f = new Intl.NumberFormat(loc, o);
    const special = loc === "ru" || loc === "zh-Hant" || o.currencyDisplay === "code" ? "" : ` | ${f.format(NaN)} | ${f.format(-Infinity)}`;
    console.log(loc, JSON.stringify(o), nums.map((n) => f.format(n)).join(" | ") + special);
  }
}
// rounding
const vals = [1.25, 1.35, -1.25, 2.5, -2.5, 0.05, 1.005, 123.456];
for (const mode of ["ceil", "floor", "expand", "trunc", "halfCeil", "halfFloor", "halfExpand", "halfTrunc", "halfEven"] as const) {
  const f = new Intl.NumberFormat("en", { maximumFractionDigits: 1, roundingMode: mode });
  console.log(mode, vals.map((n) => f.format(n)).join(" "));
}
const more: Intl.NumberFormatOptions[] = [
  { maximumFractionDigits: 2, roundingIncrement: 5, minimumFractionDigits: 2 }, { maximumFractionDigits: 0, roundingIncrement: 25, minimumFractionDigits: 0 },
  { maximumFractionDigits: 3, maximumSignificantDigits: 2, roundingPriority: "lessPrecision" },
  { maximumFractionDigits: 1, maximumSignificantDigits: 4, roundingPriority: "morePrecision" },
  { minimumFractionDigits: 2, trailingZeroDisplay: "stripIfInteger" }, { useGrouping: "min2" }, { useGrouping: "always" }, { useGrouping: false },
];
for (const o of more) {
  const f = new Intl.NumberFormat("en", o);
  console.log(JSON.stringify(o), [1, 1.23, 12.345, 1234, 12345.678, 0.987].map((n) => f.format(n)).join(" "), JSON.stringify(f.resolvedOptions()));
}
// formatToParts
for (const [loc, o, n] of [["en", { style: "currency", currency: "USD", currencySign: "accounting" }, -1234.5], ["de", { style: "percent", signDisplay: "always" }, 0.256],
  ["fr", { notation: "compact" }, 12345], ["en", { notation: "scientific" }, -0.00012], ["ja", { style: "unit", unit: "liter", unitDisplay: "long" }, 2],
  ["ru", { style: "currency", currency: "RUB", currencyDisplay: "name" }, 5]] as [string, Intl.NumberFormatOptions, number][]) {
  console.log(loc, JSON.stringify(new Intl.NumberFormat(loc, o).formatToParts(n)));
}
// decimal strings: digits beyond double precision are formatted as written
const big = new Intl.NumberFormat("en", { maximumFractionDigits: 20 });
console.log(big.format("12345678901234567890.123456789"), big.format("-0.000000000000000000015"), big.format("1e3"), big.format(" 42 "), big.format("abc"));
// resolvedOptions, default formatters, Number#toLocaleString
for (const o of opts) console.log(JSON.stringify(new Intl.NumberFormat("en", o).resolvedOptions()));
console.log(new Intl.NumberFormat("zh-Hans-u-nu-hanidec").format(2024), new Intl.NumberFormat("en", { numberingSystem: "arab" }).resolvedOptions().numberingSystem);
console.log((1234567.891).toLocaleString(), (1234567.891).toLocaleString("de"), (0.5).toLocaleString("fr", { style: "percent" }), (42).toLocaleString("ja", { style: "currency", currency: "JPY" }));
console.log(Intl.NumberFormat.supportedLocalesOf(["de-CH", "ko-KR", "zh-TW", "es-419"]).join());
const nf = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
console.log([1234.56, 0.05, -7].map(nf.format).join(" "), nf.format === nf.format);
const bad: (() => unknown)[] = [
  () => new Intl.NumberFormat("en", { style: "currency" }),
  () => new Intl.NumberFormat("en", { currency: "US" }),
  () => new Intl.NumberFormat("en", { style: "unit" }),
  () => new Intl.NumberFormat("en", { style: "unit", unit: "furlong" }),
  () => new Intl.NumberFormat("en", { maximumFractionDigits: 101 }),
  () => new Intl.NumberFormat("en", { roundingIncrement: 5, maximumSignificantDigits: 2 }),
  () => new Intl.NumberFormat("en", { numberingSystem: "x" }),
  () => new Intl.NumberFormat("12"),
];
for (const f of bad) {
  try {
    console.log("ok", f());
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
}
