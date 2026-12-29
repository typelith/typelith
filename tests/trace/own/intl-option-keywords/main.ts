// The options numberingSystem and collation work as the -u-nu- and -u-co- extensions do, win over them, and are ignored when they are not
// supported; resolvedOptions says what is used.
const at = new Date(Date.UTC(2026, 11, 24, 13, 5, 9));
const systems = "adlm arab arabext beng cakm deva gujr guru hanidec khmr knda laoo latn mlym mymr nkoo olck orya tamldec telu thai tibt vaii roman native".split(" ");
for (const numberingSystem of systems) {
  const number = new Intl.NumberFormat("en", { numberingSystem });
  if (number.resolvedOptions().numberingSystem !== (["roman", "native"].includes(numberingSystem) ? "latn" : numberingSystem)) throw new Error(numberingSystem);
  const date = new Intl.DateTimeFormat("en", { numberingSystem, dateStyle: "short", timeZone: "UTC" });
  const relative = new Intl.RelativeTimeFormat("en", { numberingSystem });
  console.log(numberingSystem, date.resolvedOptions().numberingSystem, date.resolvedOptions().locale, date.format(at), relative.resolvedOptions().numberingSystem, relative.format(-12, "day"));
}
for (const [locale, numberingSystem] of [["en-u-nu-thai", "arab"], ["en-u-nu-thai", "thai"], ["en-u-nu-thai", "roman"], ["en-u-nu-roman", "arab"], ["en-u-nu-roman", "roman"], ["en-u-hc-h12-nu-thai", "arab"], ["de-u-nu-thai", "latn"]] as const) {
  const date = new Intl.DateTimeFormat(locale, { numberingSystem, hour: "numeric", minute: "numeric", timeZone: "UTC" });
  const relative = new Intl.RelativeTimeFormat(locale, { numberingSystem });
  const number = new Intl.NumberFormat(locale, { numberingSystem }).resolvedOptions();
  if (number.locale !== relative.resolvedOptions().locale || number.numberingSystem !== relative.resolvedOptions().numberingSystem) throw new Error(locale);
  console.log(locale, numberingSystem, date.resolvedOptions().locale, date.resolvedOptions().numberingSystem, date.formatToParts(at).filter((p) => p.type === "minute").map((p) => p.value).join(),
    relative.resolvedOptions().locale, relative.resolvedOptions().numberingSystem, relative.format(3, "hour"));
}
console.log(at.toLocaleDateString("en", { numberingSystem: "deva", timeZone: "UTC" }), Temporal.PlainDate.from("2026-12-24").toLocaleString("en", { numberingSystem: "beng", dateStyle: "short", calendar: "gregory" }));

if (new Intl.Collator(undefined, { collation: "emoji" }).resolvedOptions().collation !== "emoji") throw new Error("default locale lost collation");
const words = ["ä", "ae", "af", "ch", "cz", "d", "ll", "lz", "ö", "od", "v", "w", "vz", "一", "丁", "七", "亜", "阿", "啊", "가", "나", "家", "😀", "⭐", "ﺍ", "ا", "z"];
for (const locale of ["en", "de", "es", "sv", "fi", "zh-Hans", "zh-Hant", "ja", "ko", "ar"]) {
  for (const collation of [undefined, "compat", "emoji", "eor", "phonebk", "pinyin", "stroke", "trad", "unihan", "zhuyin", "search", "standard", "nonsense"]) {
    const collator = new Intl.Collator(locale, collation === undefined ? {} : { collation });
    console.log(locale, collation, collator.resolvedOptions().collation, words.slice().sort(collator.compare).join(""));
  }
}
for (const [locale, collation] of [["de-u-co-phonebk", "eor"], ["de-u-co-phonebk", "phonebk"], ["de-u-co-phonebk", "trad"], ["en-u-co-phonebk", undefined], ["en-u-co-phonebk", "emoji"], ["zh-Hans-u-co-stroke-kn", "zhuyin"], ["zh-Hans-CN", undefined], ["zh-Hant-HK", undefined]] as const) {
  const collator = new Intl.Collator(locale, collation === undefined ? {} : { collation });
  const { collation: used, numeric } = collator.resolvedOptions();
  console.log(locale, collation, used, numeric, words.slice().sort(collator.compare).join(""));
}
console.log(new Intl.Collator("zh-Hans", { usage: "search" }).resolvedOptions().collation, new Intl.Collator("zh-Hans").compare("a", "B"));
console.log(new Intl.Collator("de-u-co-phonebk", { collation: "eor" }).resolvedOptions().locale, new Intl.Collator("de-u-co-phonebk", { collation: "phonebk" }).resolvedOptions().locale);
console.log("ä".localeCompare("af", "de"), "ä".localeCompare("af", "de", { collation: "phonebk" }), "ad".localeCompare("ä", "de", { collation: "phonebk" }));
for (const make of [() => new Intl.Collator("de", { collation: "x" }), () => new Intl.DateTimeFormat("de", { numberingSystem: "y" })]) try { make(); } catch (e) { console.log((e as Error).name); }
