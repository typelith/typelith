// The dynamic-`this` probes split out of generic-key.ts (a method taken as a value and called with `.call`);
class V2 {
  constructor(readonly x: number, readonly y: number) {}
  add(o: V2): V2 { return new V2(this.x + o.x, this.y + o.y); }
  scale(k: number): V2 { return new V2(this.x * k, this.y * k); }
}
class Box<T> {
  v: T;
  constructor(v: T) { this.v = v; }
  get(): T { return this.v; }
  set(x: T): void { this.v = x; }
  get value(): T { return this.v; }
  set value(x: T) { this.v = x; }
  swap(x: T): T { const old = this.v; this.v = x; return old; }
}
  const b = new Box<V2>(new V2(1, 2));
  const getter = b.get;
  const g = getter.call(b);
console.log(g.x, g.y);
export {};
