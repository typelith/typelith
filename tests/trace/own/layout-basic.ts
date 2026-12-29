// Fields / array fields of user generic classes are split into variants by the representation key of the type argument (number → f64, others → reference).
// This file uses only honest code: Box<number>, Box<Pt>, Box<string>, a Pair whose two parameters each take their key, array fields, getter / setter, method values.
class Pt {
  x: number;
  y: number;
  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
}

class Box<T> {
  v: T;
  constructor(v: T) {
    this.v = v;
  }
  get(): T {
    return this.v;
  }
  set(x: T): void {
    this.v = x;
  }
  get value(): T {
    return this.v;
  }
  set value(x: T) {
    this.v = x;
  }
}

class Stack<T> {
  items: T[];
  constructor() {
    this.items = [];
  }
  push(x: T): void {
    this.items.push(x);
  }
  pop(): T | undefined {
    return this.items.pop();
  }
  at(i: number): T {
    return this.items[i]!;
  }
  set(i: number, x: T): void {
    this.items[i] = x;
  }
  size(): number {
    return this.items.length;
  }
  each(f: (x: T, i: number) => void): void {
    for (let i = 0; i < this.items.length; i++) f(this.items[i]!, i);
  }
}

class Pair<A, B> {
  a: A;
  b: B;
  constructor(a: A, b: B) {
    this.a = a;
    this.b = b;
  }
  first(): A {
    return this.a;
  }
  second(): B {
    return this.b;
  }
}

const bn = new Box<number>(1.5);
const bp = new Box<Pt>(new Pt(3, 4));
const bs = new Box<string>("s");
const bu = new Box<number | string>(7);
console.log(bn.get(), bp.get().x, bp.get().y, bs.get(), bu.get());
bn.set(bn.get() * 2);
bp.set(new Pt(5, 6));
bs.set(bs.get() + "t");
bu.set("now a string");
console.log(bn.v, bp.v.x, bs.value, bu.value);
bn.value = -0.25;
console.log(bn.value, typeof bn.v, typeof bu.v);

const sn = new Stack<number>();
const sp = new Stack<Pt>();
const ss = new Stack<string>();
for (let i = 0; i < 10; i++) {
  sn.push(i * 1.5);
  sp.push(new Pt(i, i * i));
  ss.push("k" + i);
}
sn.set(3, 100);
sp.set(4, new Pt(-1, -2));
ss.set(5, "five");
let sum = 0;
sn.each((x, i) => {
  sum += x * (i + 1);
});
console.log(sum, sn.size(), sp.at(4).y, ss.at(5), sn.pop(), sp.pop()!.y, ss.pop(), sn.size());
console.log(sn.items.length, sp.items.length, ss.items.length, sn.items[3], ss.items[0]);

const p1 = new Pair<number, string>(1, "one");
const p2 = new Pair<string, number>("two", 2);
const p3 = new Pair<number, number>(3, 4);
const p4 = new Pair<Pt, Pt>(new Pt(1, 2), new Pt(3, 4));
console.log(p1.first() + 1, p1.second().length, p2.first().toUpperCase(), p2.second() * 2, p3.first() + p3.second(), p4.second().y);

const boxes: Box<number>[] = [new Box<number>(1), new Box<number>(2), new Box<number>(3)];
let t = 0;
for (const b of boxes) t += b.get();
console.log(t, boxes.map((b) => b.v * 2).join(","), bn.get());

const maybe: Box<number> | null = t > 5 ? new Box<number>(t) : null;
console.log(maybe === null ? "none" : maybe.get());
console.log(JSON.stringify(bn), JSON.stringify(bp), Object.keys(bs).join());
