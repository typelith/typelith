// Reflect.set adds a deleted property again, as the plain write does.
class C {
  a?: number = 1;
  b?: string = "b";
}
const c = new C();
delete c.a;
console.log(Reflect.set(c, "a", 7), c.a, "a" in c);
delete c.b;
console.log("b" in c, Reflect.set(c, "b", "again"), c.b);
class D extends C {
  d?: number[] = [1];
}
const d = new D();
delete d.a;
delete d.d;
console.log(Object.keys(d).join(), Reflect.set(d, "a", 1), Reflect.set(d, "d", [2]), d.a, d.d);
delete d.a;
Object.freeze(d);
console.log(Reflect.set(d, "a", 5), d.a, Reflect.set(d, "b", "x"), d.b);
