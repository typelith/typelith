// String comparison is by UTF-16 code units.
console.log("a" < "b", "b" < "a", "abc" < "abd", "abc" < "ab", "" < "a", "a" <= "a");
console.log("Z" < "a", "10" < "9", "apple" > "Apple", "abc" >= "abc", "abc" > "abc");
const sa: string = "a";
const sb: string = "b";
const empty: string = "";
console.log(sa === "a", sa !== sb, "ab" === sa + sb, empty === "");
const words = ["pear", "Apple", "banana", "apple", "Banana", "cherry"];
let min = words[0]!;
for (const w of words) if (w < min) min = w;
console.log(min);
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
console.log(cmp("x", "y"), cmp("y", "x"), cmp("same", "same"));
console.log("é" > "z", "ÿ" < "Ā");
