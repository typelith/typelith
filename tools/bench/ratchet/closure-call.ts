// Alternate escaping closures with private mutable state at one call site.
function counter(step: number): () => number {
  let n = 0;
  return () => (n += step);
}
const ticks = [counter(1), counter(3), counter(-2), counter(7)];
let sum = 0;
for (let i = 0; i < 500000; i++) sum += ticks[i & 3]!();
console.log(sum);
