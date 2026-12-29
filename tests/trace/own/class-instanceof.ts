// instanceof across a hierarchy.
class A {
  tag(): string {
    return "A";
  }
}
class B extends A {
  override tag(): string {
    return "B";
  }
}
class C extends B {}
class D extends A {}
class E {}
const objs: A[] = [new A(), new B(), new C(), new D()];
for (const o of objs) {
  console.log(o.tag(), o instanceof A, o instanceof B, o instanceof C, o instanceof D);
}
const e = new E();
console.log(e instanceof E);
function kind(x: A | E): string {
  if (x instanceof C) return "C";
  if (x instanceof B) return "B";
  if (x instanceof A) return "A";
  return "E";
}
console.log(kind(new C()), kind(new B()), kind(new D()), kind(new E()));
function pick(n: number): A | null {
  return n > 0 ? new B() : null;
}
const none = pick(0);
const some = pick(1);
console.log(none instanceof A, some instanceof A, some instanceof B, some instanceof C);

function readLeaf(x: unknown): string {
  if (x instanceof C || x instanceof D) return x.tag();
  return "other";
}
console.log(readLeaf(new C()), readLeaf(new D()), readLeaf(new B()), readLeaf(null), readLeaf([]));
