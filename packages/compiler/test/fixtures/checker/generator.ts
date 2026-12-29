function* range(n: number): Generator<number, void, unknown> {
  for (let i = 0; i < n; i++) yield i;
}
function* both(): Generator<number, void, unknown> {
  yield* range(2);
  yield 10;
}
let total = 0;
for (const v of both()) total += v;
console.log(total);
