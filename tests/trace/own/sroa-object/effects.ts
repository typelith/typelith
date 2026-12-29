let calls = 0;
function watch(n: number): () => number {
  const p = { get x() { calls++; return n + calls; } };
  return () => p.x;
}
function mutable(n: number): () => number {
  const p = { x: n };
  const read = () => p.x;
  p.x++;
  return read;
}
class Leaks {
  x: number;
  constructor(n: number) { this.x = n; kept.push(this); }
}
const kept: Leaks[] = [];
function check(n: number): void {
  const p = new Leaks(n);
  const map = new WeakMap<object, number>();
  map.set(p, n);
  kept[0]!.x++;
  console.log(p === kept[0], map.get(kept[0]!), p.x);
}
function guarded(n: number): number {
  const p = { x: n };
  try {
    p.x = n + 1;
    if (n < 0) throw new Error("negative");
    p.x = 42;
  } catch { return p.x; }
  return p.x;
}
function* steps(n: number): Generator<number, void, unknown> {
  const p = { x: n };
  const read = () => p.x;
  yield read();
  p.x++;
  yield read();
}
const read = watch(10);
console.log(calls, read(), read(), calls, mutable(5)());
check(7);
console.log(guarded(-3), guarded(3));
const iter = steps(9);
console.log(iter.next().value, iter.next().value);
