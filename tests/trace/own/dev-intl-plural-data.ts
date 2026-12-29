// @deviation: #37 — Native PluralRules uses ICU4X 2.4 CLDR 49 plural rules and range data (Node 26 is ICU 78 / CLDR 48)
// es ordinals: CLDR 49 has one (ending in 1, 3, 5, 7, 8, 9, 10 …), V8 has only other
const es = new Intl.PluralRules("es", { type: "ordinal" });
console.log(es.resolvedOptions().pluralCategories.join(), [1, 2, 3, 11].map((n) => es.select(n)).join());
// 1e21: an integer beyond int64; ICU4X gives many by CLDR's i % 1000000 = 0; V8 (ICU4C) gives one for fr and other for es
console.log(["fr", "es"].map((l) => new Intl.PluralRules(l).select(1e21)).join());
// selectRange: for combinations CLDR does not list (fr one to many) ICU4X takes the category of the end, V8 takes other
console.log(new Intl.PluralRules("fr").selectRange(1, 1000000));
