// constant components, conditional propagation, constant rules. Each function is one rule or one merge shape; output matches Node.
function g(n: number): string { if (n > 0) throw new Error("x"); return "g"; }
// an assignment before entering try is read only by the handler block (DCE must not delete it)
function h1(n: number): string { let s = "init"; try { s = g(n); } catch (e) { return s + "!"; } return s; }
function h2(n: number): string { let s = ""; try { s += g(n); } catch (e) { s += "TE"; } return s; }
// arithmetic / unary / bit operations / comparison
function a1(): number { const x = 6; const y = 7; return x * y + (x - y) / 2; }
function a2(): number { const x = 0xffff; return ((x << 4) | 3) ^ (x >>> 2); }
function a3(): number { const x = 5; return -x + ~x + (x % 3); }
function a5(): number { const x = 1; const y = 0; return x / y; }
function a6(): number { const x = 2 ** 31; return (x | 0) + (x >> 1) + (x >>> 0); }
function c1(): string { const x: number = 3; const y: number = 4; return (x < y) + "," + (x >= y) + "," + (x === y) + "," + (x !== y); }
function c2(): string { const s: string = "ab"; const t: string = "ab"; const u: string = "b"; return (s === t) + "," + (s === u) + "," + (s !== u) + "," + s.length; }
// boolean / truthiness / null tests / typeof
function b1(): string { const t = true; const z = 0; const e = ""; const n: number | null = null; return (!t) + "," + (z ? 1 : 2) + "," + (e ? 1 : 2) + "," + (n === null) + "," + (n ?? 9); }
function b2(x: number | string): string { return typeof x === "number" ? "n" : "s"; }
function b3(): string { const v = 1; return typeof v === "number" ? "num" : "other"; }
// conditional propagation: dead edges do not join merges, constants in loops
function s1(): number { let k = 1; if (k > 5) { k = 100; } return k + 1; }
function s2(n: number): number { let flag = false; let t = 0; for (let i = 0; i < n; i++) { if (flag) { t += 1000; flag = true; } t += i; } return t; }
function s3(n: number): number { let k = 2; for (let i = 0; i < n; i++) { if (k !== 2) k = i; } return k; }
function s4(n: number): number { let x = 1; let y = 2; while (n-- > 0) { if (x < y) { x = 1; } else { y = 5; x = 9; } } return x + y; }
function s5(mode: number): string { const dbg = false; let out = "a"; if (dbg && mode > 0) out += "dbg"; if (dbg || mode > 0) out += "m"; return out; }
// constants on switch
function w1(): string { const k: number = 2; switch (k) { case 1: return "one"; case 2: return "two"; default: return "many"; } }
// constants through variables, conversions, ternaries
function t1(n: number): number { const a = n > 0 ? 4 : 4; return a * 2; }
function t2(): number { const x: number | string = 5; return (x as number) + 1; }
function t3(): number { const x = 7.5; return Math.floor(x) + Math.trunc(3) + Math.round(4); }
// not foldable into literals: NaN, overflow to non-finite (-0 is in dev-negzero)
function z2(): string { const x = 0; const y = 0; const q = x / y; return (q !== q) + "," + (q === q); }
function z3(): number { const big = 1e308; return big * 10; }
console.log(h1(1), h1(0), h2(1), h2(0));
console.log(a1(), a2(), a3(), a5(), a6());
console.log(c1(), c2());
console.log(b1(), b2(1), b2("x"), b3());
console.log(s1(), s2(5), s3(4), s4(3), s5(0), s5(1));
console.log(w1(), t1(1), t1(-1), t2(), t3());
console.log(z2(), z3());
