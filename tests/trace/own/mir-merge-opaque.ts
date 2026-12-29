// Regression (fuzz seed 80047): simplify-cfg merged a block holding VD_OPAQUE definitions (temporaries
// written by the embedded ?. subtree) into its predecessor without moving them; --mir-verify then saw a use with no live
// definition inside the never-executed loop body.
function fzOpt<T>(b: boolean, v: T): T | null {
  return b ? v : null;
}
let g1: string = ("ab" + "Ünï").toUpperCase();
let s3: string = g1;
const map10: Map<string, number> = new Map<string, number>([["b", s3.length]]);
const map11: Map<number, string> = new Map<number, string>([[0, "true"]]);
const set12: Set<string> = new Set<string>(["b", "b", "b", "a"]);
function f14(p0: string, p1: string = " pad "): number {
  return ((-100) - (g1.length ^ map11.size));
}
class C26 {
  c26f0: number;
  private _c26v: number = 10;
  constructor(c26f0: number) {
    this.c26f0 = c26f0;
  }
  m0(k: number): number {
    return 100;
  }
  m1(k: number): boolean {
    return `]${this.c26f0}x${"0".replace(",", "_")}${(k <= this.c26f0)}`.startsWith("a b  c");
  }
  m2(k: number): number {
    return Math.imul((this.c26f0 ^ (9007199254740993 * this._c26v)), (((-7) - k) * (4294967295 * (-1))));
  }
}
class D27 extends C26 {
  d27x: number;
  constructor(c0: number, x: number) {
    super(c0);
    this.d27x = x;
  }
}
class D28 extends C26 {
  d28x: boolean;
  constructor(c0: number, x: boolean) {
    super(c0);
    this.d28x = x;
  }
}
class D29 extends D28 {
  constructor(c0: number, c1: boolean, public d29x: number) {
    super(c0, c1);
  }
}
const objs30: C26[] = [new D27(f14(s3, "0"), (map11.size - 65536)), new D28(0.1, set12.has("k1")), new D28((0.2 * 65536), ((map10.get("k2") ?? 0.1) === map11.size))];
const obj32: D29 = new D29((map11.size ^ (objs30[(-2)]?.c26f0 ?? 0)), map11.has(NaN), (map10.get("") ?? 5e-324));
let maybe33: C26 | null = fzOpt<C26>(((9007199254740993 - (-3)) !== (0.1 * (-0))), obj32);
function f34(p0: D28, p1: boolean, p2: boolean): string {
  L37: for (let i36 = 0; i36 < 0; i36++) {
    let w40: number = 0;
    do {
      let v41: boolean = obj32.m1((objs30[7]?.m2(w40) ?? (-1)));
    } while (++w40 < 3);
  }
  return g1.trimEnd();
}
console.log(f34(new D28(Math.ceil((maybe33?.m2(obj32.c26f0) ?? (-1))), ((objs30[3]?.m0((-0)) ?? (-1)) === (maybe33?.c26f0 ?? 2))), Number.isFinite(map11.size), ((map11.has(0) ? 4294967295 : 255) >= objs30.length)));
