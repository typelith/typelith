// A call through a getter reads the property (runs the getter) before it evaluates the arguments, as in JS;
// a method call is unchanged (reading a method is not observable). Receivers: a class instance, `this`, a union.
let log = "";
function arg(n: number): number { log += `arg${n} `; return n; }
class A {
  get fn(): (x: number) => number { log += "getA "; return (x: number): number => x + 1; }
  get boom(): (x: number) => number { log += "boom "; throw new Error("from getter"); }
  get sum(): (...xs: number[]) => number { log += "getSum "; return (...xs: number[]): number => xs.reduce((s, x) => s + x, 0); }
  m(x: number): number { log += "m "; return x * 2; }
  viaThis(): number { return this.fn(arg(1)); }
}
class B {
  get fn(): (x: number) => number { log += "getB "; return (x: number): number => x + 10; }
}
const a = new A();
console.log(a.fn(arg(2)), log); log = "";
console.log(a.viaThis(), log); log = "";
console.log(a.m(arg(3)), log); log = "";
try { a.boom(arg(4)); } catch (e) { console.log("caught", (e as Error).message, log); } log = "";
const pick = (i: number): A | B => (i === 0 ? new A() : new B());
for (let i = 0; i < 2; i++) { console.log(pick(i).fn(arg(5 + i)), log); log = ""; }
function spread(...xs: number[]): number { return a.sum(...xs.map(arg)); }
console.log(spread(7, 8), log);
