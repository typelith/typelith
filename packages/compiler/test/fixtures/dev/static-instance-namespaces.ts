// Static and instance members are two namespaces: a subclass's same-named static method does not replace the inherited instance method;
// super.m() in a static method finds only an ancestor's static m, in an instance method only the instance m (same-named static and instance members in one class are another matter, unused here)
class Base { m(): number { return 1; } get g(): string { return "inst-g"; } }
class OnlyStatic extends Base { static m(): number { return 7; } }
const b: Base = new OnlyStatic();
console.log(b.m(), OnlyStatic.m(), new OnlyStatic().m());

class SBase { static m(): number { return 10; } static get g(): string { return "static-g"; } }
class IMid extends SBase { m(): number { return 50; } get g(): string { return "mid-inst-g"; } }
class Leaf extends IMid {
  static override m(): number { return 2 + super.m(); }
  static sg(): string { return super.g; }
}
class Leaf2 extends IMid {
  override m(): number { return 100 + super.m(); }
  ig(): string { return super.g; }
}
console.log(Leaf.m(), new Leaf2().m(), Leaf.sg(), new Leaf2().ig(), new Leaf().m());

class Top { static s(): string { return "top-static"; } }
class Mid extends Top { s(): string { return "mid-inst"; } }
class Low extends Mid { static override s(): string { return "low>" + super.s(); } t(): string { return "t>" + super.s(); } }
console.log(Low.s(), new Low().s(), new Low().t());
