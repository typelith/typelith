// Value classes as type arguments of user generic classes / functions get variants by the nominal value class (key KEY_V), with fields expanded into leaf slots, not through the erased ABI.
// Only arithmetic and structural observations, no identity, so the output matches Node.
class V2 {
  constructor(readonly x: number, readonly y: number) {}
  add(o: V2): V2 { return new V2(this.x + o.x, this.y + o.y); }
  scale(k: number): V2 { return new V2(this.x * k, this.y * k); }
}
class Tag { constructor(readonly name: string, readonly at: V2) {} }
class Pt { constructor(public x: number, public y: number) {} }

class Box<T> {
  v: T;
  constructor(v: T) { this.v = v; }
  get(): T { return this.v; }
  set(x: T): void { this.v = x; }
  get value(): T { return this.v; }
  set value(x: T) { this.v = x; }
  swap(x: T): T { const old = this.v; this.v = x; return old; }
}
class Stack<T> {
  items: T[] = [];
  push(x: T): void { this.items.push(x); }
  pop(): T | undefined { return this.items.pop(); }
  at(i: number): T { return this.items[i]!; }
  put(i: number, x: T): void { this.items[i] = x; }
  size(): number { return this.items.length; }
  each(f: (x: T, i: number) => void): void { for (let i = 0; i < this.items.length; i++) f(this.items[i]!, i); }
}
class Pair<A, B> {
  constructor(public a: A, public b: B) {}
  first(): A { return this.a; }
  second(): B { return this.b; }
  flip(): Pair<B, A> { return new Pair<B, A>(this.b, this.a); }
}
// a two-slot container without a swapping method: each parameter is keyed separately (Pair falls back as a whole because flip returns a swapped instance; the fallback path must be right too)
class Duo<A, B> {
  constructor(public a: A, public b: B) {}
  first(): A { return this.a; }
  second(): B { return this.b; }
  setBoth(a: A, b: B): void { this.a = a; this.b = b; }
}
class VBox extends Box<V2> {
  constructor(v: V2, public extra: number) { super(v); }
  norm1(): number { return Math.abs(this.v.x) + Math.abs(this.v.y) + this.extra; }
}
class Wrap<U> extends Box<U> {
  constructor(v: U, public label: string) { super(v); }
  both(): Pair<U, string> { return new Pair<U, string>(this.v, this.label); }
}
function peek<T>(s: Stack<T>): T { return s.at(s.size() - 1); }
function fill<T>(s: Stack<T>, x: T, n: number): void { for (let i = 0; i < n; i++) s.push(x); }
function rebox<T>(b: Box<T>): Box<T> { return new Box<T>(b.get()); }

function run(): void {
  const b = new Box<V2>(new V2(1, 2));
  console.log(b.get().x, b.get().y, b.v.x, b.value.y);
  b.set(b.get().add(new V2(10, 20)));
  b.value = b.value.scale(2);
  const old = b.swap(new V2(-1, -2));
  console.log(old.x, old.y, b.v.x, b.v.y);

  const s = new Stack<V2>();
  for (let i = 0; i < 6; i++) s.push(new V2(i, i * i));
  s.put(2, s.at(2).add(s.at(5)));
  let acc = new V2(0, 0);
  s.each((p, i) => { acc = acc.add(p.scale(i + 1)); });
  const last = s.pop();
  console.log(acc.x, acc.y, s.size(), last === undefined ? -1 : last.y, peek(s).x, peek(s).y);
  fill(s, new V2(7, 8), 3);
  console.log(s.size(), s.items.length, s.items[s.items.length - 1]!.y);

  const p1 = new Pair<V2, number>(new V2(3, 4), 5);
  const p2 = p1.flip();
  const p3 = new Pair<V2, Tag>(new V2(1, 1), new Tag("t", new V2(9, 8)));
  const p4 = new Pair<Pt, V2>(new Pt(6, 7), new V2(8, 9));
  console.log(p1.first().x + p1.second(), p2.first() + p2.second().y, p3.second().name, p3.second().at.x, p3.flip().first().at.y, p4.first().x + p4.second().y);
  p3.b = new Tag("u", p3.a.add(p3.b.at));
  console.log(p3.b.name, p3.b.at.x, p3.b.at.y);

  const d1 = new Duo<V2, number>(new V2(3, 4), 5);
  const d2 = new Duo<number, V2>(6, new V2(7, 8));
  const d3 = new Duo<V2, Tag>(new V2(1, 1), new Tag("d", new V2(2, 3)));
  const d4 = new Duo<V2, V2>(new V2(1, 2), new V2(3, 4));
  d1.setBoth(d1.first().scale(2), d1.second() + 1);
  d4.setBoth(d4.second(), d4.first());
  d3.b = new Tag(d3.b.name + "!", d3.a.add(d3.b.at));
  console.log(d1.a.x, d1.a.y, d1.b, d2.a + d2.second().y, d3.second().name, d3.b.at.x, d3.b.at.y, d4.a.x, d4.b.y, JSON.stringify(d4));

  const vb = new VBox(new V2(-3, 4), 1);
  vb.set(vb.get().scale(2));
  const w = new Wrap<V2>(new V2(5, 6), "w");
  const wn = new Wrap<number>(1.5, "n");
  const both = w.both();
  console.log(vb.norm1(), vb.extra, w.get().x, both.first().y, both.second(), wn.get() * 2, wn.both().first());

  const rb = rebox(b);
  rb.set(new V2(100, 200));
  console.log(rb.get().x, b.get().x);
  const boxes: Box<V2>[] = [new Box<V2>(new V2(1, 2)), new Box<V2>(new V2(3, 4)), rb];
  let t = new V2(0, 0);
  for (const x of boxes) t = t.add(x.get());
  const g = b.get();
  const maybe: Box<V2> | null = t.x > 5 ? new Box<V2>(t) : null;
  console.log(t.x, t.y, boxes.map((x) => x.v.x * 2).join(","), g.x, maybe === null ? "none" : maybe.get().y);
  console.log(JSON.stringify(b), JSON.stringify(p1), JSON.stringify(vb), Object.keys(w).join(","), JSON.stringify(s.items.slice(0, 2)));
  const inc = (): number => { b.set(b.get().add(new V2(1, 1))); return b.get().x + b.get().y; };
  console.log(inc(), inc(), b.v.x);
}
run();
