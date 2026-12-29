// legal uses of mutable generic containers (no TSS1035)
class Box<T> {
  v: T;
  constructor(v: T) { this.v = v; }
  get(): T { return this.v; }
  each(f: (x: T) => void): void { f(this.v); }
}
interface RBox<T> { get(): T; each(f: (x: T) => void): void; }
class Frozen<T> {
  readonly v: T;
  constructor(v: T) { this.v = v; }
}

const s = new Set<number>([1, 2]);
const rs: ReadonlySet<unknown> = s; // readonly view
const it: Iterable<unknown> = s;
const u: unknown = s;
const c = new Set<unknown>(s); // explicit copy
c.add("x");
const w = s as Set<unknown>; // explicit as
console.log(rs.has(1), rs.size, [...it].length, u === s, c.size, w.size);

const m = new Map<string, number>([["a", 1]]);
const rm: ReadonlyMap<string, unknown> = m;
const m2 = new Map<string, unknown>(m);
m2.set("b", "two");
console.log(rm.get("a"), rm.has("z"), m2.size);
rm.forEach((v, k) => console.log(k, v));

const b = new Box<number>(3);
const rb: RBox<unknown> = b; // read-only interface: no write members
rb.each((x) => console.log("each", x));
const same: Box<number> = b;
const f: Frozen<unknown> = new Frozen<number>(4); // allocation site
const fr = new Frozen<number>(5);
const fv: Frozen<unknown> = fr; // readonly field
console.log(rb.get(), same.v, f.v, fv.v);

function sum(xs: ReadonlySet<number>): number { let t = 0; for (const x of xs) t += x; return t; }
console.log(sum(s));
