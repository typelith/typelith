// Regression (minimized from fuzz seed 20033): a callback is inlined under a guard into the shared Array.prototype.map; the callback reads the module-level object obj13,
// and a method call on it is devirtualized and inlined into "receiver check + field read". The same map instance is called with other callbacks before obj13 is initialized;
// LICM must not hoist the receiver check / field read into the loop preheader before the guard (obj13 is not initialized there, which would throw
// "TypeError: Cannot read property m0").
function fzOpt<T>(b: boolean, v: T): T | null {
  return b ? v : null;
}
function fzCmp(x: number, y: number): number {
  return x !== x ? (y !== y ? 0 : 1) : y !== y ? -1 : x - y;
}
function fzNull<T>(v: T | null | undefined): boolean {
  return v == null;
}
let g0: number = ("zz".endsWith("abc") ? (-0) : NaN);
let g1: string = "b".toUpperCase();
const sl5: string = "x-y-z".padEnd(7, "xy") + "Ünï";
let sl5h: number = 0;
let sl5r: string = "";
console.log(sl5h, sl5r, sl5r.length, sl5.charCodeAt(sl5.length), sl5.split("").map((c: string): number => c.charCodeAt(0)).join(","));
function isg6(a: number, b: number): number {
  return b - a * 2;
}
let sacc7: number = 0;
console.log([1, (-2.5), 7].map((x: number): number => isg6(x, x / 2)).join(","));
const st8: number[] = [2147483647];
abstract class C9 {
  static count: number = 0;
  c9f0: number;
  c9f1: boolean;
  c9f2: number;
  constructor(c9f0: number, c9f1: boolean, c9f2: number) {
    this.c9f0 = c9f0;
    this.c9f1 = c9f1;
    this.c9f2 = c9f2;
  }
  set c9g(v: number) {
  }
  abstract m0(k: number): number;
  describe(): string {
    return "C9(" + String(this.c9f0) + "," + String(this.c9f1) + "," + String(this.c9f2) + "," + String(this.c9g) + ")";
  }
}
class D10 extends C9 {
  d10x: number;
  constructor(c0: number, c1: boolean, c2: number, d10x: number) {
    super(c0, c1, c2);
    this.d10x = d10x;
  }
  override m0(k: number): number {
    return (0.5 + this.c9f2);
  }
}
const objs11: C9[] = [new D10(65535, st8.includes(1e21), sacc7, st8.indexOf(3.14159)), new D10((-g0), (0 > 4), (-0), 65536), new D10((g0 % 0.2), (g1 !== g1), (st8[1] ?? 0.5), isg6(st8.indexOf(sacc7), g0)), new D10((~0.1), ((4 + (st8[4] ?? 8)) === st8.length), (1e21 - (-3)), 65536)];
console.log(C9.count, objs11.map((x: C9): string => x.describe()).join(" | "));
const obj13: D10 = new D10(parseInt("a b  c"), fzNull(objs11[7]), g1.length, ((objs11[4]?.c9g ?? 0) + 1e21));
let maybe14: C9 | null = fzOpt<C9>(isFinite(g0), obj13);
console.log(objs11.slice().sort((a: C9, b: C9): number => fzCmp(a.c9f0, b.c9f0)).map((x: C9): string => x.describe()).join(","));
const fs17: ((x: number) => number)[] = [];
for (let i = 0; i < 3; i++) {
  fs17.push((x: number): number => (maybe14?.m0(st8.length) ?? (-1)));
}
console.log(fs17.map((f: (x: number) => number): number => f((9007199254740993 - obj13.m0(obj13.m0((-7)))))).join(","), fs17.length);
