// String operations across the runtime's three representations: ASCII and UTF-16 literals, and UTF-8 strings
// (decoded text), mixed pairwise. Also one-unit strings (resident), empty sides of concat, lone surrogates, and the
// string builder's ASCII / wide switch (replace, JSON, repeat / pad with ASCII and non-ASCII fillers).
const dec = new TextDecoder();
const enc = new TextEncoder();
function utf8(s: string): string {
  return dec.decode(enc.encode(s));
}
const plain: string[] = ["", "a", "abc", "aaaab", "é", "aé", "éa", "a😀é", "Σ", "straße", "ı", "한국", "ab".repeat(40) + "abc"];
const all: string[] = [];
const kinds: string[] = [];
for (const s of plain) {
  all.push(s);
  kinds.push("lit");
  all.push(utf8(s));
  kinds.push("utf8");
  all.push(s.split("").join(""));
  kinds.push("built");
}
let line = "";
let h = 0;
for (let i = 0; i < all.length; i++) {
  const a = all[i] as string;
  for (let j = 0; j < all.length; j++) {
    const b = all[j] as string;
    const c = a + b;
    const facts = [a === b ? 1 : 0, a < b ? 1 : 0, a.indexOf(b), a.indexOf(b, 1), a.lastIndexOf(b), a.includes(b) ? 1 : 0,
      a.startsWith(b) ? 1 : 0, a.endsWith(b) ? 1 : 0, c.length, c.indexOf(b), c.lastIndexOf(a)];
    for (const f of facts) h = (h * 31 + f + 7) | 0;
    if (i % 3 === 0 && j % 3 === 1) line += facts.join(",") + ";";
  }
}
console.log("pairs", h, line.length);
console.log(line.slice(0, 400));
const m = new Map<string, number>();
for (let i = 0; i < all.length; i++) m.set(all[i] as string, i);
console.log("map", m.size, plain.map((s) => m.get(utf8(s))).join(","));
for (const s of all) {
  if (s.length > 12) continue;
  console.log(JSON.stringify([s, s.toUpperCase(), s.toLowerCase(), s.slice(1), s.slice(0, 1), s.charAt(1), s.at(-1) ?? "-",
    s.padStart(6, "*"), s.padEnd(5, "é"), s.repeat(2), s.split("a"), s.replaceAll("a", "<é>"), s.replace("é", "e")]));
}
// one-unit strings and identity: charAt / slice / fromCharCode of ASCII units, concat with ""
const x = "xyz";
console.log(x.charAt(0) === "x", x.slice(1, 2) === String.fromCharCode(121), (x + "") === x, ("" + x) === x, x.slice(0) === x);
// lone surrogates stay code units
const lone = "a\ud800b\udc00";
console.log(lone.length, lone.indexOf("\ud800"), lone.lastIndexOf("\udc00"), (lone + "\udc00").indexOf("𐀀"),
  JSON.stringify(lone.toUpperCase()), lone.charCodeAt(1).toString(16));
// a long text and a repetitive needle (the unit search falls back to KMP)
const hay = "é".repeat(500) + "éb";
console.log(hay.indexOf("é".repeat(30) + "b"), hay.lastIndexOf("éé"), hay.includes("bé"));
const asciiHay = "a".repeat(3000) + "b";
console.log(asciiHay.indexOf("a".repeat(100) + "b"), asciiHay.indexOf("ab", 2900), asciiHay.indexOf("c"));
// the string builder: ASCII runs from a wide source, then a wide run
let parts = "";
for (let i = 0; i < 20; i++) parts += i % 7 === 0 ? "é" : String(i);
console.log(parts, parts.replaceAll("1", "[" + "é" + "]").length, JSON.stringify({ k: parts, e: "\u0001é\"" }));
console.log("-".repeat(10), "é".repeat(3), "".padStart(3, "ab"), "x".padEnd(4, "😀"));
