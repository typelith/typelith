// array-nan-sentinel: a (number | undefined | null)[] literal whose elements are only numbers / undefined / null is stored as f64,
// with sentinel NaNs for undefined / null. Every line here matches Node: typeof, ===, ==, NaN versus undefined,
// array builtins, out-of-range reads and writes, aliases, access through unknown[] / generics / as.

function show(tag: string, xs: readonly (number | undefined | null)[]): void {
  const parts: string[] = [];
  for (let i = 0; i < xs.length; i++) {
    const v = xs[i];
    parts.push(v === undefined ? "U" : v === null ? "N" : typeof v === "number" && v !== v ? "nan" : String(v));
  }
  console.log(tag, xs.length, parts.join(" "));
}

// 1. writing / reading undefined and null
const a: (number | undefined)[] = [1, undefined, 3];
a.push(undefined);
a.push(4.5);
a[1] = 2;
a[2] = undefined;
console.log("a", a.length, a[0], a[1], a[2], a[3], a[4], a[5]);
console.log("a typeof", typeof a[0], typeof a[2], typeof a[9]);
console.log("a tests", a[2] === undefined, a[1] === undefined, a[2] == null, a[1] != null, a[9] === undefined);

const b: (number | null)[] = [null, 1, null];
b.push(null);
b[0] = 7;
console.log("b", b.length, b[0], b[1], b[2], b[3], b[4]);
console.log("b tests", b[2] === null, b[2] === undefined, b[1] === null, typeof b[2], b[4] === null, b[4] == null);

const c: (number | undefined | null)[] = [undefined, null, 0];
c.push(null, undefined, 1);
show("c", c);
console.log("c cmp", c[0] === c[4], c[0] === c[1], c[1] === c[3], Object.is(c[0], undefined), Object.is(c[1], null));

// 2. the user's NaN: reads back as NaN, not undefined / null
function zero(): number { return 0; }
const nans: (number | undefined | null)[] = [NaN, 0 / zero(), Number("x"), undefined, null];
nans.push(NaN);
nans.push(Math.sqrt(-1));
nans[3] = zero() / zero();
show("nans", nans);
for (let i = 0; i < nans.length; i++) {
  const v = nans[i];
  console.log("nan", i, typeof v, v === undefined, v === null, v == null, Object.is(v, NaN), v !== v);
}
// NaN read from a Float64Array (its bit pattern may not be canonical) written into a union array
const f64 = new Float64Array(4);
f64[0] = NaN;
f64[1] = -NaN;
f64[2] = 0 / zero();
f64[3] = 1.5;
const fromTyped: (number | undefined)[] = [undefined];
for (let i = 0; i < f64.length; i++) fromTyped.push(f64[i]);
for (let i = 0; i < f64.length; i++) fromTyped[i] = f64[i];
show("typed", fromTyped);
console.log("typed tests", fromTyped[0] === undefined, fromTyped[1] === undefined, fromTyped[4] === undefined, typeof fromTyped[0]);

// 3. asserted reads / narrowing / comparison
function sumDefined(xs: (number | undefined)[]): number {
  let s = 0;
  for (let i = 0; i < xs.length; i++) {
    const v = xs[i];
    if (v !== undefined) s += v;
  }
  return s;
}
function sumBang(xs: (number | undefined)[], n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) s += xs[i]!;
  return s;
}
function countGreater(xs: (number | undefined)[], k: number): number {
  let n = 0;
  for (let i = 0; i < xs.length + 2; i++) {
    const v = xs[i];
    if (v !== undefined && v > k) n++;
    if (xs[i] === k) n += 100;
    if (!xs[i]) n += 1000;
  }
  return n;
}
const d: (number | undefined)[] = [5, 6, undefined, 0, 8, NaN];
console.log("sum", sumDefined(d), sumBang(d, 2), countGreater(d, 5), countGreater(a, 2));
console.log("nullish", d[2] ?? -1, d[3] ?? -1, d[99] ?? -2, (d[5] ?? -3) !== (d[5] ?? -3));

// 4. several aliases observing elements and length of one union array.
const plain: (number | undefined)[] = [1, 2, 3];
const wide: readonly (number | undefined)[] = plain;
const holder = { arr: plain };
plain[1] = undefined;
holder.arr.push(undefined);
holder.arr[0] = NaN;
console.log("alias", plain.length, wide[0], wide[1], wide[2], wide[3], wide[1] === undefined, wide.join("|"), holder.arr === plain);

// union arrays accessed through as number[] / unknown[] / generic functions
const u: (number | undefined)[] = [10, undefined, 30];
const asNum = u as number[];
console.log("as number[]", asNum.length, asNum[0], asNum[2], asNum[0]! + asNum[2]!);
asNum[1] = 20;
asNum.push(40);
console.log("as number[] after", u.join(","), u[1], u[3]);
const asUnknown = u as unknown[];
console.log("as unknown[]", asUnknown[0], asUnknown[1], typeof asUnknown[0], asUnknown.length);
u[0] = undefined;
console.log("as unknown[] after", asUnknown[0] === undefined, asNum.length, asUnknown.indexOf(undefined), asUnknown.includes(30));

function first<T>(xs: T[]): T | undefined { return xs[0]; }
function last<T>(xs: T[]): T | undefined { return xs[xs.length - 1]; }
function setAt<T>(xs: T[], i: number, v: T): T[] { xs[i] = v; return xs; }
function pushTo<T>(xs: T[], v: T): number { return xs.push(v); }
const gen: (number | undefined)[] = [undefined, 2];
console.log("generic", first(gen), last(gen), pushTo(gen, undefined), pushTo(gen, 9), setAt(gen, 0, 1).join(","), first(gen), last(gen));
console.log("generic strs", first(["x", "y"]), last([true, false]), first([1.5, 2.5]));

// 5. array builtins
const m: (number | undefined | null)[] = [3, undefined, 1, null, NaN, 2];
show("m", m);
console.log("join", m.join(","), "[" + m.join() + "]", String(m), m.toString());
console.log("json", JSON.stringify(m), JSON.stringify({ m }), JSON.stringify(a), JSON.stringify(b));
console.log("indexOf", m.indexOf(undefined), m.indexOf(null), m.indexOf(NaN), m.indexOf(1), m.indexOf(7), m.lastIndexOf(undefined), m.lastIndexOf(2));
console.log("includes", m.includes(undefined), m.includes(null), m.includes(NaN), m.includes(1), m.includes(7), b.includes(null), a.includes(undefined), b.includes(5), a.includes(4.5));
console.log("pop/shift", m.pop(), m.shift(), m.pop(), m.shift(), m.length);
show("m2", m);
console.log("unshift", m.unshift(undefined, 5, null), m.unshift(NaN));
show("m3", m);
const sp = m.splice(1, 2, 8, undefined, null, 9);
show("splice removed", sp);
show("splice rest", m);
show("slice", m.slice(1, 4));
show("slice neg", m.slice(-2));
show("concat", m.concat([undefined, 1], [null], 4));
const plainNums: number[] = [100, 200];
show("concat nums", m.concat(plainNums));
show("reverse", m.slice().reverse());
const filled: (number | undefined | null)[] = [1, 2, 3, 4, 5, 6];
filled.fill(undefined, 1, 3);
filled.fill(null, 4);
show("fill", filled);
filled.fill(NaN, 0, 1);
filled.fill(7, 2, 3);
show("fill2", filled);
const sorted: (number | undefined)[] = [3, undefined, 1, 10, undefined, 2];
sorted.sort();
show("sort default", sorted);
sorted.sort((x, y) => (x === undefined ? 1 : y === undefined ? -1 : y - x));
show("sort cmp", sorted);
const withNull: (number | null)[] = [3, null, 1, null, 2];
withNull.sort((x, y) => (x ?? -1) - (y ?? -1));
show("sort null", withNull);
show("map", m.map((v) => (v == null ? v : v * 2)));
console.log("map str", m.map((v) => typeof v).join(","));
show("filter", m.filter((v) => v !== undefined));
show("filter2", m.filter((v) => v != null && v === v));
let fe = "";
m.forEach((v, i) => { fe += i + ":" + (v === undefined ? "U" : v === null ? "N" : v) + " "; });
console.log("forEach", fe);
let fo = "";
for (const v of m) fo += (v === undefined ? "U" : v === null ? "N" : String(v)) + ";";
console.log("for-of", fo);
const spread = [...m, undefined, ...b];
show("spread", spread);
const [d0, d1, d2, ...rest] = m;
console.log("destructure", d0, d1, d2, rest.length, rest.join(","));
console.log("some/every/find", m.some((v) => v === null), m.every((v) => v !== 1), m.find((v) => v != null && v > 8), m.findIndex((v) => v === undefined), m.find((v) => v === 77));
console.log("reduce", m.reduce<number>((s, v) => s + (v == null || v !== v ? 0 : v), 0));
console.log("in", 0 in m, 3 in m, 99 in m, m.length);
console.log("at", m.at(0), m.at(-1), m.at(50));
console.log("keys/entries", [...m.keys()].join(","), [...m.entries()].map((e) => e[0] + "=" + e[1]).join(","));
console.log("flat", [m, [undefined, 1]].flat().length, Array.from(m).length, Array.isArray(m));

// 6. length, out-of-range reads and writes
const g: (number | undefined)[] = [1, 2];
console.log("oob read", g[2], g[-1], g[1.5], g[100], g[2] === undefined);
g[2] = 3;
g[3] = undefined;
console.log("append", g.length, g.join(","));
g.length = 6;
console.log("grow", g.length, g[4], g[5] === undefined, g.join(","), JSON.stringify(g));
g.length = 1;
console.log("shrink", g.length, g[0], g[1]);
g.length = 0;
g.push(1);
console.log("clear", g.length, g[0]);

// 7. Infinity and extremes (-0 is an existing deviation: there is no -0, not tested here)
const z: (number | undefined)[] = [0, Infinity, -Infinity, 1e308, 5e-324, -1, 4294967296, -2147483649, 0.1];
z.push(-Infinity);
console.log("extremes", Object.is(z[0], 0), 1 / (z[0] ?? 1), z[1], z[2], z[3], z[4], z[5], z[6], z[7], z[8], z[9], z[10]);

// 8. an empty literal filled step by step, as a class field, returned from a function, captured by a closure
class Table {
  cells: (number | null)[] = [];
  add(v: number | null): void { this.cells.push(v); }
  get(i: number): number | null | undefined { return this.cells[i]; }
  count(): number {
    let n = 0;
    for (let i = 0; i < this.cells.length; i++) if (this.cells[i] !== null) n++;
    return n;
  }
}
const t = new Table();
for (let i = 0; i < 10; i++) t.add(i % 3 === 0 ? null : i * 1.5);
console.log("table", t.count(), t.get(0), t.get(1), t.get(9), t.get(10), t.cells.join(","));

function make(n: number): (number | undefined)[] {
  const out: (number | undefined)[] = [];
  for (let i = 0; i < n; i++) out.push(i % 2 === 0 ? i : undefined);
  return out;
}
const made = make(7);
const getter = (i: number): number | undefined => made[i];
console.log("made", made.join(","), getter(0), getter(1), getter(6), getter(7), sumDefined(made));

// 9. number[] (f64 storage) and union arrays mixed at one access site
function total(xs: readonly (number | undefined)[]): number {
  let s = 0;
  for (let i = 0; i < xs.length; i++) s += xs[i] ?? 1000;
  return s;
}
const onlyNums: number[] = [1, 2, 3];
console.log("mixed site", total(onlyNums), total(made), total(d) !== total(d), total([undefined, 4]));
function bump(xs: (number | undefined)[], i: number, v: number): void { xs[i] = v; }
bump(onlyNums as unknown as (number | undefined)[], 0, 50);
bump(made, 1, 60);
bump(onlyNums as unknown as (number | undefined)[], 3, 70);
bump(made, 7, NaN);
console.log("mixed write", onlyNums.join(","), made.join(","), made[7] === undefined, typeof made[7]);

// 10. a union array whose elements include other values (falls back to reference storage) alongside the arrays above
const strs: (number | undefined | string)[] = [1, undefined, "s"];
const objs: (number | undefined)[] = [1, undefined];
(objs as unknown[]).push("sneaky");
console.log("fallback", strs.join(","), objs.length, (objs as unknown[])[2], objs[1] === undefined, typeof strs[2]);

// 11. copy sites (slice whose result is a union array) and reads consumed only by comparison / null test / narrowing (the remainder array of long division)
function longDiv(a: number[], b: number[], steps: number): string {
  const bl = b.length;
  let ai = bl;
  let r: (number | undefined)[] = a.slice(0, bl);
  let rl = r.length;
  const out: number[] = [];
  for (; rl++ < bl;) r.push(0);
  let cmp = 0;
  do {
    let n = 0;
    for (; n < 10; n++) {
      rl = r.length;
      if (bl !== rl) cmp = bl > rl ? 1 : -1;
      else {
        cmp = 0;
        for (let ri = 0; ri < bl; ri++) {
          if (b[ri] !== r[ri]) {
            cmp = b[ri]! > r[ri]! ? 1 : -1;
            break;
          }
        }
      }
      if (cmp >= 0) break;
      let bt = b;
      if (rl !== bl) {
        bt = b.slice();
        for (; bt.length < rl;) bt.unshift(0);
      }
      for (let i = rl; i-- > 0;) {
        if (r[i]! < bt[i]!) {
          let j = i;
          for (; j > 0 && r[--j] === 0;) r[j] = 9;
          r[j] = r[j]! - 1;
          r[i] = r[i]! + 10;
        }
        r[i] = r[i]! - bt[i]!;
      }
      for (; r[0] === 0;) r.shift();
    }
    out.push(cmp !== 0 ? n : n + 1);
    if (r[0] !== undefined && cmp !== 0) r[rl] = a[ai] ?? 0;
    else r = [a[ai]];
    ai++;
  } while (steps-- > 0 && (ai < a.length || r[0] !== undefined));
  return out.join("") + "|" + r.join(",") + "|" + r.length + "|" + typeof r[0] + "|" + (r[0] === undefined) + "|" + (r[99] === undefined);
}
console.log("longdiv", longDiv([1, 2, 3, 4, 5], [7], 12), longDiv([9, 9, 9, 9], [1, 2], 9), longDiv([1], [3], 6), longDiv([4, 2], [4, 2], 3));
function copyTail(src: number[], from: number): (number | undefined)[] {
  const t: (number | undefined)[] = src.slice(from);
  t.push(undefined);
  t.push(src[0]);
  return t;
}
const nanSrc: number[] = [0 / 0, -(0 / 0), Math.sqrt(-1), 1.5, -2];
const ct = copyTail(nanSrc, 1);
console.log("copy", ct.join(","), ct.length, ct.indexOf(NaN), ct.includes(NaN), ct.includes(undefined), ct.indexOf(undefined), typeof ct[0], typeof ct[4], ct[0] === undefined, ct[4] === undefined, Object.is(ct[1], NaN), JSON.stringify(ct));
const ct2 = ct.slice(1, 5);
const ct3 = ct2.concat(ct);
console.log("copy of copy", ct2.join(","), ct2.length, ct3.length, ct3.join(","), ct2[3] === undefined, JSON.stringify(ct2));
