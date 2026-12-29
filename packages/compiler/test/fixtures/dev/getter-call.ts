// A getter returning a function called with method syntax (`o.m(x)`): both when the static type is a class and when dispatched through an interface,
// the getter is called first to get the function value; subclasses inheriting / overriding the getter dispatch by type_id; exceptions thrown by the getter propagate.
// The getter has no side effects, so the difference in evaluation order (arguments before the getter) is invisible here.
class G {
  tag = 10;
  get m(): (x: number) => number {
    return (x: number): number => x + 1;
  }
}
class C extends G {}
class Over extends G {
  override get m(): (x: number) => number {
    return (x: number): number => x * 2;
  }
}
class Meth {
  m(x: number): number {
    return x - 100;
  }
}
class Bad {
  get m(): (x: number) => number {
    throw "boom";
  }
}
interface View {
  m(x: number): number;
}
const g = new G();
console.log(g.m(3), new C().m(4), new Over().m(5));
const views: View[] = [new G(), new C(), new Over(), new Meth(), { m: (x: number): number => x - 1 }];
for (const v of views) console.log(v.m(7));
try {
  const b: View = new Bad();
  console.log(b.m(1));
} catch (e) {
  console.log("caught", e);
}
