// Function `length` counts the parameters before the first default value or rest parameter.
function f0(a: number, b = 1, c?: number): number { return a + b + (c ?? 0); }
function f1(a: number, b: number, ...rest: number[]): number { return a + b + rest.length; }
function f2(a = 0, b?: number): number { return a + (b ?? 0); }
function f3(a: number, b?: number,): number { return a + (b ?? 0); }
const arrow = (x: unknown, y = 39,): unknown => [x, y];
const fexpr = function (p: string, q: string = "q", r?: string): string { return p + q + (r ?? ""); };
function* gen(a: number, b = 2): Generator<number> { yield a + b; }
async function af(a: number, b = 2): Promise<number> { return a + b; }
const obj = {
  m(a: number, b = 1): number { return a + b; },
  *g(a: number, b = 1): Generator<number> { yield a + b; },
};
class K {
  static s(a: number, b = 1, c = 2): number { return a + b + c; }
  static *sg(a = 1): Generator<number> { yield a; }
  static async sa(a: number, b = 1): Promise<number> { return a + b; }
  m(a: number, b: number, c = 3): number { return a + b + c; }
}
console.log(f0.length, f1.length, f2.length, f3.length, arrow.length, fexpr.length);
console.log(gen.length, af.length, obj.m.length, obj.g.length);
console.log(K.s.length, K.sg.length, K.sa.length, new K().m.length);
console.log(f0(1), f1(1, 2, 3), f2(), f3(4), arrow(1), fexpr("p"), [...gen(1)], obj.m(2), K.s(1));
af(1).then((v) => console.log("af", v));
