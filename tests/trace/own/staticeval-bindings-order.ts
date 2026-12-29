// static evaluation audit: constant aliases are snapshots, hoisting, loop variable capture, default parameters, field initialization order, optional call short-circuit, logical assignment, TDZ
let counter = 0;
function inc(): void { counter++; }
const tag = "dep";
let fn: (x: number) => number = (x: number): number => x + 1;
function swap(): void { fn = (x: number): number => x * 10; }
class K { static n: number = 1; static bump(): void { K.n++; } }
enum Color { Red = 1, Green = Red * 2, Blue = Green + 1 }
const enum Lv { Lo = 1 << 1, Hi = Lo | 1, Name = "nm" }
const obj = { v: 1 };
let late: string;
late = "set";
function dflt(): string { return "default"; }
// imports are live bindings
console.log(counter, counter); inc(); inc(); console.log(counter, counter, counter === 2);
console.log(fn(1), fn(1)); swap(); console.log(fn(1), fn(1));
const alias = fn; swap(); console.log(alias(2), fn(2));
console.log(K.n); K.bump(); K.bump(); console.log(K.n, K.n);
console.log(Color.Red, Color.Green, Color.Blue, Lv.Lo, Lv.Hi, Lv.Name, Color.Blue, tag, tag, late, dflt(), dflt());
obj.v = 5; console.log(obj.v);
// local constant aliases: the alias is a snapshot, the aliased variable may change later
let mut = 1; const snap = mut; mut = 2; console.log(snap, mut);
let f1 = (): string => "one"; const fa = f1; f1 = (): string => "two"; console.log(fa(), f1());
function hoisted(): string { return "h1"; }
const hv = hoisted; console.log(hv(), hoisted.name, hv.name, hv === hoisted);
// closures capturing loop variables
const fs: (() => number)[] = []; for (let i = 0; i < 3; i++) fs.push((): number => i); let j = 0; const gs: (() => number)[] = []; for (; j < 3; j++) gs.push((): number => j);
console.log(fs.map((f: () => number): number => f()).join(","), gs.map((f: () => number): number => f()).join(","));
// default parameters: evaluated on every call, can see earlier parameters
let dcalls = 0; function dv(): number { return ++dcalls; }
function withDefaults(a: number = dv(), b: number = a * 10, c: number = dv()): string { return a + "," + b + "," + c; }
console.log(withDefaults(), withDefaults(5), withDefaults(undefined, 1), withDefaults(7, 8, 9), dcalls);
// class field initialization order, static blocks, computed member names
const order: string[] = [];
function note(s: string): string { order.push(s); return s; }
const KEY = "dyn";
class Base { a: string = note("Base.a"); constructor() { note("Base.ctor"); this.init(); } init(): void { note("Base.init"); } }
class Der extends Base { b: string = note("Der.b"); static s1: string = note("Der.s1"); static s2: string = note("Der.s2");
  constructor() { note("Der.pre"); super(); note("Der.ctor"); } override init(): void { note("Der.init"); } [KEY](): string { return "computed"; } }
order.push("before new"); const d = new Der(); console.log(order.join(" > ")); console.log(d[KEY]());
// arguments are not evaluated when an optional call or chain short-circuits
let ev = 0; function arg(): number { return ++ev; }
const maybe: ((x: number) => number) | undefined = [undefined, (x: number): number => x][0];
const defd: ((x: number) => number) | undefined = [undefined, (x: number): number => x][1];
interface NO { m(x: number): number; p: { q: number } }
function getNo(): NO | null { return ev > 100 ? { m: (x: number): number => x, p: { q: 1 } } : null; }
const nobj: NO | null = getNo();
console.log(maybe?.(arg()), defd?.(arg()), nobj?.m(arg()), nobj?.p.q, nobj?.p[["q"][arg() - arg() + 0] as "q"], ev);
// evaluation order of assignment and logical assignment
const box: { v: number | null; w: number } = { v: null, w: 0 };
box.v ??= arg(); box.v ??= arg(); box.w ||= arg(); box.w &&= arg(); box.w ||= arg(); console.log(box.v, box.w, ev);
// TDZ
function readTdz(): number { return tdz; }
try { console.log(String(readTdz())); } catch (e) { console.log(e instanceof ReferenceError); }
const tdz = 1;
