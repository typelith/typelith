// BMP characters beyond ASCII.
const s = "héllo wörld — ñ ü 中文 ☃";
console.log(s, s.length);
console.log(s.charCodeAt(1), s.charCodeAt(s.length - 1), s.indexOf("中"), s[s.length - 1]);
console.log(s.toUpperCase());
console.log("日本語".split("").join(","), "日本語".slice(1), "日本語" < "中文");
let codes = "";
for (const ch of "αβγ") codes += `${ch.charCodeAt(0)} `;
console.log(codes);
console.log("€".length, "€" === "€", "\u{4e2d}");
