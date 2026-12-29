// The dynamic-`this` probes split out of method-direct.ts (methods taken as values and called with `.call`);
class V2 {
  constructor(readonly x: number, readonly y: number) {}
  add(o: V2): V2 { return new V2(this.x + o.x, this.y + o.y); }
}
class Seg { constructor(readonly a: V2, readonly b: V2, readonly tag: string) {} }
class Holder {
  v: V2;
  n = 0;
  constructor(v: V2) { this.v = v; }
  get(): V2 { return this.v; }
  set(x: V2): void { this.v = x; this.n++; }
  bump(d: V2, k: number): V2 { this.v = new V2(this.v.x + d.x * k, this.v.y + d.y * k); return this.v; }
  seg(to: V2, tag: string): Seg { return new Seg(this.v, to, tag); }
  take(s: Seg): number { this.v = s.b; return s.a.x + s.b.y + s.tag.length; }
  area(): number { return this.v.x * this.v.y; }       // overridden by a subclass
  mix(o: V2): V2 { return this.v.add(o); }              // overridden by a subclass
  self(): Holder { return this; }
}
class Scaled extends Holder {
  constructor(v: V2, public k: number) { super(v); }
  override area(): number { return super.area() * this.k; }
  override mix(o: V2): V2 { const m = super.mix(o); return new V2(m.x * this.k, m.y * this.k); }
  twice(): V2 { return this.get().add(this.get()); }   // the only, inherited implementation
}
class Deep extends Scaled {
  override mix(o: V2): V2 { return new V2(o.y, o.x); }
}
  const h = new Holder(new V2(1, 2));
  const sc = new Scaled(new V2(2, 3), 10);
  const dp = new Deep(new V2(4, 5), 2);
  const g = h.get;
  const m = sc.mix;
  const got = g.call(dp);
  const mixed = m.call(sc, new V2(1, 1));
console.log(got.x, mixed.x, mixed.y);
export {};
