// String.prototype.normalize against Node: the four forms over a sweep of code points and sequences, unpaired surrogates, errors.
const forms = ["NFC", "NFD", "NFKC", "NFKD"];

function hex(s: string): string {
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i).toString(16));
  return out.join(" ");
}

function hash(h: number, s: string): number {
  let x = h;
  for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 16777619) >>> 0;
  return x;
}

for (const s of ["", "plain ascii", "é", "e\u0301", "\u1e9b\u0323", "ﬁ①Å", "각", "\u1100\u1161\u11a8", "s\u0307\u0323", "한글 ガ", "\u{1d15e}", "\u{2f800}"]) {
  console.log(hex(s.normalize()), "|", forms.map((f) => hex(s.normalize(f))).join(" | "));
}

// unpaired surrogates stay where they are
console.log(hex("a\ud800e\u0301\udc00\u0301\ud800".normalize("NFC")), hex("\udc00\ud800é".normalize("NFD")));

// Unicode 18 assigned these; Node 26 has the tables of Unicode 17. Every other code point is the same in both.
const newer = [
  [0x558, 0x558], [0x58b, 0x58c], [0x5c8, 0x5c9], [0x1ade, 0x1adf], [0x1aec, 0x1af0], [0x209d, 0x209f], [0x107bb, 0x107bf], [0x10ecb, 0x10ecf],
  [0x10ef0, 0x10ef9], [0x1b123, 0x1b126], [0x1d127, 0x1d128], [0x1d250, 0x1d281], [0x1d6a6, 0x1d6a6], [0x1df95, 0x1dfff],
];

for (const form of forms) {
  let h = 2166136261;
  let changed = 0;
  for (let cp = 0x80; cp < 0x30000; cp += cp < 0x3400 || (cp >= 0xf900 && cp < 0x12000) ? 1 : 7) {
    if (cp >= 0xd800 && cp < 0xe000) continue;
    if (newer.some(([from, to]) => cp >= from! && cp <= to!)) continue;
    const s = "a" + String.fromCodePoint(cp) + "\u0323\u0301";
    const n = s.normalize(form);
    if (n !== s) changed++;
    h = hash(h, n);
  }
  console.log(form, changed, h.toString(16));
}

const long = "Crème brûlée ".repeat(1000);
console.log(long.normalize("NFD").length, long.normalize("NFD").normalize() === long);
console.log("x".normalize(undefined));
for (const bad of ["nfc", "", "NFX"]) {
  try {
    console.log("é".normalize(bad));
  } catch (e) {
    if (e instanceof RangeError) console.log(e.name, e.message);
  }
}

// toLocaleUpperCase / toLocaleLowerCase keep unpaired surrogates too, in the languages with their own rules and in the others.
// The Greek final sigma looks at the letters around it: a surrogate is none, so the word ends there.
for (const lang of ["tr", "az", "lt", "el", "en-US", "de"]) {
  for (const s of ["\u0391\u03a3\ud800", "\u0391\ud800\u03a3", "I\u0300", "J\u0303", "\u00cc", "I\ud800\u0300", "i\u0307", "i\ud800\u0307", "I\u0307", "\u03ac\u03b9", "\u03ac\ud800\u03b9", "\uac01\u{1f1e9})4\u30a2\udc00\u1037", "a\ud800", "\udc00i\u0307I\u0130\ud800", "\u039f\u0394\u039f\u03a3\ud800", "\u039f\u03a3\udc00\u0391", "\ud800\u03a3", "I\ud800\u0307", "\u0301\ud800\u0391\u0301 \ud83d\ude00"]) {
    console.log(lang, hex(s.toLocaleUpperCase(lang)), "|", hex(s.toLocaleLowerCase(lang)));
  }
}

// different unpaired surrogates are different strings to localeCompare; canonical equivalents still compare equal
const collator = new Intl.Collator("en");
console.log(Math.sign("\ud800".localeCompare("\udc00")), Math.sign(collator.compare("a\udc00", "a\ud800")), "\ud800".localeCompare("\ud800"));
console.log(collator.compare("\u00e9\ud800", "e\u0301\ud800"));
// an unpaired surrogate against U+FFFD itself, both ways
console.log(Math.sign(collator.compare("\ud800", "\ufffd")), Math.sign(collator.compare("\ufffd", "\ud800")), Math.sign("a\udc00".localeCompare("a\ufffd")));
