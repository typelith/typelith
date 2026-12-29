// method values with JS semantics: `a.f` takes the method without binding this; this is decided by how it is called
class Acc {
  constructor(public n: number) {}
  add(k: number): number {
    return this.n + k;
  }
  label(): string {
    return "acc";
  }
}
class Acc2 extends Acc {
  override add(k: number): number {
    return this.n * 100 + k;
  }
}
const a = new Acc(1);
const b = new Acc(2);
const f = a.add;
console.log(typeof f, f.name, f.length);
console.log(f.call(a, 10), f.call(b, 10), a.add.call(b, 5), a.add.apply(b, [6]));
console.log([1, 2, 3].map(a.add.bind(b)).join(","));
const lbl = a.label;
console.log(lbl());

// subclass override: the method of the receiver's actual class is taken
const base: Acc = new Acc2(3);
const g = base.add;
console.log(g.call(base, 4), g.call(new Acc2(5), 4));

// method values on a structurally typed (interface) receiver
interface Adder {
  add(k: number): number;
}
const viaIface: Adder = new Acc(7);
const h = viaIface.add;
console.log(h.call(new Acc(8), 1), h.call(viaIface, 1));

// method values of object literals
const lit = {
  v: 1,
  get(): number {
    return this.v;
  },
};
const getter = lit.get;
console.log(getter.call({ v: 42, get: lit.get }), getter.call(lit));

// method values on a union receiver
function pick(o: Acc | Acc2): (k: number) => number {
  return o.add;
}
console.log(pick(new Acc2(1)).call(new Acc2(9), 1), pick(new Acc(1)).call(new Acc2(9), 1));

// saved as a callback, later given this with call
const table: { fn: (k: number) => number; self: Acc }[] = [
  { fn: a.add, self: b },
  { fn: base.add, self: base },
];
for (const e of table) console.log(e.fn.call(e.self, 0));
