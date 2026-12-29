function* gen(n: number): Generator<number> {
  try {
    for (let i = 0; i < n; i++) yield i;
  } finally {
    console.log('cleanup', n);
  }
}
let total = 0;
for (const v of gen(5)) {
  if (v === 3) break;
  total += v;
}
console.log('total', total, [...gen(2)].join(','));
function firstOver(xs: Iterable<number>, k: number): number {
  for (const x of xs) if (x > k) return x;
  return -1;
}
console.log(firstOver(new Set([1, 5, 9]), 4), firstOver(gen(3), 10));
async function step(k: number): Promise<number> {
  try {
    const v = await Promise.resolve(k);
    if (v > 1) throw new Error('async ' + v);
    return v;
  } catch (e) {
    return -k;
  } finally {
    console.log('async finally', k);
  }
}
step(1).then((v) => console.log('step1', v));
step(2).then((v) => console.log('step2', v));
export {};
