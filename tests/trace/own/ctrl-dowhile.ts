// do-while executes its body at least once.
let i = 10;
do {
  console.log("body", i);
  i++;
} while (i < 10);
let digits = 0;
let n = 987654;
do {
  digits++;
  n = Math.floor(n / 10);
} while (n > 0);
console.log(digits);
let k = 0;
do {
  k++;
  if (k === 2) continue;
  if (k === 5) break;
  console.log("k", k);
} while (k < 10);
console.log("end", k);
