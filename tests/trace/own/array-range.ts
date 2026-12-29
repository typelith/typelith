// Closed numeric copy cycles; raw invalid reads must still produce undefined.
function copies(): void {
  const a: number[] = [];
  const b: number[] = [];
  for (let i = 0; i < 6; i++) { a.push(0); b.push(i); }
  for (let i = 0; i < 6; i++) a[i] = b[i]!;
  let k = a[5]!;
  for (let i = 0; i < 3; i++) {
    const t = a[i]!;
    a[i] = a[k - i]!;
    a[k - i] = t;
  }
  console.log(a.join(','), a[k - 2]);
  console.log(a[-1], a[0.5], a[6], a[2147483648], a[NaN]);
}
copies();
function holes(): void {
  const a = new Array<number>(5);
  a[0] = 2;
  a[4] = 2;
  console.log(a[0], a[2], a[3], a[4], a[5]);
  const b: number[] = [];
  b.push(a[4]!);
  console.log(b[0], b[-1], b[1]);
}
holes();
function fractional(): void {
  const a = [1, 2];
  a[0] = 1.5;
  a.push(NaN);
  console.log(a[0], a[1], a[2], a[3]);
}
fractional();
function mutate(a: number[]): void { a[0] = 2.5; }
function escapes(): void {
  const a = [1, 2];
  mutate(a);
  console.log(a[0]);
  a.pop();
  console.log(a[1]);
}
escapes();
function merged(flag: boolean): void {
  const a = [1];
  const b = [2.5];
  const c = flag ? a : b;
  c[0] = 3.5;
  console.log(a[0], b[0]);
}
merged(true);
merged(false);
