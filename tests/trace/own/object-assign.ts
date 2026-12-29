// The strongly typed Object.assign: class instances, plain objects, several sources, null / undefined sources,
// nested values (shallow), a fresh `{}` target, dictionaries, evaluation order.

// ---- class instances: every field (private ones too), not the methods
class P {
  x = 1;
  y = "a";
  private secret = 7;
  constructor(public tag: string) {}
  peek(): number { return this.secret; }
  bump(): void { this.secret++; }
}
const p1 = new P("one");
const p2 = new P("two");
p2.x = 5;
p2.y = "b";
p2.bump();
const back = Object.assign(p1, p2);
console.log(back === p1, p1.x, p1.y, p1.tag, p1.peek(), Object.keys(p1).join());
p2.x = 6;
console.log(p1.x, p2.x);

// base and derived classes: the fields of the source's class
class Base {
  n = 1;
  name = "base";
  hello(): string { return "hi " + this.name; }
}
class Derived extends Base {
  extra = true;
  override hello(): string { return "yo " + this.name; }
}
const d1 = new Derived();
const b1 = new Base();
b1.n = 9;
b1.name = "from base";
Object.assign(d1, b1);
console.log(d1.n, d1.name, d1.extra, d1.hello(), Object.keys(d1).join());
const d2 = new Derived();
d2.extra = false;
Object.assign(d1, d2);
console.log(d1.n, d1.name, d1.extra);

// generic class
class Cell<T> {
  constructor(public v: T, public label: string) {}
}
const c1 = new Cell<number>(1, "one");
Object.assign(c1, new Cell<number>(2, "two"));
console.log(c1.v, c1.label);
Object.assign(c1, { v: 3 });
console.log(c1.v + 1, c1.label);
const cs = new Cell<string[]>(["a"], "list");
const csrc = new Cell<string[]>(["b", "c"], "list2");
Object.assign(cs, csrc);
console.log(cs.v === csrc.v, cs.v.length, cs.label);

// class to object shape, object shape to class
const flat = { n: 0, name: "" };
Object.assign(flat, b1);
console.log(JSON.stringify(flat));
Object.assign(b1, { name: "renamed" }, { n: 2 });
console.log(b1.n, b1.name, b1.hello());

// ---- plain objects, several sources: later sources win, the result is the target
interface Opts { a: number; b: string; c?: boolean; d?: number | undefined }
const o: Opts = { a: 1, b: "x" };
const r = Object.assign(o, { a: 2 }, { b: "y", c: true }, { a: 3 });
console.log(r === o, JSON.stringify(o), Object.keys(o).join());
const lit = Object.assign({ a: 0, b: "" } as Opts, o);
console.log(JSON.stringify(lit), Object.keys(lit).join());
console.log(JSON.stringify(Object.assign(o)), JSON.stringify(Object.assign(o, {})));

// methods of object literals are own properties: copied
interface Named { name: string; greet(): string }
const n1: Named = { name: "n1", greet() { return "I am n1"; } };
const n2: Named = { name: "n2", greet() { return "I am n2"; } };
Object.assign(n1, n2);
console.log(n1.name, n1.greet(), n1.greet === n2.greet);

// ---- null / undefined sources are skipped
function maybe(n: number): { a: number } | null | undefined {
  return n === 0 ? null : n === 1 ? undefined : { a: n };
}
Object.assign(o, maybe(0), maybe(1), maybe(42), null, undefined);
console.log(o.a);
Object.assign(o, maybe(0));
console.log(o.a);
function opt(s?: { b: string }): string {
  return Object.assign(o, s).b;
}
console.log(opt(), opt({ b: "given" }));

// ---- nested values: a shallow copy, the same references
interface Box { inner: { n: number }; list: number[]; f: (x: number) => number }
const x1: Box = { inner: { n: 1 }, list: [1], f: (x) => x };
const x2: Box = { inner: { n: 2 }, list: [2, 3], f: (x) => x * 2 };
Object.assign(x1, x2);
console.log(x1.inner === x2.inner, x1.list === x2.list, x1.f === x2.f, x1.f(4));
x2.inner.n = 20;
x2.list.push(4);
console.log(x1.inner.n, x1.list.length);

// ---- a fresh `{}` target: a new object, like a spread
const f1 = Object.assign({}, o, { extra: "e" });
console.log(JSON.stringify(f1), f1.extra, f1.a, Object.keys(f1).join());
f1.a = 100;
console.log(o.a, f1.a);
const f2 = Object.assign({}, { u: 1 }, { v: "two" }, { u: 3 });
console.log(JSON.stringify(f2), f2.u + 1, f2.v.length);
const f3 = Object.assign({}, c1, { label: "copy" });
console.log(JSON.stringify(f3), f3.label, c1.label);
const e0 = Object.assign({});
console.log(JSON.stringify(e0), Object.keys(e0).length);
const e1 = Object.assign({}, {}, null, undefined);
console.log(JSON.stringify(e1));

// ---- dictionaries: dictionary to dictionary, fixed shapes into a dictionary, a fresh copy
const m1: Record<string, number> = { k: 1 };
const m2: Record<string, number> = { k: 2, m: 3 };
const mr = Object.assign(m1, m2, { z: 26 }, null);
console.log(mr === m1, JSON.stringify(m1), Object.keys(m1).join());
const m3 = Object.assign({}, m1);
m3["q"] = 1;
console.log(JSON.stringify(m3), JSON.stringify(m1));
interface Bag { [key: string]: string | number }
const bag: Bag = {};
Object.assign(bag, m1, { s: "str" }, b1);
console.log(JSON.stringify(bag));

// ---- every argument is evaluated first, left to right; then the sources are copied in order
const order: string[] = [];
const watched = { a: 0 };
function mk(n: string): { a: number } {
  order.push(n + ":" + watched.a);
  return { a: n.length };
}
Object.assign((order.push("target"), watched), mk("s1"), mk("s22"));
console.log(order.join(), watched.a);
// a source modified by a later argument's evaluation is copied as it is afterwards
const early = { a: 1 };
function touch(): { a: number } | null {
  early.a = 50;
  return null;
}
const late = { a: 0 };
Object.assign(late, early, touch());
console.log(late.a);
// a source that is the target; a source that is an earlier source
Object.assign(late, late);
Object.assign(late, early, early);
console.log(late.a);

// ---- in expressions and as a statement
function withDefaults(given: Partial<Opts>): Opts {
  const base: Opts = { a: -1, b: "default" };
  return Object.assign(base, given);
}
console.log(JSON.stringify(withDefaults({})), JSON.stringify(withDefaults({ b: "set", c: false })));
console.log(Object.assign({ n: 1 }, { n: 2 }).n + Object.assign(new Base(), { n: 40 }).n);
