// M0: guarded direct calls for invokem (actual argv) on abstract-class / interface / union receivers.
// Covers: direct calls over several classes, a same-named getter (GET proof fails -> fallback), an own field
// providing the member, object-literal methods, method lookup before argument evaluation, more than 2
// arguments, rest methods, nullish receivers, and number / void / reference results.

abstract class Shape {
  abstract area(k: number): number;
  abstract tag(): string;
  note(): void { console.log("note", this.tag()); }
}
class Sq extends Shape {
  constructor(public s: number) { super(); }
  area(k: number): number { return this.s * this.s * k; }
  tag(): string { return "sq"; }
}
class Rect extends Shape {
  constructor(public w: number, public h: number) { super(); }
  area(k: number): number { return this.w * this.h + k; }
  tag(): string { return "rect"; }
}
class Tri extends Shape {
  area(k: number): number { return k / 2; }
  tag(): string { return "tri"; }
}
const shapes: Shape[] = [new Sq(2), new Rect(2, 3), new Tri()];
let total = 0;
for (let i = 0; i < 9; i++) total += shapes[i % 3]!.area(i);
console.log("abstract", total);
for (const s of shapes) s.note();

// Interface: class implementations mixed with an object literal (its method is a member value)
interface Greeter { greet(name: string, n: number): string; }
class Polite implements Greeter { greet(name: string, n: number): string { return "dear " + name + n; } }
const casual: Greeter = { greet(name: string, n: number): string { return "yo " + name + n; } };
const gs: Greeter[] = [new Polite(), casual, new Polite()];
for (let i = 0; i < gs.length; i++) console.log(gs[i]!.greet("ann", i));

// Same-named getter: one implementer provides run through a getter; GET runs it (fallback)
interface Runner { run(): string; }
class Base implements Runner { run(): string { return "base.run"; } }
class Plain extends Base {}
class Getterish implements Runner {
  get run(): () => string { console.log("getter ran"); return () => "from getter"; }
}
const bs: Runner[] = [new Plain(), new Getterish(), new Base()];
for (const b of bs) console.log(b.run());

// An instance field provides the member (own property, GET reads the field first)
class Shadow implements Runner { run(): string { return "proto"; } }
class FieldRun implements Runner { run: () => string = () => "own field"; }
const ss: Runner[] = [new Shadow(), new FieldRun()];
for (const s of ss) console.log(s.run());

// Lookup precedes argument evaluation: rewriting the literal's member while evaluating arguments
// still calls the old value
interface Box { m(x: number): string; }
const lit: Box = { m(x: number): string { return "old " + x; } };
class Klass implements Box { m(x: number): string { return "klass " + x; } }
const boxes: Box[] = [lit, new Klass()];
function mutate(): number {
  lit.m = (x: number): string => "new " + x;
  return 7;
}
console.log(boxes[0]!.m(mutate()));
console.log(boxes[0]!.m(1));
console.log(boxes[1]!.m(mutate()));

// More than 2 arguments, through the direct and the fallback paths
interface Many { f(a: number, b: number, c: number, d: number): number; }
class M1 implements Many { f(a: number, b: number, c: number, d: number): number { return a + b + c + d; } }
class M2 implements Many { f(a: number, b: number, c: number, d: number): number { return a * b * c * d; } }
const objMany: Many = { f(a: number, b: number, c: number, d: number): number { return a - b - c - d; } };
const ms: Many[] = [new M1(), new M2(), objMany];
for (const m of ms) console.log("many", m.f(1, 2, 3, 4));

// Rest methods (not direct; actual argv)
interface Va { v(...xs: number[]): number; }
class V1 implements Va { v(...xs: number[]): number { return xs.length; } }
class V2 implements Va { v(...xs: number[]): number { return xs.length * 10; } }
const vs: Va[] = [new V1(), new V2()];
for (const v of vs) console.log("rest", v.v(), v.v(1, 2, 3));

// Reference / void results
interface Mk { make(): number[]; nothing(): void; }
class Mk1 implements Mk { make(): number[] { return [1, 2]; } nothing(): void { console.log("mk1 nothing"); } }
class Mk2 implements Mk { make(): number[] { return [3]; } nothing(): void { console.log("mk2 nothing"); } }
const mks: Mk[] = [new Mk1(), new Mk2()];
for (const m of mks) { console.log(m.make().length); m.nothing(); }

// Nullish receiver: a catchable TypeError
const maybe: (Shape | null)[] = [new Tri(), null];
for (const s of maybe) {
  try { console.log("maybe", s!.area(4)); } catch (e) { console.log("caught", e instanceof TypeError); }
}
