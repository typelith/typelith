// Compound assignments retain the receiver and index evaluated before the RHS.
interface Box { x: number; s: string; }
function objects(): void {
  const old: Box = { x: 10, s: "old" };
  const p: Box = { x: 100, s: "new" };
  let o = old;
  const result = o.x += (o = p, 1);
  console.log(result, old.x, p.x, o === p);
  o = old;
  console.log(o.s += (o = p, "!"), old.s, p.s);
  o = old;
  console.log(o.x &&= (o = p, 7), old.x, p.x);
}
function arrays(): void {
  const old = [10, 20];
  const p = [100, 200];
  let a = old;
  let i = 0;
  const result = a[i]! += (a = p, i = 1, 3);
  console.log(result, old[0], old[1], p[0], p[1], i);
  a = old;
  i = 0;
  // The receiver is saved before even the index expression runs.
  console.log(a[(a = p, i)]! += 2, old[0], p[0]);
}
class Counter {
  x = 4;
}
function classes(): void {
  const old = new Counter();
  const p = new Counter();
  let o = old;
  console.log(o.x *= (o = p, 3), old.x, p.x);
}
objects();
arrays();
classes();
