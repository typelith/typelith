// Generates tests/hangul-cases.txt: Node (V8 + ICU) word segmentation of every string of 1..3 tokens drawn from Hangul, Katakana and
// their neighbours (the Hangul-as-Katakana substitution must not glue Hangul to real Katakana).
//   node crates/lith-intl/tests/gen-hangul.mjs > crates/lith-intl/tests/hangul-cases.txt
// Rows of pattern ID and JSON input followed by the ordered UTF-16 index:wordLike patterns.
// (compat Jamo, ExtendNumLet and Extend / ZWJ after Hangul are other differences from V8, out of this item; see the Extend rows below)
const toks = ["한", "아", "ア", "ｱ", "ー", "・", "a", "国", "1", " ", ".", "'"];
const seg = new Intl.Segmenter("en", { granularity: "word" });
const rows = [];
const walk = (s, d) => {
  if (s !== "") rows.push(s);
  if (d < 3) for (const t of toks) walk(s + t, d + 1);
};
walk("", 0);
// Extend / ZWJ between Hangul and Katakana: only the boundaries are pinned (V8 reports such a Hangul + Extend segment as not word-like)
for (const h of ["한", "아"]) for (const k of ["ア", "ｱ", "ー"]) for (const e of ["\u0301", "\u200d"]) { rows.push(h + e + k, k + e + h, h + k + e, k + h + e); }
// (two adjacent ideographs need the CJK dictionary lith does not ship: dev-intl-text-data)
const cases = [];
const patterns = new Map();
for (const s of rows.filter(r => !r.includes("国国"))) {
  const pattern = [...seg.segment(s)].map(x => {
    if (s.slice(x.index, x.index + x.segment.length) !== x.segment) throw Error(s);
    return `${x.index}:${Number(x.isWordLike)}`;
  }).join(",");
  if (!patterns.has(pattern)) patterns.set(pattern, patterns.size);
  cases.push(patterns.get(pattern) + ":" + JSON.stringify(s));
}
for (let i = 0; i < cases.length; i += toks.length) console.log(cases.slice(i, i + toks.length).join("\t"));
for (const p of patterns.keys()) console.log(p);
