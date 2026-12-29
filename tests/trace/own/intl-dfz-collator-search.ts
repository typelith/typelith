// Intl differential (dfz): Collator usage "search" compares with the root search collation, without the language's sort tailoring
// (zh pinyin order, ar script order, ...). Expectations are Node 26's output.
const words = ["a", "A", "ä", "z", "中", "文", "أ", "ب", "я", "ф", "ﬁ1", "1", "10", "2", "あ", "ア", "한", "é", "e", "-", " "];
// de is left out: CLDR gives German a search tailoring (ä is a primary difference from a) that icu_collator_data 2.4 does not ship.
for (const loc of ["en", "zh-Hans", "zh-Hant", "ja", "ko", "fr", "es", "ru", "ar"]) {
  for (const sensitivity of ["base", "accent", "case", "variant"] as const) {
    const sort = new Intl.Collator(loc, { sensitivity }).compare;
    const search = new Intl.Collator(loc, { usage: "search", sensitivity }).compare;
    console.log(loc, sensitivity, JSON.stringify(words.slice().sort(sort)), JSON.stringify(words.slice().sort(search)));
    const row: number[] = [];
    for (const a of words) for (const b of words) row.push(search(a, b));
    console.log(loc, sensitivity, row.join(""));
  }
  const c = new Intl.Collator(loc, { usage: "search" });
  console.log(loc, c.compare("ﬁ1", "中أ"), c.compare("a", "中"), c.compare("ﬁ", "أ"), JSON.stringify(c.resolvedOptions()));
}
