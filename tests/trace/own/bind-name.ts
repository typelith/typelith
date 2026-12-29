// Function.prototype.bind: the bound function's name is "bound " + target.name, read from the target at bind time
// (ECMA-262 Function.prototype.bind steps 9-10, SetFunctionName with prefix "bound"), next to its length (own/bind-length).
// Both are own properties of the bound function and neither is enumerable.
function add(a: number, b: number): number { return a + b; }
const arrow = (x: number, y: number): number => x - y;
class Pt {
  constructor(public x: number) {}
  scaled(k: number, j: number): number { return this.x * k + j; }
  static make(x: number): Pt { return new Pt(x); }
}
const anon = [(n: number): number => n + 1][0]!;

const b1 = add.bind(null, 1);
console.log(b1.name, b1.length, b1(2));
console.log(arrow.bind(null).name, arrow.bind(null, 3).length);
const twice = add.bind(null).bind(null, 1);
console.log(twice.name, twice.length, twice(5));
const p = new Pt(4);
const m = p.scaled.bind(p, 10);
console.log(m.name, m.length, m(1));
const mk = Pt.make.bind(null);
console.log(mk.name, mk.length, mk(9).x);
const a = anon.bind(null);
console.log(JSON.stringify(a.name), a.length, a(1));
console.log(Object.hasOwn(b1, "name"), Object.hasOwn(b1, "length"), Object.keys(b1).length);
console.log(add.name, add.length, typeof b1);
