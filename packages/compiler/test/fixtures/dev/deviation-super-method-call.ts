// Registered subset deviation: a method value taken through the base static type points at the subclass implementation,
// and `.call(plain base instance)` checks this at the closure entry against the implementing class and throws TypeError (memory safety requires it: nominal classes read fields by layout); V8 runs it (the missing
// subclass field reads undefined, printing NaN). The expected output is in the .dev.expected of the same name.
class Sq {
  side: number;
  constructor(side: number) { this.side = side; }
  area(): number { return this.side * this.side; }
}
class Big extends Sq {
  scale = 10;
  override area(): number { return this.side * this.side * this.scale; }
}
const plain: Sq = new Sq(2);
const viaBase: Sq = new Big(3);
const m = viaBase.area;
console.log(m.call(viaBase), m.call(new Big(1)));
try {
  console.log(m.call(plain));
} catch (e) {
  console.log("threw", "" + e);
}
