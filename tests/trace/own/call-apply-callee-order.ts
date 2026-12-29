// `.call` / `.apply` / `.bind` / `Reflect.apply` read the target function value BEFORE they evaluate thisArg and the
// arguments (ECMA-262 EvaluateCall: the member expression `fn.call` is evaluated first, then ArgumentListEvaluation), so a
// thisArg or an argument that reassigns the variable holding the target still calls the original target.
// Also a plain call `fn(args)`, a spread argument and a receiver variable of an intrinsic method call.
let log = "";
function note(s: string): void { log += s + " "; }
const id = (x: number): number => { note(`id(${x})`); return x; };
const other = (x: number): number => { note(`other(${x})`); return x + 100; };

let fn = id;
console.log(fn.call(void (fn = other), 5), log); fn = id; log = "";
console.log(fn.call(undefined, (fn = other, 6)), log); fn = id; log = "";
console.log(fn.call(null, (fn = other, 7)), log); fn = id; log = "";
console.log(fn.apply(void (fn = other), [8]), log); fn = id; log = "";
console.log(fn.apply(undefined, (fn = other, [9])), log); fn = id; log = "";
console.log(fn.call(undefined, ...(fn = other, [10] as [number])), log); fn = id; log = "";
console.log(Reflect.apply(fn, void (fn = other), [11]) as number, log); fn = id; log = "";
console.log(Reflect.apply(fn, undefined, (fn = other, [12])) as number, log); fn = id; log = "";
const b1 = fn.bind(void (fn = other), 13); fn = id;
console.log(b1(), log); log = "";
const b2 = fn.bind(undefined, (fn = other, 14)); fn = id;
console.log(b2(), log); log = "";

// a plain call: the callee is read before the arguments
console.log(fn((fn = other, 15)), log); fn = id; log = "";
const pair: readonly [number, number] = [16, 17];
const add2 = (a: number, b: number): number => { note(`add2(${a},${b})`); return a + b; };
const sub2 = (a: number, b: number): number => { note(`sub2(${a},${b})`); return a - b; };
let f2 = add2;
console.log(f2(...(f2 = sub2, pair)), log); f2 = add2; log = "";
console.log(f2.call(undefined, ...(f2 = sub2, pair)), log); f2 = add2; log = "";

// a parameter holding the target, reassigned by the thisArg
function viaParam(g: (x: number) => number): number { return g.call(void (g = other), 18); }
console.log(viaParam(id), log); log = "";

// a receiver with `this`: thisArg is evaluated once, after the target
class Box {
  readonly v: number;
  constructor(v: number) { this.v = v; }
}
const getK = function (this: Box, k: number): number { note(`get${this.v}(${k})`); return this.v * k; };
const altK = function (this: Box, k: number): number { note(`alt${this.v}(${k})`); return -k; };
let meth = getK;
const box = new Box(3);
console.log(meth.call((meth = altK, box), 2), log); meth = getK; log = "";
console.log(meth.apply(box, (meth = altK, [4])), log); meth = getK; log = "";

// the receiver variable of a method call is read before its arguments, also with spread arguments
const xs0: number[] = [1];
const ys: number[] = [2];
let xs = xs0;
xs.push(...(xs = ys, pair));
console.log(xs0.join(","), ys.join(","));
const zs0: number[] = [1];
const ws: number[] = [2];
let zs = zs0;
zs.push((zs = ws, 3));
console.log(zs0.join(","), ws.join(","));
