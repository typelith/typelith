// @deviation: #42 — The collation option is not part of the resolved locale (V8: "de-u-co-phonebk").
const selected = new Intl.Collator(["de", "de-u-co-phonebk"], { collation: "phonebk" });
console.log(selected.resolvedOptions().locale, selected.resolvedOptions().collation, selected.compare("ä", "ad") > 0);
