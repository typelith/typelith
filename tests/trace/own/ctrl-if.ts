// if / else if / else chains and nested conditions.
function classify(n: number): string {
  if (n < 0) {
    return "negative";
  } else if (n === 0) {
    return "zero";
  } else if (n < 10) {
    return "small";
  } else {
    if (n % 2 === 0) return "big-even";
    else return "big-odd";
  }
}
const inputs = [-5, 0, 3, 10, 11, -0, NaN];
for (const n of inputs) console.log(n, classify(n));
let x = 3;
if (x > 2) x = x * 10;
if (x > 100) x = 0;
else x = x + 1;
console.log(x);
