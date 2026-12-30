// An object literal that is a class, for its accessor or its method with `this`, and has a generic function as a property.
const l = {
  get v() { return 1; },
  f: <U,>(u: U) => u,
};
console.log(l.f("a"), l.f(2), l.v, Object.keys(l).join());
let made = 0;
const step = (s: string): string => `${s}${++made}`;
const m = {
  a: step("a"),
  id<U>(u: U): U { return u; },
  pair: <A, B>(a: A, b: B): [A, B] => [a, b],
  b: step("b"),
  both(): string { return this.a + this.b + this.id("!"); },
  set last(v: string) { this.b = v; },
};
m.last = "z";
console.log(m.both(), m.pair(1, "x"), Object.keys(m).join());
