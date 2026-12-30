// An override may return a narrower type than the method it overrides, down to a primitive. A direct call that the compiler makes must
// give the caller the type the source was checked with, or fail where the value is used as something it is not.
interface Printable { toString(): string }
interface Sized { readonly length: number }

class B {
  m(): Printable { return { toString: () => "b" }; }
  sized(): Sized { return { length: 1 }; }
  one(): number | string { return "one"; }
  maybe(): number | undefined { return undefined; }
  self(): B { return this; }
  get p(): Printable { return "p"; }
}
class C extends B {
  k = 3;
  override m(): number { return 7; }
  override sized(): string { return "four"; }
  override one(): number { return 1; }
  override maybe(): number { return 5; }
  override self(): C { return this; }
  override get p(): boolean { return true; }
}
class D extends C { override m(): number { return 8; } }

function direct(): string {
  const c: B = new C();
  return [c.m().toString(), c.sized().length, c.one(), c.maybe() ?? "none", c.self().m().toString(), c.p.toString()].join();
}
console.log(direct());

function either(flag: boolean): string {
  const c: B = flag ? new C() : new B();
  return [c.m().toString(), c.sized().length, c.one(), c.maybe() ?? "none", c.self() === c, c.p.toString()].join();
}
console.log(either(true), either(false));

function loop(n: number): number {
  const c: B = new D();
  let sum = 0;
  for (let i = 0; i < n; i++) { const v = c.one(); if (typeof v === "number") sum += v; sum += c.m().toString().length; }
  return sum;
}
console.log(loop(10));

// After `b.v = x` the checker takes the property to have the type of x; the getter decides what it is
class V {
  get v(): number | string { return "a"; }
  set v(x: number | string) {}
}
class NumberOnly extends V { override get v(): number { return 1; } override set v(x: number) {} }
class NumberRead extends V { override get v(): number { return 1; } override set v(x: number | string) {} }

function probe(name: string, node: unknown, f: () => unknown): void {
  let right: boolean;
  try { right = Object.is(f(), node); } catch (e) { right = e instanceof TypeError; }
  console.log(name, right);
}
probe("setter with a narrower parameter", 1, () => { const b: V = new NumberOnly(); b.v = "s"; return b.v; });
probe("setter with the same parameter", 1, () => { const b: V = new NumberRead(); b.v = "s"; return b.v; });
probe("as a string", undefined, () => { const b: V = new NumberRead(); b.v = "s"; return b.v.length; });

class Left { x = 1; y = "left"; }
class Right { a = 2.5; b = 3.5; }
class Holder {
  get item(): Left | Right { return new Left(); }
  set item(x: Left | Right) {}
}
class LeftHolder extends Holder { override get item(): Left { return new Left(); } override set item(x: Left | Right) {} }
probe("field of another class", undefined, () => { const h: Holder = new LeftHolder(); h.item = new Right(); return h.item.b; });

// Not narrowed by an assignment: the same calls through a real union
const holders: Holder[] = [new Holder(), new LeftHolder()];
console.log(holders.map(h => h.item instanceof Left ? h.item.y : "right").join());
