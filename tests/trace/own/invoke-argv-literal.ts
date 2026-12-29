// generic calls whose arguments are literals (.call of method values, closures in function arrays, rest parameters) call lith_invoke_args through a stack buffer
class Acc {
  k: number;
  constructor(k: number) {
    this.k = k;
  }
  get(x: number): number {
    return this.k + x;
  }
  sum(...xs: number[]): number {
    let s = this.k;
    for (const x of xs) s += x;
    return s;
  }
}
function rest(a: number, ...more: string[]): string {
  return a + ":" + more.join("/");
}
const o = new Acc(10);
const m = o.get;
console.log(m.call(o, 5));
const sm = o.sum;
console.log(sm.call(o), sm.call(o, 1), sm.call(o, 1, 2, 3));
const fs: ((x: number) => number)[] = [(x) => x + 1, (x) => x * 2];
let t = 0;
for (let i = 0; i < 1000; i++) t += fs[i & 1]!(i);
console.log(t);
const r: (a: number, ...m: string[]) => string = rest;
const rs = [r];
console.log(rs[0]!(1), rs[0]!(2, "a"), rs[0]!(3, "a", "b"));
const f2: ((a: string, b: string) => string)[] = [(a, b) => a + b + "!"];
let acc = "";
for (let i = 0; i < 3; i++) acc = f2[0]!(acc, "x" + i);
console.log(acc);
try {
  const bad = [null as unknown as (x: number) => number];
  bad[0]!(1);
} catch (e) {
  console.log("caught");
}
function thrower(x: number): number {
  if (x > 2) throw new Error("big " + x);
  return x;
}
const ts = [thrower];
try {
  for (let i = 0; i < 5; i++) console.log(ts[0]!(i));
} catch (e) {
  console.log("caught", (e as Error).message);
}
