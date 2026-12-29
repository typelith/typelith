// Building large strings in loops.
let s = "";
for (let i = 0; i < 1000; i++) s += String(i % 10);
console.log(s.length, s.slice(0, 25), s.slice(-5));
let fizz = "";
for (let i = 1; i <= 30; i++) {
  if (i % 15 === 0) fizz += "FizzBuzz";
  else if (i % 3 === 0) fizz += "Fizz";
  else if (i % 5 === 0) fizz += "Buzz";
  else fizz += String(i);
  if (i < 30) fizz += " ";
}
console.log(fizz);
const parts: string[] = [];
for (let i = 0; i < 50; i++) parts.push(i.toString(16));
const big = parts.join("");
console.log(big.length, big);
let nested = "x";
for (let i = 0; i < 10; i++) nested = "(" + nested + ")";
console.log(nested);
