// Array.prototype.join writes straight into a string allocated at the final length: ASCII / non-ASCII elements and separators, empty strings, single characters,
// undefined / null, number conversion, the result then used in comparison, concatenation and as a Map key (hash).

const parts = ["ab", "", "c", "def"];
const out: string[] = [];
out.push(parts.join(","), parts.join(""), parts.join("--"), ["", ""].join(""), ["", ""].join("x"));
out.push(["é", "a"].join(""), ["a", "b"].join("—"), ["日本", "語"].join("·"), ["x"].join("é"));
out.push([1, undefined, null, 2.5, -0].join("|"), ([] as string[]).join(","), ["z"].join(","));
const big: string[] = [];
for (let i = 0; i < 300; i++) big.push(String.fromCharCode(97 + (i % 26)));
const joined = big.join("");
const m = new Map<string, number>();
m.set(["k", "e", "y"].join(""), 1);
console.log(out.join(" / "));
console.log(joined.length, joined.slice(0, 30), joined === big.join(""), m.get("key"), ["a", "b"].join("") === "ab");
console.log(["😀", "x"].join("").length, ["a", "😀"].join("-").charCodeAt(2));
