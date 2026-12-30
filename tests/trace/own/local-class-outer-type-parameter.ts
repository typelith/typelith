// A class or an interface in a generic function whose members use the type parameters of the function.
function make<T>(x: T): T {
  class Box {
    v: T;
    constructor(v: T) { this.v = v; }
    get(): T { return this.v; }
  }
  return new Box(x).get();
}
console.log(make(1), make("s"), make({ a: 1 }).a);
function pair<A, B>(a: A, b: B): [A, B, number] {
  class Pair<C> {
    readonly parts: [A, B, C];
    constructor(a: A, b: B, c: C) { this.parts = [a, b, c]; }
  }
  return new Pair(a, b, 3).parts;
}
console.log(pair(1, "b"));
function shape<T>(x: T): T {
  interface Held { v: T }
  const h: Held = { v: x };
  return h.v;
}
console.log(shape(2), shape("t"));
class Outer<T> {
  run(x: T): T[] {
    class Cell<U> { t: T; u: U; constructor(t: T, u: U) { this.t = t; this.u = u; } both(): [T, U] { return [this.t, this.u]; } }
    const [t, u] = new Cell(x, x).both();
    return [t, u];
  }
}
console.log(new Outer<number>().run(3), new Outer<string>().run("q"));
