function srun(n: number): number {
  const xs: number[] = []; let s = 12345;
  for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; xs.push(s % 1000); }
  const objs = xs.map((x, i) => ({ k: x, i }));
  const a = xs.slice().sort((p, q) => p - q);
  const b = objs.slice().sort((p, q) => p.k - q.k);
  const c = xs.toSorted((p, q) => q - p);
  const d = xs.map((x) => "" + x).sort();
  let stable = 0; for (let i = 1; i < b.length; i++) if (b[i-1]!.k === b[i]!.k && b[i-1]!.i > b[i]!.i) stable++;
  const e: (number|undefined)[] = [3, undefined, 1, undefined, 2]; e.sort((p, q) => (p as number) - (q as number));
  let nan = [3,1,2].sort(() => NaN);
  return a[0]! + a[n-1]! + c[0]! + stable + d.length + e.length + nan[0]! + (e[3] === undefined ? 1 : 0);
}
console.log(srun(10), srun(100), srun(1000), srun(5000));
function each(xs: number[], f: (x: number) => void): void { for (const x of xs) f(x); }
function twice(f: (x: number) => number, g: (x: number) => number): (x: number) => number { return (x) => g(f(x)); }
function apply2(f: (x: number) => number, x: number): number { const h = f; return h(h(x)); }
let total = 0; each([1,2,3], (x) => { total += x; });
const t = twice((x) => x + 1, (x) => x * 2);
const local = (a: number, b?: number): number => a + (b ?? 10);
function tryIt(): string { let v = 0; try { [1,2].forEach((x) => { v += x; if (x === 2) throw new Error("e" + v); }); } catch (e) { return (e as Error).message + v; } return "no"; }
console.log(total, t(3), apply2((x) => x + 5, 1), local(1), local(1, 2), tryIt());
function a1(xs: number[]): number { let s = 0; xs.forEach((x) => { s += x; }); return s; }
function a2(n: number): number { const o = { a: 1, b: n }; if (n > 2) o.b = o.a + 5; else o.a = 7; let t = 0; for (let i = 0; i < 3; i++) { t += o.a; o.a = o.a + o.b; } return t + o.b; }
function a3(n: number): number { let c = 0; const inc = (): number => { c++; return c; }; inc(); inc(); return c + n; }
function a4(n: number): string { let s = "x"; try { [1].forEach(() => { s += "y"; if (n > 0) throw new Error("z"); }); } catch (e) { s += "c"; } return s; }
function a5(n: number): number { let k = 0; try { k = 1; [n].forEach((v) => { if (v > 0) throw new Error("z"); }); k = 2; } catch (e) { return k; } return k + 10; }
function a6(n: number): unknown { const o = { v: n }; return o; }
function a7(n: number): number { const o = { v: n, w: "s" }; const q = o; const r = q; return r.v + r.w.length; }
function a8(n: number): number { const o: { x?: number } = {}; let t = 0; if (o.x === undefined) t = 1; o.x = n; return t + (o.x as number); }
function a9(xs: number[]): number[] { let last = -1; const r = xs.map((x) => { const p = last; last = x; return p; }); r.push(last); return r; }
function a10(): number { let f = 0; for (let i = 0; i < 4; i++) { let c = i; [1].forEach((v) => { c += v; }); f += c; } return f; }
function a11(n: number): number { const o = { x: n }; const p = o; p.x = 5; return o.x === p.x ? o.x : -1; }
function a12(n: number): boolean { const o = { x: n }; const p = { x: n }; return (o as unknown) === (p as unknown); }
function a13(n: number): number { let x = n; const g = (): number => x; x = 9; const h = g; return h() + g(); }
function a14(flag: boolean): number { let v = 1; const set = (): void => { v = 2; }; if (flag) set(); return v; }
console.log(a1([1,2,3]), a2(1), a2(5), a3(1), a4(0), a4(1), a5(0), a5(1), JSON.stringify(a6(1)), a7(1), a8(3), a9([1,2]).join(), a10(), a11(1), a12(1), a13(1), a14(true), a14(false));
// methods and constructors (inline-method)
class V2 {
  x: number; y: number;
  constructor(x: number, y: number) { this.x = x; this.y = y; }
  add(o: V2): V2 { return new V2(this.x + o.x, this.y + o.y); }
  len2(): number { return this.x * this.x + this.y * this.y; }
  self(): V2 { return this; }
  opt(k?: number): number { return k === undefined ? -1 : k; }
}
class Base { tag: string = "b"; n: number; constructor(n: number) { this.n = n; } get2(): number { return this.n * 2; } }
class Sub extends Base { m: number; constructor(n: number) { super(n + 1); this.m = n; } sum(): number { return this.n + this.m; } }
class Sub2 extends Base { }
class NoCtor { a = 1; b = "s"; c?: number; }
class Thrower { v: number; constructor(v: number) { if (v < 0) throw new Error("neg " + v); this.v = v; } }
function m1(n: number): number { let t = 0; for (let i = 0; i < n; i++) { const p = new V2(i, 1).add(new V2(1, i)); t += p.len2(); } return t; }
function m2(): string {
  let s = "";
  const a: V2 | null = Math.floor(Math.random()) === 0 ? null : new V2(1, 1);
  try { s += (a as V2).len2(); } catch (e) { s += "TE"; }
  return s;
}
function m3(): string { const u = new Sub(4); const w = new Sub2(9); return u.sum() + "," + u.get2() + "," + u.tag + "," + w.n + "," + w.tag; }
function m4(): string { const k = new NoCtor(); k.a = 5; return k.a + k.b + k.c; }
function m5(): string { let out = ""; for (const v of [1, -1]) { try { out += new Thrower(v).v; } catch (e) { out += (e as Error).message; } } return out; }
function m6(): boolean { const v = new V2(1, 2); return v.self() === v; }
function m7(): number { const v = new V2(1, 2); return v.opt() + v.opt(5); }
function m8(): number { const v = new V2(1, 2); v.x = 10; const f = (): number => v.x; v.x = 11; return f() + v.y; }
console.log(m1(5), m2(), m3(), m4(), m5(), m6(), m7(), m8());
// guarded inlining (inline-guard): closure call sites in a loop, 1–4 targets
function g1(fs: ((x: number) => number)[], n: number): number { let t = 0; for (let i = 0; i < n; i++) { const f = fs[i % fs.length]!; t += f(i); } return t; }
function g2(n: number): number {
  let c = 10; const add = (x: number): number => { c++; return x + c; };
  const dbl = (x: number): number => x * 2;
  const big = (x: number): number => { let s = 0; for (let k = 0; k < x; k++) { s += k; } return s; };
  const a = g1([add, dbl], n) + g1([dbl], n) + g1([add, dbl, big], n);
  return a + c;
}
function g3(fs: (() => string)[]): string { let s = ""; for (let i = 0; i < fs.length; i++) { const f = fs[i]!; try { s += f(); } catch (e) { s += "!" + (e as Error).message; } } return s; }
console.log(g2(7), g3([(): string => "a", (): string => { throw new Error("b"); }, (): string => "c"]));

// An inlined direct call keeps the static type its call site gave the result: `passOn("o", p).#v` finds the slot of `#v`
// although `passOn` returns a type parameter, and the value is checked where the call's result would be, no earlier.
const passLog: string[] = [];
function passOn<T>(w: string, v: T): T { passLog.push(w); return v; }
function passTwice<T>(v: T): T { return passOn("in", passOn("out", v)); }
function passMaybe<T>(v: T, yes: boolean): T | undefined { return yes ? v : undefined; }
function passAt<T>(xs: T[], i: number): T { return xs[i]!; }
function passClaimed<T>(v: unknown): T { passLog.push("claim"); return v as T; }
const passArrow = <T,>(v: T): T => { passLog.push("arrow"); return v; };
class PassCell<T> {
  #held: T;
  constructor(v: T) { this.#held = v; }
  get(): T { return this.#held; }
  static of<T>(v: T): PassCell<T> { return new PassCell<T>(v); }
}

class Pass {
  n = 7;
  #v = 3;
  #w: string | undefined = "w";
  #next: Pass | undefined = undefined;
  #bump(by: number): number { this.#v += by; return this.#v; }
  get #double(): number { return this.#v * 2; }
  set #double(x: number) { this.#v = x / 2; }

  static field(p: Pass): number { return passOn("o", p).#v; }
  static write(p: Pass): number { passOn("o", p).#v = 4; passOn("o", p).#v += 1; return passOn("o", p).#v++; }
  static text(p: Pass): string { return passOn("o", p).#w ?? "none"; }
  static method(p: Pass): number { return passOn("o", p).#bump(2); }
  static accessor(p: Pass): number { passOn("o", p).#double = 20; return passOn("o", p).#double; }
  static brand(p: unknown): boolean { return #v in (passOn("o", p) as object); }
  static optional(p: Pass, yes: boolean): number { const got = passMaybe(p, yes); return got === undefined ? -1 : got.#v + passMaybe(p, yes)!.#v; }
  static cell(p: Pass): number { return new PassCell(p).get().#v + PassCell.of(p).get().#v; }
  static lambda(p: Pass): number { return passArrow(p).#v; }
  static nested(p: Pass): number { return passTwice(p).#v + passTwice(passTwice(p)).#v; }
  static element(ps: Pass[]): number { return passAt(ps, 1).#v + passOn("xs", ps)[0]!.#v; }
  static link(a: Pass, b: Pass): number { passOn("a", a).#next = b; return passOn("a", a).#next!.#v; }
  static loop(ps: Pass[]): number {
    let sum = 0;
    for (let i = 0; i < 40; i++) sum += passOn("l", passAt(ps, i % 2)).#v;
    return sum;
  }
  static async later(p: Pass): Promise<number> { const q = passOn("o", p); await null; return q.#v + passOn("o", await passOn("p", Promise.resolve(p))).#v; }
  static *each(p: Pass): Generator<number> { yield passOn("o", p).#v; yield passTwice(p).#v; }
  // Not a Pass: only the private access needs one.
  static unused(x: unknown): string { passClaimed<Pass>(x); const q = passClaimed<Pass>(x); const kept = [q]; return `${q === x} ${kept.length}`; }
  static wrong(x: unknown): string {
    const q = passClaimed<Pass>(x);
    passLog.push("before");
    try { return String(q.#v); } catch (e) { return `threw ${e instanceof TypeError}`; }
  }
}
class PassSub extends Pass { m = 9; }

function tell(name: string, v: unknown): void { console.log(name, v, passLog.length > 12 ? passLog.length : passLog.join(",")); passLog.length = 0; }
tell("field", Pass.field(new Pass()));
tell("subclass", Pass.field(new PassSub()));
tell("write", Pass.write(new Pass()));
tell("text", Pass.text(new Pass()));
tell("method", Pass.method(new Pass()));
tell("accessor", Pass.accessor(new Pass()));
tell("brand", `${Pass.brand(new Pass())} ${Pass.brand({ n: 7 })}`);
tell("optional", Pass.optional(new Pass(), true) + Pass.optional(new Pass(), false));
tell("cell", Pass.cell(new Pass()));
tell("lambda", Pass.lambda(new Pass()));
tell("nested", Pass.nested(new Pass()));
tell("element", Pass.element([new Pass(), new PassSub()]));
tell("link", Pass.link(new Pass(), new Pass()));
tell("loop", Pass.loop([new Pass(), new PassSub()]));
tell("generator", [...Pass.each(new Pass())].join());
tell("unused", Pass.unused({ n: 1 }));
tell("wrong", Pass.wrong({ n: 1 }));
tell("public", passOn("o", new Pass()).n + passTwice(new PassSub()).m + passAt([1, 2], 1) + passOn("s", "abc").length + (passMaybe([5, 6], true)?.[1] ?? 0));
Pass.later(new Pass()).then((v) => tell("async", v));
