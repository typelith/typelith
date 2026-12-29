// for-of over strings.
let out = "";
for (const ch of "abc") out = ch + out;
console.log(out);
let vowels = 0;
for (const c of "the quick brown fox jumps over the lazy dog") {
  if ("aeiou".includes(c)) vowels++;
}
console.log(vowels);
const counts: number[] = [];
for (let i = 0; i < 26; i++) counts.push(0);
for (const c of "mississippi") {
  const k = c.charCodeAt(0) - 97;
  counts[k] = counts[k]! + 1;
}
let summary = "";
for (let i = 0; i < 26; i++) if (counts[i]! > 0) summary += `${String.fromCharCode(97 + i)}${counts[i]}`;
console.log(summary);
for (const c of "") console.log("never", c);
