// interprocedural constants and conditional reachability (ip-sccp). Output matches Node.
// boolean / string / null / undefined constant arguments passed in through computation (not literals)
function isDebug(): boolean { return false; }
function modeName(): string { return isDebug() ? "slow" : "fast"; }
function run(mode: string, x: number): number {
  if (mode === "fast") return x * 2;
  let t = 0;
  for (let i = 0; i < x; i++) t += i;
  return t;
}
function useRun(n: number): number { return run(modeName(), n) + run(modeName(), n + 1); }
// call sites in non-executable blocks do not contribute
function helper(k: number, x: number): number { return k === 1 ? x + 1 : x * k; }
function useHelper(n: number): number {
  let t = helper(1, n);
  if (isDebug()) t += helper(99, n);
  return t;
}
// a function called only from non-executable blocks
function never(x: number): number { return x * 1000; }
function useNever(n: number): number { return isDebug() ? never(n) : n; }
// a parameter passed down unchanged in recursion is constant; a changing one is not
function rec(n: number, k: number, acc: number): number { return n === 0 ? acc + k : rec(n - 1, k, acc + n); }
function ping(n: number, flag: boolean): number { return n === 0 ? (flag ? 1 : 2) : pong(n - 1, !flag); }
function pong(n: number, flag: boolean): number { return n === 0 ? (flag ? 3 : 4) : ping(n - 1, !flag); }
// fractional / NaN / negative constants
function scale(x: number, f: number): number { return x * f; }
function half(n: number): number { return scale(n, 0.5) + scale(n + 1, 0.5); }
function nan(x: number, d: number): boolean { return x + d !== x + d; }
function useNan(n: number): string { return nan(n, 0 / 0) + "," + nan(n + 1, 0 / 0); }
// truncated parameter: the argument constant is not int32
function low(x: number): number { return (x | 0) + 1; }
function useLow(): string { return low(4294967301) + "," + low(4294967301); }
function lowf(x: number): number { return (x | 0) * 2; }
function useLowf(): string { return lowf(2.75) + "," + lowf(2.75); }
// null / undefined constants; defaults
class Node1 { v: number; next: Node1 | null; constructor(v: number, next: Node1 | null) { this.v = v; this.next = next; } }
function sum(n: Node1 | null, extra: Node1 | null): number {
  let t = extra === null ? 0 : extra.v;
  for (let p = n; p !== null; p = p.next) t += p.v;
  return t;
}
function noExtra(): Node1 | null { return null; }
function useSum(n: number): number { const l = new Node1(n, new Node1(2, null)); return sum(l, noExtra()) + sum(l.next, noExtra()); }
function dflt(a: number, b: number = 10): number { return a + b; }
function undef(): undefined { return undefined; }
function useDflt(n: number): number { return dflt(n, undef()) + dflt(n + 1, undef()); }
// fields: the constructor writes the same constant everywhere; another field is rewritten later
class Shape {
  kind: string;
  sides: number;
  on: boolean;
  constructor(sides: number) { this.kind = "poly"; this.sides = sides; this.on = true; }
  describe(): string { return (this.kind === "poly" ? "P" : "?") + this.sides + (this.on ? "+" : "-"); }
  flip(): void { this.on = !this.on; }
  rename(): void { if (isDebug()) this.kind = "debug"; }
}
function shapes(n: number): string {
  const a = new Shape(n);
  const b = new Shape(n + 1);
  b.flip();
  a.rename();
  return a.describe() + b.describe();
}
// constant arguments of methods and constructors
class Acc {
  total = 0;
  step: number;
  constructor(step: number, private loud: boolean) { this.step = step; }
  add(x: number, twice: boolean): Acc { this.total += twice ? x * 2 * this.step : x * this.step; return this; }
  show(): string { return this.loud ? "TOTAL " + this.total : "" + this.total; }
}
function accs(n: number): string {
  const quiet = isDebug();
  const a = new Acc(3, quiet);
  const b = new Acc(3, quiet);
  a.add(n, !quiet).add(1, !quiet);
  b.add(n + 1, !quiet);
  return a.show() + "/" + b.show();
}
// constant return value; a function that always throws
function limit(): number { return 64; }
function clamp(x: number): number { return x > limit() ? limit() : x; }
function fail(msg: string): never { throw new Error(msg); }
function checked(x: number): number { if (x < 0) fail("neg " + x); return x + 1; }
function useChecked(n: number): string { try { return "" + checked(n) + checked(-n); } catch (e) { return (e as Error).message; } }
// one function has constant call sites and is also passed around as a value
function twice(x: number, k: number): number { return x * k; }
function viaValue(n: number): number { const f = twice; return twice(n, 2) + twice(n + 1, 2) + f(n, 3); }
// the argument of a call site changes with the loop (not constant), mixed with constant call sites
function mix(x: number, k: number): number { return k === 5 ? x + 5 : x - k; }
function useMix(n: number): number { let t = mix(n, 5); for (let i = 0; i < n; i++) t += mix(t, i); return t; }

console.log(useRun(7));
console.log(useHelper(4), useNever(6));
console.log(rec(5, 7, 0), ping(3, true), ping(4, false));
console.log(half(9), useNan(1));
console.log(useLow(), useLowf());
console.log(useSum(5), useDflt(1));
console.log(shapes(3));
console.log(accs(4));
console.log(clamp(100), clamp(3), useChecked(2), useChecked(0));
console.log(viaValue(4), useMix(6));
