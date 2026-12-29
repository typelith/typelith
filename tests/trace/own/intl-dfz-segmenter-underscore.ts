// Intl differential: Segmenter word granularity. isWordLike is true when any code point of the segment is a letter or a digit
// (UAX #29 WB13b joins "_" to the letter / digit after it: "_foo", "_1", "__init__" are one word-like segment); a lone "_" is not.
// The earlier cases stay: a combining mark after a letter is still word-like, an emoji with a modifier / ZWJ is not, Hangul splits off.
const samples = [
  "_foo", "_1", "__init__", "_", "a_b _ c", "x = _foo + _123;", "snake_case_name", "é", "́e", "\u{1F600}‍\u{1F469}", "\u{1F44D}\u{1F3FD}",
  "_ _", "foo__",
];
for (const loc of ["en", "de", "ru", "ar", "ko"]) {
  for (const s of samples) {
    const out: string[] = [];
    for (const x of new Intl.Segmenter(loc, { granularity: "word" }).segment(s)) out.push(`${x.index}:${x.segment}:${x.isWordLike === true ? 1 : 0}`);
    console.log(loc, JSON.stringify(s), JSON.stringify(out));
  }
}
