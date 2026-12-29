// The word segmenter treats Hangul as its own class that joins only Hangul, also next to real Katakana (the Hangul →
// Katakana substitution used for segmentation must not glue them): "한ア" is ["한", "ア"], "아ア한" is ["아", "ア", "한"]. Boundaries
// across Extend / ZWJ ride on the cluster they follow. Expected output is V8 (Node 26) with locale en / de / ko.
const samples = [
  "한ア", "아ア한", "한ｱ", "ｱ한", "한ー", "ー한", "한・ア", "ア・한", "한アア", "ア한한", "한한ア", "ア한ア한", "한 ア", "한a", "a한", "한1", "한.ア",
  "한国", "국Hello", "Hello국", "한́ア", "ア́한", "한‍ア", "ア‍한", "한ア́", "ア한́", "한한ア아", "ア아ア",
];
for (const loc of ["en", "de", "ko"]) {
  for (const s of samples) {
    const out: string[] = [];
    for (const x of new Intl.Segmenter(loc, { granularity: "word" }).segment(s)) out.push(`${x.index}:${x.segment}`);
    console.log(loc, JSON.stringify(s), JSON.stringify(out));
  }
}

// jamo letters join like any letter; a syllable and "_" are apart; no break before a South-East Asian mark; Ⓜ is a word
const words = new Intl.Segmenter("en", { granularity: "word" });
for (const s of ["a\u11a8", "a\u3131", "a\uffa1", "\u11a8_", "\uac00_", "_\uac00", "a\uac00", "a\u17b8", "a\u1039", "_\u17b8", "\u5b57\u0903", " \u17b8", "\n\u17b8", "\u24c2", "a\u00a0\u0e33", " \u0eb3"]) {
  console.log(JSON.stringify(Array.from(words.segment(s), (x) => [x.segment, x.isWordLike])));
}
