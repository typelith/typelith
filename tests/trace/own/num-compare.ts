// Numeric comparisons including NaN and signed zeros.
console.log(1 < 2, 2 < 1, 2 <= 2, 3 >= 4, 5 > 4);
const nan = 0 / 0;
console.log(nan < 1, nan > 1, nan <= nan, nan >= nan, nan === nan, nan !== nan);
console.log(0 === -0, -0 < 0, Infinity > 1e308, -Infinity < -1e308);
console.log(0.1 + 0.2 === 0.3, Math.abs(0.1 + 0.2 - 0.3) < Number.EPSILON);
const xs = [3, -1, 4, 1, -5, 9, 2, 6];
let mx = -Infinity;
let mn = Infinity;
for (const x of xs) {
  if (x > mx) mx = x;
  if (x < mn) mn = x;
}
console.log(mx, mn);
const a = 5;
const b = 5.0;
console.log(a === b, a !== b);
