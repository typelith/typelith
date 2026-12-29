// slice and substring with negative and out-of-range indices.
const s = "abcdefghij";
console.log(s.slice(2), s.slice(2, 5), s.slice(-3), s.slice(-3, -1), s.slice(5, 2), s.slice());
console.log(s.slice(0, 100), s.slice(-100, 3), s.slice(3, -100) === "");
console.log(s.substring(2), s.substring(2, 5), s.substring(5, 2), s.substring(-3, 2), s.substring(8, 100));
console.log(s.slice(1.7, 4.2), s.substring(NaN, 3));
const words: string[] = [];
let start = 0;
const t = "one two three";
for (let i = 0; i <= t.length; i++) {
  if (i === t.length || t[i] === " ") {
    words.push(t.slice(start, i));
    start = i + 1;
  }
}
console.log(words.join("|"));
