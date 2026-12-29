// trial inlining: the callee is first optimized by itself, then the decision uses the argument facts of the call site; output matches Node.
// constant arguments make branches disappear
function pick(mode: number, x: number): number {
  if (mode === 0) return x + 1;
  if (mode === 1) { let t = 0; for (let i = 0; i < x; i++) t += i * mode; return t; }
  let s = 0;
  for (let i = 0; i < x; i++) { s += (i % 7) * (i % 3); if (s > 1000) s -= 999; }
  return s + mode;
}
function p0(n: number): number { let t = 0; for (let i = 0; i < n; i++) t += pick(0, i); return t; }
function p1(n: number): number { return pick(1, n) + pick(2, n) + pick(n, 3); }
// nesting: the callee itself inlined others
function sq(x: number): number { return x * x; }
function hyp(a: number, b: number): number { return sq(a) + sq(b); }
function norm(n: number): number { let t = 0; for (let i = 0; i < n; i++) t += hyp(i, 2); return t; }
// truncated parameter: used only as int32 in the body; the call site passes a non-int32
function low(x: number): number { return (x | 0) + ((x | 0) >> 1); }
function tr(n: number): string {
  let s = "";
  const xs = [1.7, -2.5, 4294967301, 2147483648, -0.5, n + 0.25];
  for (let i = 0; i < xs.length; i++) s += low(xs[i] as number) + ",";
  return s + low(3000000000) + "," + low(n);
}
// throwing and try: an error thrown by inlined code is caught by the caller; a callee with its own try
function chk(x: number): number { if (x > 3) throw new Error("big " + x); return x * 2; }
function guard(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) { try { s += chk(i) + ";"; } catch (e) { s += (e as Error).message + ";"; } }
  return s;
}
function safe(x: number): number { try { return chk(x); } catch (e) { return -1; } }
function sf(n: number): number { let t = 0; for (let i = 0; i < n; i++) t += safe(i); return t; }
// nullable arguments / non-null facts
class P { x: number; y: number; constructor(x: number, y: number) { this.x = x; this.y = y; } }
function len(p: P | null): number { if (p === null) return -1; return p.x + p.y; }
function nn(n: number): number { const p = new P(n, 2); return len(p) + len(null) + len(n > 100 ? p : null); }
// returns a new object whose result does not escape
function mk(a: number, b: number): P { return new P(a + b, a - b); }
function useMk(n: number): number { let t = 0; for (let i = 0; i < n; i++) { const p = mk(i, 1); t += p.x * p.y; } return t; }
// missing arguments, default values
function dflt(a: number, b: number = 10, c?: number): number { return a + b + (c === undefined ? 100 : c); }
function df(n: number): number { return dflt(n) + dflt(n, 1) + dflt(n, 1, 2); }
// union-typed parameter with a narrower type at the call site
function show(v: number | string | boolean): string { return typeof v === "number" ? "n" + (v + 1) : typeof v === "string" ? "s" + v.length : "b" + v; }
function sh(n: number): string { return show(n) + show("abc") + show(n > 2) + show(n > 2 ? n : "x"); }
// recursion is not inlined; mutual recursion
function fib(n: number): number { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
function even(n: number): boolean { return n === 0 ? true : odd(n - 1); }
function odd(n: number): boolean { return n === 0 ? false : even(n - 1); }
// a function both called and taken as a value
function inc(x: number): number { return x + 1; }
function viaValue(n: number): number { const f = inc; return f(n) + inc(n) + [1, 2, 3].map(inc).length; }
// after all call sites are inlined the function has none left; the function it calls keeps only it as caller
function leaf(x: number): number { return x * 3 + 1; }
function mid(x: number): number { return leaf(x) + leaf(x + 1); }
function top(n: number): number { let t = 0; for (let i = 0; i < n; i++) t += mid(i); return t; }
// string and array arguments
function at(xs: number[], i: number): number { return i < xs.length ? xs[i] as number : -1; }
function arr(n: number): number { const xs = [5, 6, 7]; let t = 0; for (let i = 0; i < n; i++) t += at(xs, i); return t; }
function rep(s: string, k: number): string { let o = ""; for (let i = 0; i < k; i++) o += s; return o; }
function strs(): string { return rep("ab", 3) + rep("", 5) + rep("x", 0) + "|"; }

console.log(p0(10), p1(20));
console.log(norm(6));
console.log(tr(7));
console.log(guard(6));
console.log(sf(6));
console.log(nn(5), nn(500));
console.log(useMk(8));
console.log(df(1));
console.log(sh(1), sh(5));
console.log(fib(15), even(10), odd(7));
console.log(viaValue(4));
console.log(top(5));
console.log(arr(5));
console.log(strs());
