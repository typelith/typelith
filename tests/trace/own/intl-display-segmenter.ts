// Intl.DisplayNames, Intl.Segmenter, Intl.supportedValuesOf (ICU4X)
for (const loc of ["en", "de", "fr", "ja", "zh-Hans"]) {
  const lang = new Intl.DisplayNames(loc, { type: "language" });
  const region = new Intl.DisplayNames(loc, { type: "region" });
  const script = new Intl.DisplayNames(loc, { type: "script" });
  console.log(loc, ["de", "en-US", "zh-Hant", "fr-CA", "pt-BR", "ja"].map((c) => lang.of(c)).join("|"), "|", ["US", "DE", "JP", "419", "CN"].map((c) => region.of(c)).join("|"), "|",
    ["Latn", "Cyrl", "Hans", "Arab"].map((c) => script.of(c)).join("|"));
}
const short = new Intl.DisplayNames("en", { type: "region", style: "short" });
console.log(short.of("US"), short.of("GB"), new Intl.DisplayNames("en", { type: "language", languageDisplay: "standard" }).of("en-US"));
console.log(new Intl.DisplayNames("en", { type: "region" }).of("ZZ"), new Intl.DisplayNames("en", { type: "region", fallback: "none" }).of("QO"), new Intl.DisplayNames("en", { type: "region", fallback: "code" }).of("QO"));
console.log(JSON.stringify(new Intl.DisplayNames("de", { type: "language" }).resolvedOptions()), Intl.DisplayNames.supportedLocalesOf(["de-AT", "ko-KR"]).join());
for (const bad of [() => new Intl.DisplayNames("en", {} as Intl.DisplayNamesOptions), () => new Intl.DisplayNames("en", { type: "region" }).of("usa"), () => new Intl.DisplayNames("en", { type: "language" }).of("en_US")]) {
  try {
    console.log("ok", bad());
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
}
// Segmenter
const text = "Hello, world! How are you? 👨‍👩‍👧 é ok.";
for (const granularity of ["grapheme", "word", "sentence"] as const) {
  const seg = new Intl.Segmenter("en", { granularity });
  const out: string[] = [];
  for (const s of seg.segment(text)) out.push(`${s.index}:${JSON.stringify(s.segment)}${granularity === "word" ? (s.isWordLike ? "w" : "-") : ""}`);
  console.log(granularity, out.join(" "));
}
const segs = new Intl.Segmenter("en", { granularity: "word" }).segment("The quick fox");
const c = segs.containing(5);
console.log(c === undefined ? "none" : `${c.index} ${c.segment} ${c.isWordLike} ${c.input}`, segs.containing(100) === undefined, segs.containing(-1) === undefined);
console.log([...new Intl.Segmenter("de", { granularity: "word" }).segment("Größe: 12,5 m.")].filter((s) => s.isWordLike).map((s) => s.segment).join("|"));
console.log([...new Intl.Segmenter().segment("ab")].length, JSON.stringify(new Intl.Segmenter("fr", { granularity: "sentence" }).resolvedOptions()), Intl.Segmenter.supportedLocalesOf(["fr-CA"]).join());
console.log(Intl.supportedValuesOf("calendar").includes("gregory"), Intl.supportedValuesOf("collation").includes("default"), Intl.supportedValuesOf("currency").includes("EUR"),
  Intl.supportedValuesOf("numberingSystem").includes("latn"), Intl.supportedValuesOf("timeZone").includes("Europe/Berlin"), Intl.supportedValuesOf("unit").includes("meter"));
