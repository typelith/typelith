// String additions: full Unicode case mapping (special casing, supplementary planes,
// Final_Sigma), at, replace / replaceAll with replacer functions, well-formedness,
// fromCodePoint, raw, concat; String() / Number() without arguments; unary minus on strings.
console.log("ﬀ".toUpperCase(), "ß".toUpperCase(), "𐐨".toUpperCase(), "𐐀".toLowerCase(), "ΑΣ".toLowerCase(), "Σ".toLowerCase(), "A᠎Σ".toLowerCase());
console.log("\u{1D4A2}Σ".toLowerCase(), "İ".toLowerCase().length, "ǅ".toUpperCase(), "ǅ".toLowerCase(), "ᾈ".toLowerCase(), "ᾀ".toUpperCase(), "ŉ".toUpperCase());
console.log("Hello Wörld ÆØÅ ĳ".toUpperCase(), "ΆΈΉ ДЖЯ Ꭰ".toLowerCase(), "abc".toLocaleUpperCase(), "ÀB".toLocaleLowerCase());
console.log("abc".at(-1), "abc".at(5), "a-b-c".replace("-", "+"), "a-b-c".replace("-", (m, o) => `[${m}${o}]`), "a-b-c".replaceAll("-", (m, o, s) => `${o}${s.length}`));
console.log("x$y".replace("$", "$$"), "abc".replace("b", "[$`|$&|$']"), "aaa".replaceAll("a", "$&$&"), "abc".replace("", "_"));
console.log("x".concat("y", "z"), "abc".toString(), "ab\uD800".isWellFormed(), "ab".isWellFormed(), "a\uDC00b".toWellFormed() === "a�b");
console.log(String.fromCodePoint(0x1f600, 65), String.fromCodePoint(), String.raw({ raw: ["a", "b", "c"] }, 1, 2, 3), String.raw({ raw: ["x"] }, 9));
console.log(JSON.stringify([String(), Number(), String(undefined), Number(undefined), String(null)]));
console.log(-"", Object.is(-"", -0), Object.is(-"0", -0), -"5", -" 7 ", +"  12  ");
try {
  String.fromCodePoint(-1);
} catch (e) {
  console.log((e as Error).name, (e as Error).message);
}
