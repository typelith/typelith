class V {
  constructor(readonly x: number, readonly y: number) {}
  plus(v: V): V { return new V(this.x + v.x, this.y + v.y); }
  total(): number { return this.x + this.y; }
}
class Nested {
  constructor(readonly a: V, readonly label: string, readonly ref: Ref) {}
  flip(): Nested { return new Nested(new V(this.a.y, this.a.x), this.label, this.ref); }
}
class Ref { constructor(public n: number) {} }
let effects = 0;
class Effect {
  readonly x: number;
  constructor(x: number) { effects++; this.x = x + effects; }
}
function echo(v: Effect): Effect { return v; }
function recur(v: V, n: number): V { if (n === 0) return v; return recur(v.plus(new V(1, 2)), n - 1); }
function even(v: V, n: number): V { if (n === 0) return v; return odd(new V(v.y, v.x), n - 1); }
function odd(v: V, n: number): V { if (n === 0) return v; return even(new V(v.y + 1, v.x + 2), n - 1); }
function invoke(f: (v: V, n: number) => V, v: V): V { return f(v, 3); }
function order(x: number): V { console.log('arg', x); return new V(x, x + 10); }
function both(a: V, b: V): V { return a.plus(b); }
function fromBox(x: unknown): V { return recur(x as V, 2); }
const v = recur(new V(1, 2), 4);
console.log(v.x, v.y, v.total());
const fn = recur;
const indirect = invoke(fn, new V(3, 4));
console.log(indirect.x, indirect.y);
const viaMethod = v.plus(new V(10, 20));
console.log(viaMethod.x, viaMethod.y);
const closure = (a: V): V => v.plus(a);
const viaClosure = closure(new V(2, 3));
console.log(viaClosure.x, viaClosure.y);
const swapped = even(new V(1, 2), 5);
console.log(swapped.x, swapped.y);
const sum = both(order(1), order(2));
console.log(sum.x, sum.y);
const boxed: unknown = new V(7, 8) as unknown;
const unboxed = fromBox(boxed);
console.log(unboxed.x, unboxed.y);
try { fromBox(42); } catch { console.log('checked cast'); }
const ref = new Ref(5);
const nested = new Nested(new V(2, 9), 'nested', ref).flip();
ref.n = 12;
console.log(nested.a.x, nested.a.y, nested.label, nested.ref.n);
const effect = echo(new Effect(10));
console.log(effect.x, effects);
const store: V[] = [v];
store.push(recur(v, 1));
console.log(store[0]!.x, store[1]!.y);

function finallyReturn(v: V): V {
  try { return recur(v, 1); }
  finally { console.log('finally'); }
}
function caughtReturn(v: V, fail: boolean): V {
  try { if (fail) throw 1; return v; }
  catch (e) { return new V(v.y, v.x); }
  finally { console.log('cleanup'); }
}
const fin = finallyReturn(new V(10, 20)); console.log(fin.x, fin.y);
const caught = caughtReturn(new V(3, 8), true); console.log(caught.x, caught.y);
const shape = v as { plus(other: V): V };
const dispatched = shape.plus(new V(4, 5)); console.log(dispatched.x, dispatched.y);
let changing = new V(1, 2);
const capturedBox = (a: V): V => { changing = changing.plus(a); return changing; };
console.log(capturedBox(new V(2, 3)).total(), capturedBox(new V(4, 5)).total());
function defaultValue(a: V = new V(3, 4), n: number = 2): V { return new V(a.x + n, a.y + n); }
function restValue(a: V, ...ns: number[]): V { return new V(a.x + ns.length, a.y + ns[0]!); }
const def = defaultValue; const rest = restValue;
console.log(defaultValue().total(), def().total(), rest(new V(1, 2), 3, 4).total());
class Mixed { constructor(readonly ok: boolean, readonly text: string, readonly v: V, readonly ref: Ref) {} }
function flipMixed(m: Mixed): Mixed { return new Mixed(!m.ok, m.text + '!', new V(m.v.y, m.v.x), m.ref); }
const mixed = flipMixed(new Mixed(true, 'mixed', new V(2, 3), ref));
console.log(mixed.ok, mixed.text, mixed.v.x, mixed.v.y, mixed.ref.n);
const typedClosure = (a: V, n: number): V => new V(a.x + n, a.y + n);
console.log(typedClosure(v, 2).total());
