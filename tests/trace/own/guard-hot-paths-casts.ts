// @deviation: #1 — Explicit casts are checked before the value is used; Node erases them.
interface Shape { area(): number; }
function hot(xs: Shape[], n: number): number {
  console.log("entered", n);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += xs[i]!.area();
  return sum;
}
for (const n of [1, 0]) {
  try { console.log(hot([null as unknown as Shape], n)); }
  catch (e) { console.log(e instanceof TypeError); }
}
