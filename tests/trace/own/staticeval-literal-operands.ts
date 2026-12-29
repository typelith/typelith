// static evaluation audit: operands of literal type are still evaluated: index, in, comparison, typeof, short-circuit, optional chaining, template, switch, destructuring, enum, generics
// operands of expressions whose result the static type already decides are still evaluated (each f records the call)
let log: string[] = [];
function flush(label: string): void { console.log(label + " [" + log.join(",") + "]"); log = []; }
function ka(): "a" { log.push("ka"); return "a"; }
function kb(): "b" { log.push("kb"); return "b"; }
function k0(): 0 { log.push("k0"); return 0; }
function k1(): 1 { log.push("k1"); return 1; }
function kt(): true { log.push("kt"); return true; }
function kf(): false { log.push("kf"); return false; }
function kn(): null { log.push("kn"); return null; }
function ku(): undefined { log.push("ku"); return undefined; }
function ks(): "abc" { log.push("ks"); return "abc"; }
interface O { a: number; b: number }
function mk(): O { log.push("mk"); return { a: 1, b: 2 }; }
function tup(): [number, string] { log.push("tup"); return [7, "x"]; }
enum E { A = 1, B = 2 }
const enum CE { X = 10, Y = 20 }
class C { static s: number = 5; v: number = 3; }
function mc(): C { log.push("mc"); return new C(); }

const o: O = { a: 1, b: 2 };
console.log(o[ka()], o[kb()]); flush("elem read");
o[ka()] = 10; o[kb()] += 5; o[ka()]++; console.log(o.a, o.b); flush("elem write");
console.log(mk()[ka()]); flush("recv+key order");
console.log(ka() in o, (ka() as string) in o); flush("in");
console.log(tup()[k0()], tup()[k1()], tup().length); flush("tuple");
console.log(ks().length, ks()[k0()], ks().charAt(k1())); flush("literal string");
console.log(ka() === "a", ka() !== ka(), k0() === 0, k1() + k1(), k0() < k1(), kt() === true); flush("compare");
console.log(typeof ka(), typeof k0(), typeof kt(), typeof kn(), typeof ku(), typeof mk(), typeof mc()); flush("typeof");
console.log(kt() ? "y" : "n", kf() ? "y" : "n", kt() && ka(), kf() || kb(), kn() ?? ka(), ku() ?? kb(), ka() ?? kb(), !kt(), !kf()); flush("logical");
console.log(mc() instanceof C, mk()?.a, mc()?.v, mk()!.b); flush("instanceof/optchain");
console.log(`${ka()}${k0()}${kt()}`, ka() + kb(), String(ka()), ka().length, ka().toUpperCase()); flush("template");
switch (ka()) { case "a": console.log("sw a"); break; default: console.log("sw other"); }
flush("switch");
if (kt()) console.log("if t"); if (kf()) console.log("if f"); else console.log("else f");
flush("if");
while (kf()) { console.log("never"); }
for (let i = 0; kf(); i++) { console.log("never"); }
do { log.push("body"); } while (kf());
flush("loops");
void ka(); ka(); k0(); kn();
flush("stmt");
console.log(E.A, E.B + k1(), CE.X, CE.Y + k1()); flush("enum");
console.log(ka() as string, <string>kb(), ka() satisfies string, (ka()), k0() as number); flush("assert");
function id<T>(x: T): T { return x; }
console.log(id(ka()), id<"a">(ka()), [ka(), kb()].length, [k0(), k1()][k1()]); flush("generic/array");
let cnt = 0;
function side(): "a" { cnt++; return "a"; }
const m: Record<"a" | "b", number> = { a: 1, b: 2 };
m[side()] += 1; m[side()]++; ++m[side()]; console.log(cnt, m.a); 
const arr: number[] = [1, 2, 3];
arr[k0()]! += 1; arr[k1()]!++; console.log(arr.join(",")); flush("array compound");
console.log(kt() === kt(), kn() === null, ku() === undefined, kn() == null, kn() ?? "d"); flush("nullish");
