// fuzz 326841: TFA receiver sets are not filtered by declared type (a map callback parameter joins two maps) and the invoke method is reached through K58.describe;
// the pruning pre-scan (main.ts pruneUnreachable) must count the selectors of member access sites, otherwise compilation fails with an internal error
function fzU(i: number): number | string {
  return (i | 0) % 2 === 0 ? i : "u" + i;
}
function fzOpt<T>(b: boolean, v: T): T | null {
  return b ? v : null;
}
function fzStr(u: number | string): string {
  return typeof u === "string" ? u : String(u);
}
let g0: number = 1;
let g2: string = ((g0 > 0.2) ? (1e308).toString() : ("x-y-z" + ""));
let g3: string = String((g0 <= g0));
const arr9: number[] = [3.14159];
let ns15: number | string = fzU(arr9.length);
class C19 {
  static count: number = 0;
  c19f0: number;
  readonly c19f1: string;
  readonly c19f2: string;
  constructor(c19f0: number, c19f1: string, c19f2: string) {
    this.c19f0 = c19f0;
    this.c19f1 = c19f1;
    this.c19f2 = c19f2;
  }
  set c19g(v: number) {
  }
  m0(k: number): boolean {
    return (4 <= 0);
  }
  describe(): string {
    return "C19(" + String(this.c19f0) + "," + String(this.c19f1) + "," + String(this.c19f2) + "," + String(this.c19g) + ")";
  }
}
class D20 extends C19 {
  constructor(c0: number, c1: string, c2: string, public d20x: boolean) {
    super(c0, c1, c2);
  }
}
class D21 extends C19 {
  constructor(c0: number, c1: string, c2: string, public d21x: number) {
    super(c0, c1, c2);
  }
}
const objs22: C19[] = [new D21(Math.max(3, (-Infinity)), g3, (((-1) >= (-2)) ? fzStr(ns15) : fzStr(ns15)), (7 & 1e308))];
console.log(C19.count, objs22.map((x: C19): string => x.describe()).join(" | "));
const obj24: D20 = new D20(((objs22[6]?.c19f0 ?? (-1)) * 1000), (arr9.indexOf(g3.length)).toString(), "NaN".replaceAll("a", "_"), arr9.includes(9007199254740991));
let maybe25: C19 | null = fzOpt<C19>((7 > g2.length), obj24);
interface I57 {
  i57m(k: number): string;
}
class K58 implements I57 {
  constructor(public i570: number, public i571: boolean, public i572: string) {
  }
  i57m(k: number): string {
    return (this.i572 + this.i572).padEnd(6, ".");
  }
  describe(): string {
    return "K58";
  }
}
const iv60: I57 = new K58((2147483648 | 0), (4 >= 2), `[${2147483647}v=${"abc"}${(maybe25?.m0(0.3) ?? false)}`);
const ivs61: I57[] = [iv60];
console.log(ivs61.map((x: I57): string => x.i57m(0)).join(","));
