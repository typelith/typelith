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

function tryIt(name: string, f: () => unknown): void {
  try {
    console.log(name, "ok", f());
  } catch (e) {
    console.log(name, e instanceof TypeError ? "TypeError" : "other");
  }
}

const n = new Box<number>(1);
const s = new Box<string>("s");
const u: unknown = n;
tryIt("honest", () => (u as Box<number>).get());
tryIt("number as string", () => {
  const lie = n as unknown as Box<string>;
  lie.set("x");
  return lie.get();
});
tryIt("string as number", () => {
  const lie = s as unknown as Box<number>;
  lie.set(2);
  return lie.get();
});
console.log(n.get(), s.get());

const sn = new Stack<number>();
sn.push(1);
tryIt("stack number as string", () => {
  const lie = sn as unknown as Stack<string>;
  lie.push("a");
  return lie.at(1);
});
console.log(sn.at(0));

// a wide allocation site: anything can be stored afterwards
const wide: Box<unknown> = new Box<number>(1);
wide.set("anything");
tryIt("wide", () => wide.get());
