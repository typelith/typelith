// Highly polymorphic method calls (actual argv is literal, more implementations than the guard chain) dispatch by the CALL selector (INV_SELECTOR in decide.ts),
// and closures called with a stack buffer enter the unified entry directly through the function table (invokeBuf in llfunc.ts). Covers: inherited implementations, super calls, omitted / default parameters,
// extra arguments, various result representations, throwing, the null check on the receiver before argument evaluation, argument evaluation order, fallbacks when proof fails (instance field of the same name, getter of the same name,
// rest parameters), union receivers of classes, spread arguments; on the closure side: rest parameters, native function values, a value that is not a function, throwing, this.

abstract class Shape {
  a: number;
  constructor(a: number) { this.a = a; }
  abstract area(k: number): number;
  label(): string { return "shape" + this.a; }
  scale(k: number, extra?: number): number { return this.a * k + (extra === undefined ? 0 : extra); }
  withDefault(k: number, d: number = 7): number { return k + d; }
  three(x: number, y: string, z: boolean): string { return this.label() + ":" + x + y + z; }
  nothing(): void { console.log("nothing", this.a); }
  pair(k: number): number[] { return [this.a, k]; }
}
class S0 extends Shape { area(k: number): number { return this.a + k; } }
class S1 extends Shape { area(k: number): number { return this.a + k * 2; } override label(): string { return "s1"; } }
class S2 extends Shape { area(k: number): number { return this.a + k * 3; } }
class S3 extends Shape { area(k: number): number { return this.a - k; } override scale(k: number): number { return -k; } }
class S4 extends Shape { area(k: number): number { return this.a * 2 + k; } }
class S5 extends Shape { area(k: number): number { return this.a * 3 + k; } override label(): string { return "s5<" + super.label() + ">"; } }
class S6 extends S5 { override area(k: number): number { return super.area(k) + 1000; } }
class S7 extends Shape {
  area(k: number): number {
    if (k === 13) throw new Error("unlucky " + this.a);
    return this.a + 7;
  }
}
class S8 extends S7 {} // inherits S7's implementation
class S9 extends Shape { area(k: number): number { return this.a * k; } override nothing(): void { console.log("nine nothing"); } }

const shapes: Shape[] = [];
const mk = [
  (i: number): Shape => new S0(i), (i: number): Shape => new S1(i), (i: number): Shape => new S2(i), (i: number): Shape => new S3(i),
  (i: number): Shape => new S4(i), (i: number): Shape => new S5(i), (i: number): Shape => new S6(i), (i: number): Shape => new S7(i),
  (i: number): Shape => new S8(i), (i: number): Shape => new S9(i),
];
for (let i = 0; i < 20; i++) shapes.push(mk[i % 10]!(i));

// the unit test (tools/test/sel-invoke.test.mjs) inspects the LLVM bodies of these two functions: the fast paths of the CALL selector / unified entry
export function sumAreas(xs: Shape[], k: number): number {
  let t = 0;
  for (const s of xs) t += s.area(k);
  return t;
}
export function callAll(fs: ((a: number, b: number) => string | number)[], x: number): string {
  let out = "";
  for (const f of fs) out += f(x, 3) + ";";
  return out;
}
console.log("sumAreas", sumAreas(shapes, 3));

let total = 0;
for (let i = 0; i < 2000; i++) {
  const s = shapes[i % 20]!;
  total += s.area(i & 7) + s.scale(2) + s.scale(2, 1) + s.withDefault(1) + s.withDefault(1, 2);
}
console.log("total", total);
for (const s of shapes) console.log(s.label(), s.three(s.a, "y", s.a > 9), s.pair(s.a).join(","));
for (const s of shapes.slice(7, 10)) s.nothing();

// throwing through a thunk
for (const s of [shapes[7]!, shapes[8]!, shapes[0]!]) {
  try {
    console.log("area13", s.area(13));
  } catch (e) {
    console.log("caught", (e as Error).message);
  }
}

// argument evaluation order: receiver first, arguments left to right; the null check precedes the arguments
const log: string[] = [];
function arg(tag: string, v: number): number { log.push(tag); return v; }
function recv(i: number): Shape { log.push("recv" + i); return shapes[i]!; }
console.log(recv(3).scale(arg("a", 2), arg("b", 3)), log.join(" "));
log.length = 0;
function maybe(i: number): Shape | null { return i < 0 ? null : shapes[i]!; }
for (const i of [4, -1]) {
  try {
    console.log("maybe", maybe(i)!.area(arg("never-if-null", i)));
  } catch (e) {
    console.log("caught", e instanceof TypeError, log.join(" "));
  }
}
log.length = 0;

// spread arguments (argv is not literal)
const ks = [5];
let spread = 0;
for (const s of shapes) spread += s.area(...(ks as [number]));
console.log("spread", spread);

// proof failure: when an instance field / getter of the same name provides the member, read by GET and then call
abstract class Op { abstract run(x: number): string; }
class O0 extends Op { run(x: number): string { return "o0:" + x; } }
class O1 extends Op { run(x: number): string { return "o1:" + x; } }
class O2 extends Op { run(x: number): string { return "o2:" + x; } }
class O3 extends Op { run(x: number): string { return "o3:" + x; } }
class O4 extends Op { run(x: number): string { return "o4:" + x; } }
class OField extends Op { run: (x: number) => string = (x: number) => "field:" + x; }
class OGetter {
  get run(): (x: number) => string { console.log("getter ran"); return (x: number) => "getter:" + x; }
}
const ops: Op[] = [new O0(), new O1(), new O2(), new O3(), new O4(), new OField()];
type OpU = O0 | O1 | O2 | O3 | O4 | OGetter;
const opus: OpU[] = [new O0(), new O1(), new O2(), new O3(), new O4(), new OGetter()];
for (let i = 0; i < opus.length; i++) console.log(opus[i]!.run(i));
for (let i = 0; i < ops.length; i++) console.log(ops[i]!.run(i));

// implementations with rest parameters: the CALL selector is not used
abstract class R { abstract f(a: number, b?: number): string; }
class R0 extends R { f(a: number, b?: number): string { return "r0 " + a + " " + b; } }
class R1 extends R { f(a: number, b?: number): string { return "r1 " + a + " " + b; } }
class R2 extends R { f(a: number, b?: number): string { return "r2 " + a + " " + b; } }
class R3 extends R { f(a: number, b?: number): string { return "r3 " + a + " " + b; } }
class R4 extends R { f(...xs: number[]): string { return "r4 rest " + xs.length + " " + xs.join("/"); } }
const rs: R[] = [new R0(), new R1(), new R2(), new R3(), new R4()];
for (const r of rs) console.log(r.f(1), r.f(1, 2));

// union receiver of classes (five unrelated classes)
class U0 { v(n: number): string { return "u0 " + n; } }
class U1 { v(n: number): string { return "u1 " + n; } }
class U2 { v(n: number): string { return "u2 " + n; } }
class U3 { v(n: number): string { return "u3 " + n; } }
class U4 { v(n: number): string { return "u4 " + n; } }
type U = U0 | U1 | U2 | U3 | U4;
const us: (U | undefined)[] = [new U0(), new U1(), new U2(), new U3(), new U4(), undefined];
for (let i = 0; i < us.length; i++) {
  try {
    console.log(us[i]!.v(i));
  } catch (e) {
    console.log("caught union", e instanceof TypeError);
  }
}

// closures: the fast path and fallback of the unified entry
function restFn(a: number, ...more: number[]): string { return a + "|" + more.join(","); }
const fns: ((a: number, b: number) => string | number)[] = [
  (a, b) => a + b,
  (a) => "one " + a,
  restFn,
  Math.max,
  Math.min,
  function (a: number, b: number): string { return "plain " + (a * b); },
];
for (let i = 0; i < fns.length * 2; i++) console.log("fn", i, fns[i % fns.length]!(i, 3));
console.log("callAll", callAll(fns, 4));
const holder = {
  k: 40,
  m(x: number): number { return this.k + x; },
};
const mv: ((x: number) => number)[] = [holder.m.bind(holder), (x) => -x];
for (const f of mv) console.log("bound", f(2));
const okFns: ((x: number) => number)[] = [(x: number) => x * 10];
console.log("call", okFns[0]!(1));
try {
  const bad = [null as unknown as (x: number) => number];
  console.log("call", bad[0]!(1));
} catch (e) {
  console.log("caught notfn");
}
const throwers: ((x: number) => number)[] = [(x) => { if (x > 1) throw new RangeError("too big " + x); return x; }, (x) => x];
for (let i = 0; i < 4; i++) {
  try {
    console.log("thrower", throwers[i & 1]!(i));
  } catch (e) {
    console.log("caught", (e as Error).name, (e as Error).message);
  }
}
