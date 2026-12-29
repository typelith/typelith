// @deviation: #24 — Intl constructors (DateTimeFormat, NumberFormat, Collator, ListFormat and so on) have only the languages configured in lith.locales (pt-BR and pl are not configured and use the default language); -u- extensions are ignored (except -u-hc of DateTimeFormat, as in V8)
const d = Date.UTC(2020, 0, 2, 15, 4, 5);
for (const loc of ["fr-FR", "en-GB", "de", "zh-TW", "ja-JP", "pt-BR"]) {
  const f = new Intl.DateTimeFormat(loc, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
  console.log(loc, f.format(d), f.resolvedOptions().locale, new Intl.NumberFormat(loc).format(1234567.891), new Intl.RelativeTimeFormat(loc).format(-2, "day"));
}
console.log(Intl.DateTimeFormat.supportedLocalesOf(["fr", "en", "zh-TW", "zh"]).join(), new Intl.DateTimeFormat("en-US-u-hc-h23", { hour: "numeric", timeZone: "UTC" }).format(d));
console.log(new Intl.NumberFormat("pt-BR").resolvedOptions().locale, Intl.NumberFormat.supportedLocalesOf(["pt", "fr", "zh-TW"]).join(), new Intl.PluralRules("pl").resolvedOptions().pluralCategories.join());
// Collator, ListFormat, DisplayNames and Segmenter likewise have only the configured languages
console.log(new Intl.Collator("sv").resolvedOptions().locale, ["z", "ä", "a", "ö"].sort(new Intl.Collator("sv").compare).join(), new Intl.ListFormat("pt-BR").format(["a", "b"]),
  new Intl.DisplayNames("pl", { type: "region" }).of("DE"), new Intl.Segmenter("pt-BR").resolvedOptions().locale);
