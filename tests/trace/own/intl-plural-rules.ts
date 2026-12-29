// Intl.PluralRules (ICU4X): cardinal / ordinal, categories in several languages, digit options affecting the category (1 and 1.0), selectRange, resolvedOptions, errors
// 1e21 and es ordinals are in dev-intl-plural-data
const nums = [0, 1, 2, 3, 4, 5, 6, 7, 11, 12, 13, 21, 22, 23, 100, 101, 102, 111, 1000, 1000000, 0.5, 1.5, 2.5, 1.0, -1, -2, NaN, Infinity];
for (const loc of ["en", "zh-Hans", "ja", "de", "fr", "es", "ru", "ar", "ko"]) {
  for (const type of ["cardinal", "ordinal"] as const) {
    if (loc === "es" && type === "ordinal") continue;
    const pr = new Intl.PluralRules(loc, { type });
    const ro = pr.resolvedOptions();
    console.log(loc, type, ro.locale, ro.pluralCategories.join(","), nums.map((n) => pr.select(n)).join(" "));
  }
}
// digit options: 1 and "1.0" (v = 1) differ in English
const opts: Intl.PluralRulesOptions[] = [{ minimumFractionDigits: 1 }, { maximumFractionDigits: 0 }, { minimumSignificantDigits: 2 },
  { maximumSignificantDigits: 1 }, { roundingMode: "floor", maximumFractionDigits: 0 }, { roundingPriority: "lessPrecision", maximumSignificantDigits: 2 }];
for (const o of opts) {
  const pr = new Intl.PluralRules("en", o);
  console.log(JSON.stringify(o), [1, 1.4, 1.5, 0.95, 2].map((n) => pr.select(n)).join(" "), JSON.stringify(pr.resolvedOptions()));
}
console.log(JSON.stringify(new Intl.PluralRules("ru", { type: "ordinal" }).resolvedOptions()));
console.log(JSON.stringify(new Intl.PluralRules("fr", { notation: "compact" }).resolvedOptions()));
// ranges
for (const loc of ["en", "ru", "ar", "fr"]) {
  const pr = new Intl.PluralRules(loc);
  console.log(loc, [[1, 2], [2, 3], [1, 3], [3, 4], [0, 1], [1, 5], [2, 11], [0, 2], [21, 22], [5, 21]].map(([a, b]) => `${a}-${b}:${pr.selectRange(a!, b!)}`).join(" "));
}
console.log(new Intl.PluralRules("en", { type: "ordinal" }).selectRange(1, 2));
console.log(Intl.PluralRules.supportedLocalesOf(["en-GB", "zh-CN", "de-AT", "ja-JP"]).join());
console.log(["en-GB", "zh-Hant", "zh-TW", "de-AT", "es-419", "ar-EG"].map((l) => new Intl.PluralRules(l).resolvedOptions().locale).join());
const bad: (() => unknown)[] = [
  () => new Intl.PluralRules("en", { maximumFractionDigits: 200 }),
  () => new Intl.PluralRules("en", { minimumFractionDigits: 3, maximumFractionDigits: 1 }),
  () => new Intl.PluralRules("en_US"),
  () => new Intl.PluralRules("en").selectRange(NaN, 1),
  () => new Intl.PluralRules("en").selectRange(1, NaN),
];
for (const f of bad) {
  try {
    console.log("ok", f());
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
}
