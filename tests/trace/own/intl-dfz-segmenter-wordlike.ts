// Intl differential (dfz): Segmenter word granularity. isWordLike follows the segment's first character (letters / digits), so an emoji
// with a skin-tone modifier or a bare ZWJ is not word-like; Hangul never joins the Latin / Cyrillic / Arabic letter next to it, and
// "Mr." before Hangul is split. No CJK dictionary or Thai input: those scripts need the dictionary Node ships (see dev-intl-text-data).
const samples = [
  "👍🏽", "a-b👍🏽. Don't", "Zürich ‍ can't", "👨‍👩‍👧‍👦 🇯🇵 🇺🇸🇬🇧 ❤️", "é ä", "World!Mr.한국어e.g.  Fine.\"اللغة العربيةhello", "  한국어helloмир\n ",
  "İstanbul Hello. Yes?U.S.A.한국어\n", "Dr. naïveहिन्दी😀 مرحبا  İstanbul한국어", ") 한국어naïveмир 」İstanbul １２３", "한국어 한국어123 123한국어 한.국어 한'국어",
  "ㅎㅏㄴ 한글 한", "3.14 1,000 x@y.com http://a.b/c?d=e",
];
for (const loc of ["en", "de", "fr", "ru", "ar", "ko"]) {
  for (const s of samples) {
    const out: string[] = [];
    for (const x of new Intl.Segmenter(loc, { granularity: "word" }).segment(s)) out.push(`${x.index}:${x.segment}:${x.isWordLike === true ? 1 : 0}`);
    console.log(loc, JSON.stringify(s), JSON.stringify(out));
  }
}
