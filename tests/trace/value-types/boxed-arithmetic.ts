class V {
  readonly total: number;
  constructor(readonly x: number, readonly y: number) { this.total = x + y; console.log('ctor', x, y); }
  add(v: V): V { return new V(this.x + v.x, this.y + v.y); }
  closure(): number { return (() => this.total)(); }
}
let order = 0;
function arg(n: number): number { order = order * 10 + n; console.log('arg', n); return n; }
function recurse(n: number, v: V): V {
  if (n === 0) return v;
  const inner = recurse(n - 1, new V(v.x + 1, v.y + 2));
  return new V(inner.x + v.x, inner.y + v.y);
}
const v = new V(arg(1), arg(2));
console.log('order', order, v.total, v.closure());
const w = v.add(new V(3, 4));
console.log(w.x, w.y, w.total);
const result = recurse(3, v);
console.log(result.x, result.y);
function captured(v: V): number { const f = () => () => v.total; return f()(); }
function caught(v: V): number { try { throw v.total; } catch { const w = new V(5, 6); return w.total; } finally { console.log(v.x); } }
function* gen(v: V): Generator<number> { const w = new V(v.x + 1, v.y); yield w.total; yield v.total; }
console.log(captured(v), caught(v));
for (const n of gen(v)) console.log(n);
async function asyncValue(v: V): Promise<number> { await Promise.resolve(1); return v.total; }
asyncValue(v).then(n => console.log('async', n));
let sequence = 0;
function mark(n: number): number { sequence = sequence * 10 + n; return n; }
class Order {
  readonly init = mark(3);
  constructor(readonly x: number = mark(4), readonly y: number = mark(5)) { mark(6); }
}
const explicit = new Order(mark(1), mark(2));
console.log(sequence, explicit.init, explicit.x, explicit.y);
sequence = 0;
const defaults = new Order();
console.log(sequence, defaults.init, defaults.x, defaults.y);
