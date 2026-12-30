// `call`, `apply` and `bind` of a function that is seen through an object type.
type Callable = { call(t: undefined, a: number): number };
function viaCall(x: Callable) { return x.call(undefined, 2); }
const twice = (n: number) => n * 2;
console.log(viaCall(twice), viaCall({ call: (_t, a) => a + 100 }));
function viaApply(x: { apply(t: undefined, a: [number, number]): number }) { return x.apply(undefined, [3, 4]); }
console.log(viaApply((a: number, b: number) => a * b), viaApply({ apply: (_t, a) => a[1] }));
function viaBind(x: { bind(t: undefined, a: number): (b: number) => number }) { return x.bind(undefined, 10)(5); }
console.log(viaBind((a: number, b: number) => a - b));
function self(this: { v: number }, d: number) { return this.v + d; }
function withThis(x: { call(t: { v: number }, a: number): number }) { return x.call({ v: 40 }, 2); }
console.log(withThis(self));
function rest(...xs: number[]) { return xs.length; }
function many(x: { call(t: undefined, ...a: number[]): number; apply(t: undefined, a: number[]): number }) { return [x.call(undefined, 1, 2, 3), x.apply(undefined, [1, 2])].join(); }
console.log(many(rest), many(Math.max));
function read(x: { call: unknown; apply: unknown; bind: unknown }) { return [typeof x.call, typeof x.apply, typeof x.bind].join(); }
console.log(read(twice));
function maybe(x: number[] | { call(t: undefined, a: number): number }) { return "call" in x ? x.call(undefined, 1) : x.length; }
console.log(maybe(twice), maybe([1, 2, 3]));
class K { static make = (n: number) => n; m(n: number) { return n + 1; } }
console.log(viaCall(K.make), viaCall(new K().m));
try { viaCall({} as unknown as Callable); } catch (e) { console.log(e instanceof TypeError); }
