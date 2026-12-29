// Classes inheriting from a generic class. A non-generic subclass fixes the base's argument (IntBox extends Box<number>); a generic subclass hands its type parameter to the base (Wrap<U> extends Box<U>).
class Pt {
  x: number;
  constructor(x: number) {
    this.x = x;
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
  describe(): string {
    return "Box(" + String(this.v as unknown) + ")";
  }
}

class IntBox extends Box<number> {
  constructor(v: number) {
    super(v);
  }
  inc(): number {
    this.v = this.v + 1;
    return this.v;
  }
  override get(): number {
    return super.get() * 10;
  }
}

class StrBox extends Box<string> {
  shout(): string {
    return this.v.toUpperCase() + "!";
  }
  override describe(): string {
    return "Str" + super.describe();
  }
}

class Wrap<U> extends Box<U> {
  tag: string;
  constructor(v: U, tag: string) {
    super(v);
    this.tag = tag;
  }
  label(): string {
    return this.tag + ":" + String(this.get() as unknown);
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
  at(i: number): T {
    return this.items[i]!;
  }
}

class NumStack extends Stack<number> {
  sum(): number {
    let s = 0;
    for (let i = 0; i < this.items.length; i++) s += this.items[i]!;
    return s;
  }
}

class Tagged<T> extends Stack<T> {
  name: string;
  constructor(name: string) {
    super();
    this.name = name;
  }
  last(): T {
    return this.items[this.items.length - 1]!;
  }
}

const ib = new IntBox(4);
console.log(ib.get(), ib.inc(), ib.get(), ib.v, ib.describe());
const sb = new StrBox("hey");
sb.set(sb.get() + "!");
console.log(sb.shout(), sb.describe(), sb.v);

const w1 = new Wrap<number>(5, "n");
const w2 = new Wrap<string>("x", "s");
const w3 = new Wrap<Pt>(new Pt(9), "p");
w1.set(w1.get() + 0.5);
console.log(w1.label(), w2.label().length, w3.get().x, w1.describe(), w2.describe());
console.log(w1 instanceof IntBox, ib instanceof IntBox, w3.tag);

const ns = new NumStack();
ns.push(1);
ns.push(2.5);
ns.push(3);
console.log(ns.sum(), ns.at(1), ns.items.length);
const t1 = new Tagged<number>("nums");
const t2 = new Tagged<string>("strs");
const t3 = new Tagged<Pt>("pts");
for (let i = 0; i < 4; i++) {
  t1.push(i * 2);
  t2.push("s" + i);
  t3.push(new Pt(i));
}
console.log(t1.last() + 1, t2.last() + "?", t3.last().x, t1.name + t2.name + t3.name, t1.at(1), t2.at(2), t3.at(0).x);

const nums: Box<number>[] = [ib, w1, new Box<number>(1)];
console.log(nums.map((b) => b.get()).join("|"), nums.length);
