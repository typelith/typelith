// Intl.ListFormat, Intl.Locale, Intl.getCanonicalLocales, String#toLocaleUpperCase / toLocaleLowerCase (ICU4X)
const items = ["Motorcycle", "Bus", "Car"];
for (const loc of ["en", "de", "fr", "es", "ru", "ja", "ko", "zh-Hans", "zh-Hant", "ar"]) {
  const out: string[] = [];
  for (const type of ["conjunction", "disjunction", "unit"] as const) {
    for (const style of ["long", "short", "narrow"] as const) out.push(new Intl.ListFormat(loc, { type, style }).format(items));
  }
  console.log(loc, out.join(" | "), "|", new Intl.ListFormat(loc).format(["a", "b"]), "|", new Intl.ListFormat(loc).format(["x"]), "|", JSON.stringify(new Intl.ListFormat(loc).format([])));
}
console.log(JSON.stringify(new Intl.ListFormat("en").formatToParts(["a", "b", "c"])));
console.log(JSON.stringify(new Intl.ListFormat("es", { type: "disjunction" }).resolvedOptions()), Intl.ListFormat.supportedLocalesOf(["fr-CA", "es-MX"]).join());
try {
  const bad: unknown[] = ["a", 1];
  new Intl.ListFormat("en").format(bad as Iterable<string>);
} catch (e) {
  console.log((e as Error).name, (e as Error).message);
}
// Intl.Locale
for (const tag of ["en-us", "zh-Hant-TW", "en-Latn-US-u-ca-gregory-hc-h23-nu-latn", "de-DE-u-co-phonebk-kn", "ja-JP-u-ca-japanese", "sr-Cyrl", "und", "es-419"]) {
  const l = new Intl.Locale(tag);
  console.log(tag, l.toString(), l.baseName, l.language, l.script, l.region, l.calendar, l.collation, l.hourCycle, l.numberingSystem, l.numeric, l.caseFirst,
    l.maximize().toString(), l.minimize().toString());
}
const lo = new Intl.Locale("en", { region: "GB", calendar: "gregory", hourCycle: "h12", numeric: true, caseFirst: "upper" });
console.log(lo.toString(), String(lo), lo.baseName);
// Array construction initializes every Array slot to undefined. Use genuinely missing keys
// on an array-like object to distinguish holes from present undefined.
const canonical = Intl.getCanonicalLocales as (locales: unknown) => string[];
if (canonical({ length: 3, 1: "EN-us" }).join() !== "en-US") throw new Error("locale holes");
try {
  canonical([undefined]);
  throw new Error("accepted present undefined locale");
} catch (e) {
  if (!(e instanceof TypeError)) throw e;
}
console.log(Intl.getCanonicalLocales(["EN-us", "zh-hant-tw", "en-US", "de-de-u-co-phonebk"]).join(), Intl.getCanonicalLocales("FR").join(), Intl.getCanonicalLocales([]).length);
for (const bad of ["en_US", "", "x"]) {
  try {
    console.log(new Intl.Locale(bad).toString());
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
}
// letter case
for (const [s, loc] of [["istanbul", "tr"], ["İSTANBUL", "tr"], ["istanbul", "en"], ["ǅ ß ﬁ", "de"], ["ΌΣΟΣ", "el"], ["I", "az"], ["i̇", "lt"]] as const) {
  console.log(loc, s.toLocaleUpperCase(loc), s.toLocaleLowerCase(loc), s.toLocaleUpperCase(), s.toLocaleLowerCase());
}
console.log("straße".toLocaleUpperCase(["xx", "tr"]), "TITLE".toLocaleLowerCase([]));

// ListFormat gives the items back as they are, unpaired surrogates included.
const lone = ["a\ud800", "\udc00b", "c"];
for (const locale of ["en", "de"]) {
  const list = new Intl.ListFormat(locale);
  console.log(JSON.stringify(list.format(lone)));
  console.log(JSON.stringify(list.formatToParts(lone)));
}
