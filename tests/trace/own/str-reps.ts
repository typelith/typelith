// Three string representations: ASCII, valid text with non-ASCII (UTF-8 representation) and strings with lone surrogates (UTF-16 representation) mixed together,
// all operations work by code units with the same results as V8.
const ascii = "hello world";
const latin = "café";
const cjk = "你好世界";
const emoji = "a\u{1F600}b";
const lone = "x\ud83dy";
const empty = "";
function show(s: string): string {
  let out = s.length + ":";
  for (let i = 0; i < s.length; i++) out += s.charCodeAt(i).toString(16) + " ";
  return out;
}
const all: string[] = [empty, ascii, latin, cjk, emoji, lone, "ÿ", "\u0080", "z"];
for (const s of all) console.log(show(s));
// concatenation: every pair
for (const a of all) for (const b of all) console.log(show(a + b));
// equality holds without conversion after concatenation; equal strings built in different ways
const built = String.fromCharCode(0x4f60, 0x597d) + "世界";
console.log(built === cjk, built.length, show(built));
const fromSlice = ("--" + cjk).slice(2);
console.log(fromSlice === cjk, fromSlice === built, cjk === fromSlice);
console.log(("ab" + "c") === "abc", "abc" === String.fromCharCode(97, 98, 99), latin === "caf" + "é");
console.log(lone === "x" + "\ud83d" + "y", ("\ud83d" + "\ude00") === "\u{1F600}", ("a" + "\ud83d" + "\ude00" + "b") === emoji);
// slices: an ASCII piece cut from a non-ASCII string must equal the ASCII string (invariant)
const mixed = "abc你def";
console.log(mixed.slice(0, 3) === "abc", mixed.slice(4) === "def", mixed.slice(3, 4) === "你", show(mixed.slice(2, 5)));
console.log(mixed.substring(1, 2), mixed.charAt(3), mixed[3], mixed[100] === undefined);
console.log(emoji.slice(1, 2) === "\ud83d", show(emoji.slice(1, 2)), show(emoji.slice(2)));
// comparison: code unit order (the difference between U+E000 and supplementary plane characters)
const order: string[] = ["", "\u{10000}", "a", "ab", "", "é", "￿", "b", lone, "你"];
order.sort();
for (const s of order) console.log(show(s));
console.log("" < "\u{10000}", "\u{10000}" < "", "abc" < "abd", "abc" < "ab", "ab" <= "ab", "é" > "z", "a" >= "你");
// search
console.log(mixed.indexOf("你"), mixed.indexOf("def"), mixed.indexOf("x"), mixed.indexOf(""), mixed.indexOf("", 100), ascii.indexOf("你"), ascii.indexOf("world"), ascii.indexOf("o", 5));
console.log(cjk.indexOf("世"), cjk.includes("好世"), cjk.startsWith("你"), cjk.endsWith("界"), mixed.lastIndexOf("d"), mixed.split("你").join("|"));
// Map / Set: equal content from different origins is the same key
const m = new Map<string, number>();
for (let i = 0; i < all.length; i++) m.set(all[i] as string, i);
console.log(m.get(built), m.get("he" + "llo world"), m.get("caf" + "é"), m.get("x\ud83d" + "y"), m.get("nope"), m.size);
const set = new Set<string>();
set.add(cjk); set.add(built); set.add(fromSlice); set.add("abc"); set.add(mixed.slice(0, 3));
console.log(set.size);
// truthiness, typeof, join, case, number conversion (through host imports with Borrow<string>)
console.log(empty ? 1 : 0, latin ? 1 : 0, cjk ? 1 : 0, typeof cjk, typeof latin);
console.log(["a", cjk, latin, lone].join("-").length, ["x", "y"].join(""), [cjk, cjk].join("é") === cjk + "é" + cjk);
console.log(latin.toUpperCase(), "straße".toUpperCase(), "ABC".toLowerCase(), cjk.toUpperCase() === cjk);
console.log(parseFloat("3.5"), parseInt("42"), Number("12"), parseFloat("é1"), (12.5).toString(), (255).toString(16));
// narrowing and method dispatch through unknown
const u: unknown[] = [ascii, cjk, lone, 1, null];
for (const x of u) {
  if (typeof x === "string") console.log(x.length, (x as string).charCodeAt(0));
  else console.log(x);
}
// repeat, pad, trim
console.log(show("é".repeat(3)), show("ab".repeat(2)), "x".padStart(3, "你").length, show(" 你 ".trim()));
// JSON, templates
console.log(JSON.stringify({ k: cjk, l: latin, e: emoji }), JSON.parse('"\\u4f60"') === "你", `${cjk}${1}${latin}`.length);
// comparison with single-character / empty literals (the inlined path): every representation and non-strings
const lits: unknown[] = ["a", "", "ab", "é", "你", 1, null, undefined, true, String.fromCharCode(97), "xa".slice(1), "a".slice(1)];
for (const v of lits) console.log(v === "a", v !== "a", "a" === v, v === "", "" === v, v === "é");
function eqVar(s: string, t: string): boolean { return s === t; }
console.log(eqVar("a", "b"), eqVar("a", "x" + "a".slice(0)), eqVar("a", "xa".slice(1)), eqVar("", "a".slice(1)));
let cur: string | null = null;
console.log(cur === "a");
cur = "a";
console.log(cur === "a", cur !== "b");
