// Intl differential (dfz): ListFormat.formatToParts keeps every element as its own part even when the list pattern has no separator
// between them (zh / ja unit lists), and has no part for an empty element. Expectations are Node 26's output.
const items = [["中文", "42", "", "İstanbul"], ["a", "b"], ["a", "", "b"], ["a"], [], ["x", "y", "z"], ["", ""], ["one", ""]];
for (const loc of ["en", "zh-Hans", "zh-Hant", "ja", "ko", "de", "fr", "es", "ru", "ar"]) {
  for (const type of ["conjunction", "disjunction", "unit"] as const) {
    for (const style of ["long", "short", "narrow"] as const) {
      const f = new Intl.ListFormat(loc, { type, style });
      for (const l of items) console.log(loc, type, style, JSON.stringify(l), JSON.stringify(f.formatToParts(l)), JSON.stringify(f.format(l)));
    }
  }
}
