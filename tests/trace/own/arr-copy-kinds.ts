// number[] element copies `a[i] = b[j]` between arrays of both representations: literals ($ArrayF64) and
// arrays built by generic code ($ArrayRef), in-range and appending, with values that are not small integers.
function filled<T>(n: number, v: T): T[] {
  const a: T[] = [];
  for (let i = 0; i < n; i++) a.push(v);
  return a;
}
function swap(v: number[], i: number, j: number): void {
  const t = v[i]!;
  v[i] = v[j]!;
  v[j] = t;
}
function show(tag: string, v: number[]): void {
  console.log(tag, v.length, v.map((x) => (Object.is(x, -0) ? "-0" : String(x))).join(" "));
}

const lit: number[] = [1.5, -0, 2 ** 40, NaN, -7, 3];
const gen: number[] = filled(6, 0);
for (let i = 0; i < 6; i++) gen[i] = i * 10;
show("lit", lit);
show("gen", gen);

// same representation
for (let i = 0; i < 5; i++) swap(lit, i, i + 1);
show("lit swapped", lit);
for (let i = 0; i < 5; i++) swap(gen, i, i + 1);
show("gen swapped", gen);

// across representations
const g2: number[] = filled(6, 1);
for (let i = 0; i < 6; i++) g2[i] = lit[i]!;
show("gen <- lit", g2);
const l2: number[] = [0, 0, 0, 0, 0, 0];
for (let i = 0; i < 6; i++) l2[5 - i] = gen[i]!;
show("lit <- gen", l2);

// appending copies (index === length) and self-overlapping copies
const grow: number[] = [];
for (let i = 0; i < 4; i++) grow[grow.length] = lit[i]!;
show("grow", grow);
const g3: number[] = filled(3, -1);
g3[g3.length] = g2[2]!;
show("g3", g3);
for (let i = 1; i < gen.length; i++) gen[i - 1] = gen[i]!;
show("gen shifted", gen);

// permutations (the AWFY permute kernel) on both representations
function permute(v: number[], n: number, count: number[]): void {
  count[0] = count[0]! + 1;
  if (n !== 0) {
    const n1 = n - 1;
    permute(v, n1, count);
    for (let i = n1; i >= 0; i--) {
      swap(v, n1, i);
      permute(v, n1, count);
      swap(v, n1, i);
    }
  }
}
const c1 = [0];
const p1: number[] = [0, 1, 2, 3, 4];
permute(p1, 5, c1);
const c2 = [0];
const p2: number[] = filled(5, 0);
for (let i = 0; i < 5; i++) p2[i] = i;
permute(p2, 5, c2);
console.log(c1[0], c2[0]);
show("p1", p1);
show("p2", p2);
