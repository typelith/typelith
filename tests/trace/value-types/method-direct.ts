// Methods on ordinary classes whose parameters / result are value classes. When the declared CHA determines a single implementation the call site calls the expanded one directly (leaf slots in, multiple results out);
// methods redeclared by subclasses, method values and interface / union receivers go through the boxed entry. Both paths behave the same.
class V2 {
  constructor(readonly x: number, readonly y: number) {}
  add(o: V2): V2 { return new V2(this.x + o.x, this.y + o.y); }
}
class Seg { constructor(readonly a: V2, readonly b: V2, readonly tag: string) {} }

let log = "";
function note(s: string): number { log += s; return s.length; }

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
interface HasGet { get(): V2 }
function viaIface(h: HasGet): number { return h.get().x * 10 + h.get().y; }
function viaBase(h: Holder, o: V2): string { const m = h.mix(o); return m.x + "/" + m.y + "/" + h.area(); }

function run(): void {
  const h = new Holder(new V2(1, 2));
  h.set(h.get().add(new V2(10, 20)));
  const r = h.bump(new V2(1, -1), 3);
  console.log(h.v.x, h.v.y, r.x, r.y, h.n, h.self().get().y);
  const s = h.seg(new V2(7, 9), "ab");
  console.log(s.a.x, s.b.y, s.tag, h.take(s), h.v.x, h.v.y);
  // evaluation order: receiver, then arguments left to right, once each
  const hs = [h, new Holder(new V2(100, 200))];
  let i = 0;
  const out = hs[i++]!.bump(new V2(note("a"), note("bb")), note("ccc"));
  console.log(out.x, out.y, i, log);
  const sc = new Scaled(new V2(2, 3), 10);
  const dp = new Deep(new V2(4, 5), 2);
  const all: Holder[] = [h, sc, dp];
  console.log(all.map((x) => viaBase(x, new V2(1, 1))).join(" "));
  console.log(sc.twice().x, dp.twice().y, sc.get().x, viaIface(h), viaIface(dp), viaIface({ get: () => new V2(8, 9) }));
  const got = dp.get();
  const mixed = sc.mix(new V2(1, 1));
  const maybe: Holder | null = i > 0 ? sc : null;
  const opt = maybe?.get();
  console.log(got.x, mixed.x, mixed.y, opt === undefined ? -1 : opt.y, maybe === null ? 0 : maybe.bump(new V2(1, 1), 2).x);
  let threw = "";
  try { (null as unknown as Holder).get(); } catch (e) { threw = "threw"; }
  console.log(threw);
}
run();
