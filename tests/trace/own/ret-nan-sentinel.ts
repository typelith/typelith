// ret-nan-sentinel: a function with return type number | undefined / null returns f64,
// with sentinel NaNs for undefined / null. Every line here matches Node: early return, several returns, NaN return values (including a NaN whose bit pattern is exactly a sentinel), recursion,
// forwarding, methods / virtual methods / interfaces, functions taken as values, method values, results flowing into unknown / fields / arrays / arguments, try / finally, return without a value.

function show(v: number | undefined | null): string {
  return v === undefined ? "U" : v === null ? "N" : v !== v ? "nan" : String(v);
}

// 1. early return and several returns
function hit(t: number, near: number, far: number): number | null {
  if (t < near || t > far) return null;
  const a = t * 0.5;
  if (a < 0.25) return null;
  if (a > 100) return null;
  return t;
}

function scan(far: number): string {
  let best = -1;
  let n = 0;
  for (let i = 0; i < 40; i++) {
    const d = hit(i * 0.37, 0.4, far);
    if (d === null || d > far || d < 0.4) continue;
    far = d;
    best = i;
    n++;
  }
  return best + " " + n + " " + far;
}
console.log("scan", scan(9), scan(0.3), scan(1000));

// 2. number | undefined: some paths return without a value
function find(xs: number[], want: number): number | undefined {
  for (let i = 0; i < xs.length; i++) {
    if (xs[i] === want) return i;
  }
  return;
}
function findOr(xs: number[], want: number): number {
  return find(xs, want) ?? -1;
}
const hay = [5, 7, 9, 11];
console.log("find", find(hay, 9), find(hay, 4), findOr(hay, 11), findOr(hay, 12), find(hay, 5) === undefined, find(hay, 6) === undefined);
console.log("find typeof", typeof find(hay, 9), typeof find(hay, 4), find(hay, 4) == null, find(hay, 9) != null, find(hay, 4) === null);

// 3. a union of three members
function tri(k: number): number | null | undefined {
  if (k === 0) return undefined;
  if (k === 1) return null;
  if (k === 2) return 0;
  if (k === 3) return 0 / zero();
  return k * 1.5;
}
function zero(): number {
  return hay.length - 4;
}
for (let k = 0; k < 6; k++) {
  const v = tri(k);
  console.log("tri", k, show(v), v === undefined, v === null, v == null, v != null, typeof v, v ? "T" : "F", !v, v ?? "dflt", v === 0, v !== 6);
}

// 4. NaN return values: NaN from any source is a number, not undefined / null
const dv = new DataView(new ArrayBuffer(16));
dv.setUint32(0, 0x7ff80000);
dv.setUint32(4, 1); // bit pattern = the undefined sentinel
dv.setUint32(8, 0x7ff80000);
dv.setUint32(12, 2); // bit pattern = the null sentinel
function nanOf(k: number): number | undefined {
  if (k === 0) return NaN;
  if (k === 1) return 0 / zero();
  if (k === 2) return Number("x");
  if (k === 3) return dv.getFloat64(0);
  if (k === 4) return dv.getFloat64(8);
  if (k === 5) return -NaN;
  if (k === 6) return Infinity;
  if (k === 7) return -Infinity;
  if (k === 8) return 2147483648;
  if (k === 9) return -1073741825;
  if (k === 10) return 0.1;
  return undefined;
}
function nanOrNull(k: number): number | null {
  if (k === 3) return dv.getFloat64(0);
  if (k === 4) return dv.getFloat64(8);
  if (k === 11) return null;
  return nanOf(k) ?? null;
}
for (let k = 0; k < 12; k++) {
  const v = nanOf(k);
  const w = nanOrNull(k);
  console.log("nan", k, show(v), typeof v, v === undefined, v == null, v !== v, show(w), w === null, typeof w, Object.is(w, NaN));
}

// 5. recursion and forwarding
function depth(n: number): number | null {
  if (n > 6) return null;
  if (n === 4) return n;
  const d = depth(n + 1);
  return d === null ? null : d + 1;
}
function fwd(n: number): number | null {
  return depth(n);
}
function fwd2(n: number): number | null {
  const r = fwd(n);
  return r;
}
console.log("rec", depth(0), depth(4), depth(5), fwd(1), fwd(7), fwd2(2), fwd2(6));

// 6. arithmetic after narrowing, `!`, compound conditions
function total(xs: number[]): number {
  let s = 0;
  for (let i = 0; i < 8; i++) {
    const p = find(xs, i + 4);
    if (p !== undefined) s += p * 2 + 1;
    const q = hit(i, 2, 5);
    if (q !== null && q > 2.5) s += q;
    if (q) s += 100;
    s += (hit(i, 0, 100) ?? 1000) + hit(3, 0, 9)!;
  }
  return s;
}
console.log("total", total(hay));

// 7. methods, static methods, accessors, virtual methods (the base returns the union, the subclass number)
class Shape {
  readonly k: number;
  constructor(k: number) {
    this.k = k;
  }
  area(): number | null {
    return this.k > 0 ? this.k * this.k : null;
  }
  static pick(k: number): number | undefined {
    return k > 1 ? k : undefined;
  }
  get half(): number | null {
    return this.k === 0 ? null : this.k / 2;
  }
}
class Round extends Shape {
  override area(): number | null {
    return this.k > 1 ? 3 * this.k * this.k : null;
  }
}
class Solid extends Shape {
  override area(): number {
    return this.k === 7 ? 0 / zero() : 6 * this.k;
  }
}
const shapes: Shape[] = [new Shape(2), new Round(1), new Round(3), new Solid(2), new Shape(0), new Solid(7)];
let areas = "";
let sumArea = 0;
for (let i = 0; i < shapes.length; i++) {
  const s = shapes[i]!;
  const a = s.area();
  areas += show(a) + ",";
  if (a !== null && a === a) sumArea += a;
  const h = s.half;
  areas += show(h) + ";";
}
console.log("shapes", areas, sumArea, Shape.pick(1), Shape.pick(2), Shape.pick(0) === undefined);
const one = new Round(5);
console.log("direct", one.area(), new Round(0).area(), new Solid(1).area(), one.area() === 75, one.area() === null);

// 8. functions in interfaces and object literals
interface Probe {
  probe(x: number): number | null;
}
class Lo implements Probe {
  probe(x: number): number | null {
    return x < 3 ? x : null;
  }
}
class Hi implements Probe {
  probe(x: number): number | null {
    return x >= 3 ? x * 10 : null;
  }
}
function runProbe(p: Probe, x: number): string {
  const r = p.probe(x);
  return r === null ? "none" : "got " + r;
}
const probes: Probe[] = [new Lo(), new Hi(), { probe: (x: number): number | null => (x === 4 ? null : -x) }];
let pr = "";
for (const p of probes) for (let x = 2; x < 5; x++) pr += runProbe(p, x) + "|";
console.log("probe", pr);

// 9. functions taken as values, method values, callbacks
const asValue: (t: number, near: number, far: number) => number | null = hit;
const fns: ((k: number) => number | null | undefined)[] = [tri, nanOrNull, (k: number) => depth(k)];
function apply(f: (k: number) => number | null | undefined, k: number): string {
  return show(f(k));
}
let ap = "";
for (const f of fns) for (let k = 0; k < 5; k++) ap += apply(f, k) + " ";
console.log("values", asValue(1, 0.4, 9), asValue(50, 0.4, 9), ap);
console.log("method value", new Round(2).area(), new Round(0).area(), [1, 2, 3].map((k) => Shape.pick(k)).join("/"));
console.log("hof", hay.map((x) => find(hay, x + 2)).join(","), [0, 1, 2, 3].map(tri).map(show).join(","));

// 10. results flowing elsewhere: unknown, union-typed fields / arrays / locals that escape, arguments, strings
class Cell {
  v: number | null = null;
  u: unknown = 0;
}
function sink(x: unknown): string {
  return typeof x + ":" + String(x);
}
function takes(x: number | null, y: number | undefined): string {
  return show(x) + show(y);
}
const cell = new Cell();
cell.v = hit(3, 0, 9);
cell.u = hit(30, 0, 9);
const u1: unknown = find(hay, 7);
const u2: unknown = find(hay, 8);
const arr: (number | null)[] = [hit(1, 0, 9), hit(-1, 0, 9), hit(2.5, 0, 9)];
arr.push(hit(99, 0, 9));
let esc: number | null = hit(4, 0, 9);
const keep = (): number | null => esc;
esc = hit(40, 0, 9);
console.log("flows", cell.v, cell.u, sink(u1), sink(u2), arr.join(","), arr.length, keep(), takes(hit(2, 0, 9), find(hay, 1)), takes(hit(-2, 0, 9), find(hay, 5)));
console.log("strings", "v=" + hit(2, 0, 9), `w=${hit(-2, 0, 9)}`, String(find(hay, 0)), JSON.stringify([hit(1, 0, 9), hit(-1, 0, 9), nanOrNull(0)]), JSON.stringify({ a: find(hay, 5), b: find(hay, 6) }));
console.log("eq", hit(2, 0, 9) === hit(2, 0, 9), hit(-2, 0, 9) === hit(-3, 0, 9), find(hay, 0) === find(hay, 1), nanOf(0) === nanOf(0), Object.is(nanOf(0), nanOf(1)), hit(-1, 0, 9) == null);

// 11. generics, closures, optional chaining
function pass<T>(x: T): T {
  return x;
}
function viaGeneric(k: number): number | null | undefined {
  return pass(tri(k));
}
function maker(base: number): (k: number) => number | undefined {
  return (k: number): number | undefined => (k > base ? k - base : undefined);
}
const over3 = maker(3);
const maybe: Shape | null = hay.length > 3 ? one : null;
console.log("generic", show(viaGeneric(0)), show(viaGeneric(1)), show(viaGeneric(4)), over3(2), over3(5), (over3(9) ?? 0) + 1, maybe?.area(), maybe?.half);

// 12. try / finally and throwing
let log = "";
function guarded(k: number): number | null {
  try {
    if (k === 0) return null;
    if (k === 1) throw new Error("boom");
    return k * 2;
  } catch (e) {
    log += "c";
    return k === 1 ? -1 : null;
  } finally {
    log += "f";
  }
}
function finalWins(k: number): number | undefined {
  try {
    return k;
  } finally {
    if (k > 1) return undefined;
  }
}
console.log("try", guarded(0), guarded(1), guarded(2), log, finalWins(1), finalWins(2));

// 13. unused results (calls for side effects only), calls directly in conditions
let ticks = 0;
function tick(k: number): number | null {
  ticks++;
  return k > 2 ? null : k;
}
tick(1);
tick(5);
let conds = "";
for (let k = 0; k < 5; k++) {
  if (tick(k)) conds += "t";
  else conds += "f";
  if (!tick(k)) conds += "n";
  conds += tick(k) === 1 ? "1" : tick(k) !== null ? "x" : "-";
  while (tick(k) === k && conds.length % 7 === 3) conds += ".";
}
console.log("unused", ticks, conds);

// 14. integers and fractions returned mixed, results fed into integer arithmetic
function digit(s: string, i: number): number | undefined {
  const c = s.charCodeAt(i);
  if (c >= 48 && c <= 57) return c - 48;
  if (c === 46) return 0.5;
  return undefined;
}
function parse(s: string): number {
  let v = 0;
  for (let i = 0; i < s.length; i++) {
    const d = digit(s, i);
    if (d === undefined) break;
    v = v * 10 + d;
  }
  return v;
}
console.log("parse", parse("1234"), parse("12x4"), parse(""), parse("9.1"), (digit("7", 0)! | 0) << 2, digit("a", 0) === undefined);

// 15. super calls, calls in generators and async functions (results across yield / await)
class Round2 extends Round {
  override area(): number | null {
    const a = super.area();
    return a === null ? -1 : a + 1;
  }
}
console.log("super", new Round2(1).area(), new Round2(2).area());
function* gen(from: number): Generator<number | null> {
  for (let k = from; k < from + 4; k++) {
    const d = hit(k, 0, 9);
    yield d;
    if (d === null) return;
    yield d * 2;
  }
}
let gs = "";
for (const v of gen(8)) gs += show(v) + " ";
console.log("gen", gs);
async function later(k: number): Promise<number | null> {
  const a = hit(k, 0, 9);
  await null;
  const b = hit(k + 1, 0, 9);
  if (a === null) return b;
  return b === null ? a : a + b;
}
async function main(): Promise<void> {
  console.log("async", await later(1), await later(9), await later(20), (await later(8)) === 17);
}
main().then(() => console.log("done"));
