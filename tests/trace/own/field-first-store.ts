// The first value of a field of a new object, and every way in which it is not the first one.
class Leaf { n: number; constructor(n: number) { this.n = n; } }
const kept: unknown[] = [];

class Half {
  a: Leaf; b: Leaf | undefined;
  constructor(n: number, stop: boolean, seen: boolean) {
    this.a = new Leaf(n);
    if (seen) kept.push(this);
    if (stop) throw new Error("stop " + n);
    this.b = new Leaf(n + 1);
  }
}

class Base {
  tag: Leaf = new Leaf(1);
  readonly name: string;
  constructor(name: string) { this.name = name; this.begin(); this.tag = new Leaf(this.tag.n + 10); }
  begin(): void { this.tag = new Leaf(2); }
}
class Early extends Base {
  own: Leaf | undefined; late: Leaf = new Leaf(4);
  constructor(name: string) { super(name); if (this.own === undefined) this.own = new Leaf(5); this.tag = new Leaf(this.tag.n + 100); }
  override begin(): void { this.own = new Leaf(3); this.late = new Leaf(6); this.tag = new Leaf(7); }
}
class Again extends Base { override tag: Leaf = new Leaf(8); }

class Set1 {
  log: string[] = []; #v: Leaf = new Leaf(0);
  constructor(n: number) { this.v = new Leaf(n); this.v = new Leaf(n + 1); }
  get v(): Leaf { return this.#v; }
  set v(x: Leaf) { this.log.push(this.#v.n + ">" + x.n); this.#v = x; }
}

class Paths {
  x: Leaf; y: Leaf; z: Leaf | null = null;
  constructor(n: number) {
    if (n % 2 === 0) this.x = new Leaf(n); else this.x = new Leaf(-n);
    if (n % 3 === 0) this.x = new Leaf(n * 100);
    this.y = new Leaf(0);
    for (let i = 0; i < n; i++) this.y = new Leaf(this.y.n + i);
    try { this.z = new Leaf(n); if (n > 3) throw new Error("z"); } catch { this.z = new Leaf(1000 + n); }
    const set = (): void => { this.y = new Leaf(this.y.n + 1); };
    set();
    this.y = new Leaf(this.y.n * 2);
  }
}

class Same { self: Same; twice: Leaf; constructor(l: Leaf) { this.self = this; this.twice = l; this.twice = l; } }

let sum = 0;
for (let i = 0; i < 20000; i++) {
  for (const [stop, seen] of [[true, false], [false, true], [true, true]] as const) {
    try { const h = new Half(i, stop, seen); sum += h.a.n + (h.b?.n ?? 0); } catch (e) { sum += (e as Error).message.length; }
  }
  if (kept.length > 64) { for (const h of kept as Half[]) sum += h.a.n + (h.b?.n ?? 0); kept.length = 0; }
  const e = new Early("e"), g = new Again("a"), s = new Set1(i), p = new Paths(i % 7), l = new Leaf(i), t = new Same(l);
  sum += e.tag.n + e.own!.n + e.late.n + g.tag.n + s.v.n + s.log.length + p.x.n + p.y.n + p.z!.n + t.self.twice.n + l.n;
}
console.log(sum);
const e = new Early("e"), p = [0, 1, 2, 3, 4, 5, 6].map((n) => new Paths(n));
console.log(e.tag.n, e.own!.n, e.late.n, new Again("a").tag.n, new Set1(5).log.join(), p.map((q) => [q.x.n, q.y.n, q.z!.n].join(":")).join(" "));

// Frozen on one path only, and by an earlier turn of a loop: the next write is refused.
class Locked {
  v: Leaf;
  constructor(n: number) {
    this.v = new Leaf(n);
    if (n % 2 === 1) Object.freeze(this);
    try { this.v = new Leaf(-n); } catch (e) { console.log(n, (e as Error).name); }
  }
}
function turns(at: number): string {
  const l = new Leaf(0), told: number[] = [];
  for (let i = 1; i < 5; i++) {
    try { l.n = i; } catch { told.push(i); }
    if (i === at) Object.freeze(l);
  }
  return l.n + "/" + told.join();
}
console.log(new Locked(1).v.n, new Locked(2).v.n, turns(2), turns(9));

class Thrown {
  v: Leaf;
  constructor() {
    this.v = new Leaf(1);
    try { throw this; } catch (e) { Object.freeze(e); }
    try { this.v = new Leaf(2); } catch (e) { console.log((e as Error).name); }
  }
}
console.log(new Thrown().v.n);
export {};
