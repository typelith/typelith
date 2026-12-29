// Relational comparison over every pair of string representations (ASCII / UTF-16 / built at run time /
// sliced), prefixes, differing lengths, BMP above ASCII, surrogates (UTF-16 code unit order, not code point order).
function c3(a: string, b: string): string {
  return (a < b ? "<" : "") + (a > b ? ">" : "") + (a <= b ? "e" : "") + (a >= b ? "E" : "");
}
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function build(parts: string[]): string {
  let s = "";
  for (const p of parts) s += p;
  return s;
}
const base: string[] = [
  "", "a", "ab", "abc", "abd", "abcd", "B", "~", "\x7f", "\x00", "a\x00", "z",
  "é", "éa", "aé", "ÿ", "Ā", "Āa", "abĀ", "abÿ", "ࠀ", "中", "中x",
  "퟿", "", "￿", "�",
  "😀", "\ud83d", "\ude00", "😀a", "🌍", "a😀", "～",
  "abcdefghijklmnopqrstuvwxyz0123456789", "abcdefghijklmnopqrstuvwxyz0123456780", "abcdefghijklmnopqrstuvwxyz0123456789ā",
  "abcdefghijklmnopqrstuvwxyz0123456789Ā", "Ābcdefghijklmnopqrstuvwxyz0123456789",
];
// the same contents built at run time (concatenation), sliced out of a longer string, and as array-joined text
const built: string[] = [];
const sliced: string[] = [];
for (const s of base) {
  const h = s.length >> 1;
  built.push(build([s.slice(0, h), s.slice(h)]));
  sliced.push(("xx" + s + "yy").slice(2, 2 + s.length));
}
let out = "";
let sum = 0;
for (let i = 0; i < base.length; i++) {
  let row = "";
  for (let j = 0; j < base.length; j++) {
    const r = c3(base[i]!, base[j]!);
    if (r !== c3(built[i]!, base[j]!) || r !== c3(base[i]!, built[j]!) || r !== c3(built[i]!, built[j]!) ||
      r !== c3(sliced[i]!, base[j]!) || r !== c3(base[i]!, sliced[j]!) || r !== c3(sliced[i]!, built[j]!)) {
      row += "!";
    }
    sum += cmp(base[i]!, base[j]!) * (i + 1) * (j + 3);
    row += r.length;
    row += r.charAt(0);
  }
  out += row + "\n";
}
console.log(out);
console.log(sum);
const sorted = base.slice().sort();
console.log(JSON.stringify(sorted));
const sortedBuilt = built.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
console.log(JSON.stringify(sortedBuilt));
// long strings that differ only at the end, or only in length
let long1 = "";
let long2 = "";
for (let i = 0; i < 300; i++) { long1 += "ab"; long2 += "ab"; }
console.log(c3(long1, long2), c3(long1 + "a", long2), c3(long1, long2 + "Ā"), c3(long1 + "Ā", long2 + "z"), c3(long1 + "Ā", long2 + "ā"));
