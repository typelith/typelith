// release regression: devirtualization must not bypass the parameter check of a method entry (overrides with bivariant parameters), and taking a method as a value must not swallow the receiver check.
class Animal {
  kind(): string { return "animal"; }
}
class Dog extends Animal {
  bark(): string { return "woof"; }
  override kind(): string { return "dog"; }
}
class Cat extends Animal {}
abstract class Handler {
  abstract handle(a: Animal): string;
}
class DogHandler extends Handler {
  override handle(d: Dog): string { return d.bark(); }
}
function run(h: Handler, a: Animal): string {
  return h.handle(a);
}
console.log(run(new DogHandler(), new Dog()));
try {
  console.log(run(new DogHandler(), new Cat()));
} catch (e) {
  console.log("bivariant: TypeError", e instanceof TypeError);
}

class P {
  m(): number { return 1; }
  get g(): number { return 2; }
}
class Q extends P {}
const ps: P[] = [];
try {
  const f = ps[0]!.m;
  console.log(typeof f);
} catch (e) {
  console.log("method value: TypeError", e instanceof TypeError);
}
const q: P = new Q();
console.log(q.m(), q.g, q.m === new P().m);
