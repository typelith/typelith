// inline-fresh-site: a call site outside loops where the callee returns a new object and the caller only reads its fields (the loop is in the caller's caller).
class V {
  x: number;
  y: number;
  z: number;
  constructor(x: number, y: number, z: number) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
  minus(o: V): V {
    return new V(this.x - o.x, this.y - o.y, this.z - o.z);
  }
  plus(o: V): V {
    return new V(this.x + o.x, this.y + o.y, this.z + o.z);
  }
  times(k: number): V {
    return new V(this.x * k, this.y * k, this.z * k);
  }
  dot(o: V): number {
    return this.x * o.x + this.y * o.y + this.z * o.z;
  }
  sq(): number {
    return this.x * this.x + this.y * this.y + this.z * this.z;
  }
}

const kept: V[] = [];

// the result is only read / used as a receiver: no object of the chain should survive
function dist2(a: V, b: V): number {
  return a.minus(b).sq();
}

function mix(a: V, b: V, c: V): number {
  const d = a.minus(b);
  const e = c.plus(d).times(0.5);
  return d.dot(e) + e.x - d.z;
}

// the result escapes (stored in an array / returned): the object must be real, identity unchanged
function keep(a: V, b: V): V {
  const d = a.minus(b);
  kept.push(d);
  return d;
}

function pick(a: V, b: V, flag: boolean): V {
  const d = flag ? a.minus(b) : a.plus(b);
  return d;
}

// the callee sometimes returns the argument itself: the result may be the same object as the argument
function orSelf(a: V, k: number): V {
  if (k === 1) return a;
  return a.times(k);
}

function same(a: V, k: number): boolean {
  const r = orSelf(a, k);
  r.x = r.x + 1;
  return r === a;
}

function mk(x: number): V {
  return new V(x, x + 1, x + 2);
}

function useMk(i: number): number {
  const v = mk(i);
  return v.x + v.y * v.z;
}

// the loop is in the caller's caller: step is too big to be spliced into the loop, so the dist2 / mix call sites are outside loops
let acc = 0;
function step(i: number): void {
  const a = new V(i, i * 2, i * 3);
  const b = new V(1, 2, 3);
  const c = new V(i % 7, i % 5, i % 3);
  acc += dist2(a, b) + mix(a, b, c) + useMk(i);
  if (i % 10 === 0) {
    const k = keep(a, b);
    acc += k === kept[kept.length - 1] ? 1 : 1000000;
    const p = pick(a, b, i % 20 === 0);
    acc += p.x;
    acc += same(a, 1) ? 1 : 0;
    acc += same(a, 2) ? 1000000 : 2;
    acc += a.x;
  }
}
for (let i = 0; i < 50; i++) step(i);
console.log(acc);
const k2 = kept[2] as V;
console.log(kept.length, k2.x, k2.y, k2.z);
// referenced as values: the bodies of dist2 / mix stay in the output (not only the copies spliced into callers)
const f2: ((a: V, b: V) => number)[] = [dist2];
const f3: ((a: V, b: V, c: V) => number)[] = [mix];
const g2 = f2[acc > 0 ? 0 : 1];
const g3 = f3[acc > 0 ? 0 : 1];
if (g2 !== undefined && g3 !== undefined) console.log(g2(new V(4, 5, 6), new V(1, 1, 1)), g3(new V(1, 0, 0), new V(0, 1, 0), new V(0, 0, 1)));
console.log(dist2(new V(1, 2, 3), new V(3, 2, 1)), mix(new V(1, 2, 3), new V(0, 0, 0), new V(2, 2, 2)));
