// Intl differential (dfz): NumberFormat keeps the sign of negative zero and of values that round to zero (ECMA-402 PartitionNumberPattern:
// signDisplay auto / always print "-0", negative / exceptZero do not). Expectations are Node 26's output.
const locs = ["en", "de", "fr", "ja", "zh-Hans", "ru", "es"];
const values = [-0, 0, -0.0001, 0.0001, -0.4, -1e-9];
const opts: Intl.NumberFormatOptions[] = [
  {}, { maximumFractionDigits: 2 }, { minimumFractionDigits: 3 }, { style: "percent" }, { style: "percent", maximumFractionDigits: 1 },
  { style: "currency", currency: "USD" }, { style: "currency", currency: "EUR", currencySign: "accounting" },
  { notation: "compact" }, { notation: "scientific" }, { maximumSignificantDigits: 3 },
  { signDisplay: "always" }, { signDisplay: "exceptZero" }, { signDisplay: "negative" }, { signDisplay: "never" },
  { signDisplay: "negative", maximumFractionDigits: 0 }, { signDisplay: "exceptZero", maximumFractionDigits: 0 },
];
for (const loc of locs) {
  for (const o of opts) {
    const f = new Intl.NumberFormat(loc, o);
    console.log(loc, JSON.stringify(o), values.map((v) => f.format(v)).join(" | "));
  }
}
console.log(JSON.stringify(new Intl.NumberFormat("en").formatToParts(-0)), JSON.stringify(new Intl.NumberFormat("en", { signDisplay: "always" }).formatToParts(-0)));
console.log(new Intl.PluralRules("en").select(-0), new Intl.PluralRules("ru").select(-0), (-0).toLocaleString("en"), (-0).toLocaleString("de", { minimumFractionDigits: 2 }));
