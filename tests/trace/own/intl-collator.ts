// Intl.Collator and String#localeCompare (ICU4X): language tailorings (de / sv / es / zh pinyin …), sensitivity, numeric, caseFirst,
// ignorePunctuation, usage, resolvedOptions, supportedLocalesOf, errors
const words = ["äpfel", "Zebra", "zebra", "apple", "Äpfel", "Apfel", "ångström", "öl", "Ol", "résumé", "resume", "Resume", "co-op", "coop", "ñu", "nu", "item10", "item2", "item1", "中国", "北京", "上海", "あ", "ア", "가", "", "  a", "z"];
for (const loc of ["en", "de", "fr", "es", "ru", "ja", "ko", "zh-Hans", "zh-Hant", "ar"]) {
  console.log(loc, [...words].sort(new Intl.Collator(loc).compare).join("|"));
}
console.log([...words].sort(new Intl.Collator("en", { numeric: true }).compare).join("|"));
console.log([...words].sort(new Intl.Collator("en", { caseFirst: "upper" }).compare).join("|"));
console.log([...words].sort(new Intl.Collator("en", { ignorePunctuation: true }).compare).join("|"));
const pairs: [string, string][] = [["a", "A"], ["a", "á"], ["a", "b"], ["résumé", "resume"], ["Resume", "resume"], ["ä", "ae"], ["co-op", "coop"], ["a", "a"]];
for (const sensitivity of ["base", "accent", "case", "variant"] as const) {
  const c = new Intl.Collator("en", { sensitivity });
  console.log(sensitivity, pairs.map(([x, y]) => c.compare(x, y)).join(","));
}
const search = new Intl.Collator("en", { usage: "search", sensitivity: "base" });
console.log(["Ä", "a", "b"].map((x) => search.compare(x, "a")).join(","));
console.log("a".localeCompare("B"), "a".localeCompare("b", "en", { sensitivity: "base" }), "ä".localeCompare("z", "de"), "item10".localeCompare("item2", undefined, { numeric: true }));
console.log(JSON.stringify(new Intl.Collator("de").resolvedOptions()), JSON.stringify(new Intl.Collator("en", { numeric: true, caseFirst: "upper", sensitivity: "base", usage: "search" }).resolvedOptions()));
console.log(Intl.Collator.supportedLocalesOf(["de-AT", "fr-CA", "zh-TW"]).join());
const bad: (() => unknown)[] = [
  () => new Intl.Collator("en_US"),
];
for (const f of bad) {
  try {
    console.log("ok", f());
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
}
