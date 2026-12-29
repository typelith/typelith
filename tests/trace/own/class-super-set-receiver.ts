// `super.x = v` with no setter on the base chain, in the forms TypeScript admits (ECMA-262 SuperProperty assignment:
// PutValue -> [[Set]] on the home object's prototype with Receiver = this, OrdinarySet): over a base method (a writable
// data property of the base prototype) or a base static field / static method (writable data properties of the base
// constructor), JS defines `x` on the receiver (`this`), never on the base.

// instance side: the base has a method `m`
class Base {
  m(): string { return "Base.m"; }
}
class Derived extends Base {
  replace(): string {
    const r = (super.m = (): string => "own m");
    return r();
  }
  own(): string { return this.m(); }
  viaSuper(): string { return super.m(); }
}
const d1 = new Derived();
const d2 = new Derived();
console.log(d1.own(), d1.viaSuper());
console.log(d1.replace());
console.log(d1.own(), d1.viaSuper(), d2.own());
console.log(Object.hasOwn(d1, "m"), Object.hasOwn(d2, "m"), Object.keys(d1).join(","));
console.log(new Base().m());

// static side: `super.x = v` in a static method of the derived class defines x on the derived constructor (the
// receiver); the base keeps its own
class SBase {
  static count: number = 5;
  static hello(): string { return "SBase.hello"; }
}
class SDerived extends SBase {
  static bump(): number { super.count = 9; return super.count; }
  static swap(): string { super.hello = (): string => "SDerived.hello"; return this.hello(); }
}
console.log(SBase.count, SDerived.count, Object.hasOwn(SDerived, "count"));
console.log(SDerived.bump(), SBase.count, SDerived.count, Object.hasOwn(SDerived, "count"));
console.log(SDerived.swap(), SBase.hello(), SDerived.hello());

// Calls through a base type and detached values see the own property. Deletion exposes the prototype again.
function readBase(b: Base): string { return b.m(); }
const saved = d1.m;
console.log(readBase(d1), saved(), d1.replace(), Object.keys(d1).join(","));
console.log(Reflect.deleteProperty(d1, "m"), readBase(d1), Object.hasOwn(d1, "m"));

// The home class determines where lookup starts. An inherited writer still receives the actual constructor.
class Leaf extends SDerived {
  static fromParent(): string { return super.count + " " + super.hello(); }
}
console.log(Leaf.count, Leaf.hello(), Leaf.fromParent(), Object.hasOwn(Leaf, "count"));
console.log(Leaf.bump(), Leaf.count, Object.hasOwn(Leaf, "count"), SBase.count);
class HasCount extends SDerived { static override count: number = 41; }
console.log(HasCount.count, HasCount.bump(), HasCount.count, SBase.count);
