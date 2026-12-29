// (Segmenter check): isWordLike follows ICU's word rule status, not "any alphanumeric code point". Superscript / fraction /
// circled digits (No, not Word_Break Numeric) are not word-like; an ExtendNumLet run ("__", "‿‿") joined by WB13a is; letter numbers
// (Nl, Alphabetic) and other scripts' decimal digits are. No CJK / Thai input: those need the dictionary Node ships.
const samples = [
  "²", "x²", "²x", "½", "①", "³⁴", "x ² y", "__", "___", "_", "_ _", "‿", "‿‿", "a‿b", "Ⅻ", "ⅻ", "٣٤", "٣", "𝟙", "１２", "12.5", "1_2",
  "a·b", "á", "_́", "́", "x__", "$", "$5", "#1", "a.b", "3,000", "٫", "e²", "H₂O", "℃", "™", "ª", "º", "ℵ",
];
for (const loc of ["en", "de"]) {
  for (const s of samples) {
    const out: string[] = [];
    for (const x of new Intl.Segmenter(loc, { granularity: "word" }).segment(s)) out.push(`${x.index}:${x.segment}:${x.isWordLike === true ? 1 : 0}`);
    console.log(loc, JSON.stringify(s), JSON.stringify(out));
  }
}
