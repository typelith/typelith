// A failed conversion must leave subsequent formatter calls usable.
const collation: Intl.CollatorOptions = {};
const segmentation: Intl.SegmenterOptions = {};
Reflect.set(collation, "caseFirst", "bad");
Reflect.set(segmentation, "granularity", "bad");
for (const attempt of [
  () => new Intl.DateTimeFormat("en", { timeZone: "Invalid/Zone" }).format(0),
  () => new Intl.NumberFormat("en", { minimumFractionDigits: 3, maximumFractionDigits: 1 }).format(1),
  () => new Intl.Collator("en", collation).compare("x", "y"),
  () => new Intl.PluralRules("en", { minimumSignificantDigits: 0 }).select(1),
  () => new Intl.Segmenter("en", segmentation).segment("a"),
  () => new Intl.DisplayNames("en", { type: "region" }).of("usa"),
]) {
  try { console.log(attempt()); } catch (e) { console.log((e as Error).name); }
}
const empty = new Intl.Segmenter("en").segment("");
console.log(empty.containing(0), [...empty].length);
const spans = new Intl.Segmenter("en").segment("🌱a");
console.log(spans.containing(-1), spans.containing(3), spans.containing(Infinity));
console.log(JSON.stringify(spans.containing(NaN)), JSON.stringify(spans.containing(1)));
console.log(JSON.stringify(new Intl.NumberFormat("en").formatToParts("invalid")));
