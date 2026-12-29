// Fixed array slots, destructuring and conservative escape cases.
function pair(a: number, b: number): [number, number] { return [b, a]; }
function local(n: number): number {
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const [x, y] = pair(i, 1);
    const t: [number, number] = [i, 2];
    if (i % 2 === 0) t[0] = x;
    else t[1] = y;
    sum += t[0] + t[1] + t.length;
  }
  return sum;
}
function writes(n: number): number {
  const t = [n, 2];
  for (let i = 0; i < n; i++) {
    t[0] = t[0]! + t[1]!;
    t[1] = i;
  }
  return (t[0] = t[0]! + 1) + t[1]!;
}
function nested(n: number): string {
  const t: [[number, string], number] = [[n, "a"], 3];
  t[0][1] = "b";
  const [[x, y], z] = t;
  return x + y + z;
}
function escape(n: number): [number, number] { return [n, 2]; }
function boundaries(n: number): void {
  const t = [n, 2];
  console.log(t[2], t[-1], t[0.5], t[n], t.length);
  t[2] = n + 1; // contiguous append, outside the literal's original range
  console.log(t[2], t.length);
  const [a, b = 9, c = 8] = [n, undefined];
  console.log(a, b, c);
  const holes = new Array<number | undefined>(3);
  console.log(holes[0], holes[2], holes[3], holes.length);
  const empty: number[] = [];
  console.log(empty.length, empty[0]);
}
function escapingUses(n: number): void {
  const t = escape(n);
  t.push(4);
  console.log(t.join(","), t.length);
  const a = [n, 2];
  a[n % 2] = 5;
  let s = 0;
  for (const x of a) s += x;
  console.log(s, a.join(","));
}
function tryWrite(n: number): void {
  const a = [n, 2];
  try { a[0] = 7; throw new Error("stop"); }
  catch { console.log(a[0], a[1]); }
}
for (const n of [0, 1, 4, 7]) {
  console.log(local(n), writes(n), nested(n));
  boundaries(n);
  escapingUses(n);
  tryWrite(n);
}
console.log([1, 2, 3].reduce((a, b) => a + b, 10));
