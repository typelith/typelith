interface P { a: number; b: number }
function id<T>(x: T): T {
  return x;
}

// an object with more members than its static type: JS copies `extra` too (the target gains the key)
const wide = { a: 1, b: 2, extra: 3 };
const narrow: P = wide;
const t1: P = { a: 0, b: 0 };
Object.assign(t1, narrow);
console.log(JSON.stringify(t1), Object.keys(t1).join());

// a subclass instance seen as its base class: JS copies the subclass's fields too
class Base {
  n = 1;
}
class Derived extends Base {
  more = true;
}
const viaBase: Base = new Derived();
const b = new Base();
Object.assign(b, viaBase);
console.log(Object.keys(b).join());

// Both new keys and setter calls follow the source object's own key order.
interface Q { x?: number; y?: number }
const src: Q = id<Q>({ y: 2, x: 1 });
const t2: Q = {};
Object.assign(t2, src);
console.log(Object.keys(src).join(), Object.keys(t2).join(), JSON.stringify(t2));
class Rec {
  seen: string[] = [];
  set x(v: number) { this.seen.push("x=" + v); }
  set y(v: number) { this.seen.push("y=" + v); }
}
const rec = new Rec();
Object.assign(rec, src);
console.log(rec.seen.join());

// the values copied are the same
console.log(t1.a, t1.b, b.n, t2.x, t2.y);
