// Reading out of bounds yields undefined.
const xs = [1, 2, 3];
const v = xs[5];
console.log(v, v === undefined, xs[-1], xs[1.5], xs[3]);
const w = xs[10] ?? -1;
console.log(w);
const ss = ["a"];
console.log(ss[1] === undefined, (ss[1] ?? "dflt").length);
function get(arr: number[], i: number): number {
  const r = arr[i];
  if (r === undefined) return 0;
  return r;
}
console.log(get(xs, 0), get(xs, 100));

for (const index of [NaN, Infinity, -Infinity, -0.5, -0, 4294967295, 4294967296]) {
  console.log(get(xs, index));
}
