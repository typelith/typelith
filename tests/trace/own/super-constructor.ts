// `super.constructor` in an instance member is the base class.
class A { tag = "a"; }
class B extends A {
  who(): string { return super.constructor.name; }
  same(): boolean { return super.constructor === A; }
  get base(): string { return super.constructor.name; }
  own(): string { return this.constructor.name; }
}
class C extends B { override who(): string { return super.constructor.name + super.who(); } }
console.log(new B().who(), new B().same(), new B().base, new B().own());
console.log(new C().who(), new C().same(), new C().base, new C().own());
class E extends Error { up(): string { return super.constructor.name; } }
console.log(new E("x").up());
