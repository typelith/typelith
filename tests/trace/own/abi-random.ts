// Math.random is seeded from the OS. Check its range, variation, mean and spread.
function main(): void {
  const n = 20000;
  let inRange = true;
  let sum = 0;
  let lo = 1;
  let hi = 0;
  const buckets: number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const seen = new Set<number>();
  for (let i = 0; i < n; i++) {
    const r = Math.random();
    if (!(r >= 0 && r < 1)) inRange = false;
    sum += r;
    if (r < lo) lo = r;
    if (r > hi) hi = r;
    buckets[Math.floor(r * 10)]!++;
    seen.add(r);
  }
  const mean = sum / n;
  console.log("in [0, 1):", inRange);
  console.log("mean near 0.5:", mean > 0.45 && mean < 0.55);
  console.log("spread:", lo < 0.01, hi > 0.99);
  console.log("every tenth used:", buckets.every((b) => b > n / 20));
  console.log("mostly distinct:", seen.size > n * 0.99);
  console.log("integer scaling:", Math.floor(Math.random() * 6) + 1 <= 6);
}
main();
