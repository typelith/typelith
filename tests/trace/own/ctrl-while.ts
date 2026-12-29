// while loops with break and continue.
let i = 0;
let sum = 0;
while (i < 100) {
  i++;
  if (i % 3 === 0) continue;
  if (i > 50) break;
  sum += i;
}
console.log(i, sum);
let n = 1;
let steps = 0;
while (n < 1000000) {
  n *= 7;
  steps++;
}
console.log(n, steps);
let guard = 0;
while (true) {
  guard++;
  if (guard * guard > 200) break;
}
console.log(guard);
