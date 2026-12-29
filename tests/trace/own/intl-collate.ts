// String.prototype.localeCompare and Intl.Collator (ICU4X): ICU root collation of ASCII (punctuation < digits < letters, compare without case first, then lowercase first; control characters ignorable),
// numeric, sensitivity. Characters beyond ASCII are in intl-localecompare-non-ascii
const pairs = [["a", "B"], ["a", "A"], ["A", "a"], ["ab", "Ab"], ["Ab", "ab"], ["aB", "Ab"], ["a", "a\u0000"], ["a b", "ab"], ["a-b", "ab"], ["abc", "ABD"], ["item10", "item9"],
  ["", "a"], ["", ""], ["Z", "a"], ["_", "-"], ["1", "a"], ["10", "9"], ["010", "10"], ["a1b", "a01b"], ["x2", "x10"], ["A1", "a1"], ["!", "~"], ["$", "0"], ["a\tb", "a b"],
  ["abc", "abc"], ["abc", "abcd"], ["Apple", "apple"], ["apple", "Apple"], ["APPLE", "apple"], ["a.b", "a,b"], ["(", "["], ["\u007f", ""], ["a\u0001b", "ab"]];
for (const p of pairs) {
  const a = p[0]!, b = p[1]!;
  console.log(JSON.stringify(p), a.localeCompare(b), a.localeCompare(b, "en"), a.localeCompare(b, "zh-CN"), new Intl.Collator("en", { numeric: true }).compare(a, b),
    new Intl.Collator("en", { sensitivity: "base" }).compare(a, b), new Intl.Collator("en", { sensitivity: "accent" }).compare(a, b),
    new Intl.Collator("en", { sensitivity: "case" }).compare(a, b), a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
}
// total order of printable ASCII
let all = "";
for (let c = 32; c < 127; c++) all += String.fromCharCode(c);
console.log(JSON.stringify(all.split("").sort((x, y) => x.localeCompare(y)).join("")));
const words = ["banana", "Apple", "apple", "cherry", "_x", "10", "9", "Zeta", "alpha", "Alpha", "a-b", "ab", "a b", "file10.txt", "file2.txt", "File1.txt", "zebra", "Ångström"];
console.log(words.slice(0, 17).sort((a, b) => a.localeCompare(b)).join(","));
console.log(words.slice(0, 17).sort(new Intl.Collator("en", { numeric: true }).compare).join(","));
