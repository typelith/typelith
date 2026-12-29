// length, indexing, charAt, charCodeAt, codePointAt.
const s = "Hello, World";
console.log(s.length, s[0], s[4], s[s.length - 1], s[100], s[-1]);
console.log(s.charAt(1), s.charAt(100) === "", s.charCodeAt(0), s.charCodeAt(7), s.charCodeAt(100));
console.log(s.codePointAt(0), s.codePointAt(99));
let rev = "";
for (let i = s.length - 1; i >= 0; i--) rev += s[i];
console.log(rev);
let upper = 0;
for (let i = 0; i < s.length; i++) {
  const c = s.charCodeAt(i);
  if (c >= 65 && c <= 90) upper++;
}
console.log(upper);
const e = "";
console.log(e.length, e[0], e.charAt(0) === "");

const pair = "😀!";
for (const i of [0, 1.5, 1, -1, 2, 3, NaN, Infinity]) {
  const unit = pair[i];
  console.log(i, unit?.charCodeAt(0));
}
