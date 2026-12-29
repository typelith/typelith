// `declare z: T` is type only and creates no own property until written (once written it goes to the ext table, after the static fields); a subclass `declare v` does not create a second slot.
class C { a = 1; x?: number; y: number | undefined; declare z: number; b = 2; }
const c = new C();
console.log(Object.keys(c).join(","), "x" in c, "y" in c, "z" in c, JSON.stringify(c));
c.z = 7;
console.log(Object.keys(c).join(","), "z" in c, c.z);
class A { v: number | string = 1; }
class B extends A { declare v: number; }
console.log(Object.keys(new B()).join(","), new B().v);
