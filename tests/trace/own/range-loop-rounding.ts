// Loop-header ranges whose bound is computed in f64 (found by tools/smt): the derived-induction bound
// h + c × n rounded c × n down (3 × 3002399751580331 = 2^53 + 1 → 2^53), so p's range ended at 2^53 − 10 while
// p reaches 2^53 − 9, and range-compare folded `p <= 9007199254740982` to true.
function derived(): void {
  let p = -10;
  for (let i = 0; i < 3; i++) p = p + 3002399751580331;
  console.log(p, p <= 9007199254740982, p === 9007199254740983);
}
derived();

// The trip count with a span past 2^53: q from -2^53 + 1 to 2^53 − 1 would round the span; the bound must stay
// unknown rather than one short. Only the arithmetic is exercised here (the loop runs a few times).
function span(): void {
  let q = -9007199254740991;
  let r = 0;
  while (q < 9007199254740991) {
    r = r + 1;
    q = q + 4503599627370496;
  }
  console.log(q, r, r <= 4);
}
span();

// Ordinary loops keep their ranges (the folds below are still exact).
function ordinary(): void {
  let s = 0;
  let k = 5;
  for (let i = 0; i < 10; i++) k = k + 2;
  for (let i = 0; i < 100; i++) s = s + (i & 7);
  console.log(k, k <= 25, s);
}
ordinary();
