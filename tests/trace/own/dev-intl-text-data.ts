// @deviation: #39 — Segmenter word breaking has no dictionary (Chinese, Japanese, Thai follow the Unicode rules); DisplayNames has no name data for currency / calendar / dateTimeField (gives the code or undefined by fallback); supportedValuesOf calendar has only gregory, numberingSystem only the common decimal digits, collation lacks dict and phonetic
const words = (loc: string, s: string): string => {
  const out: string[] = [];
  for (const x of new Intl.Segmenter(loc, { granularity: "word" }).segment(s)) out.push(x.segment);
  return out.join("|");
};
console.log(words("zh", "我们今天去北京"), words("ja", "今日は良い天気です"), words("th", "สวัสดีครับ"), words("en", "don't stop"));
for (const type of ["currency", "calendar", "dateTimeField"] as const) {
  const code = type === "currency" ? "EUR" : type === "calendar" ? "gregory" : "month";
  console.log(type, new Intl.DisplayNames("en", { type }).of(code), new Intl.DisplayNames("de", { type, fallback: "none" }).of(code));
}
console.log(Intl.supportedValuesOf("calendar").join(), Intl.supportedValuesOf("numberingSystem").length, Intl.supportedValuesOf("currency").length,
  Intl.supportedValuesOf("collation").join(), Intl.supportedValuesOf("unit").length, Intl.supportedValuesOf("timeZone").indexOf("Asia/Shanghai") >= 0);
