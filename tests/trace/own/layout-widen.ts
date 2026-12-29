// A new allocation flowing directly to a wider type: the allocation site looks at the target type and uses the wide representation, so any value can be stored later.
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

const a: Box<unknown> = new Box<number>(2);
a.set("now a string");
console.log(a.get());

function show(b: Box<unknown>): string {
  b.set([1, 2, 3]);
  return String(b.get());
}
console.log(show(new Box<number>(4)));

function mk(): Box<unknown> {
  return new Box<number>(1);
}
const m = mk();
console.log(m.get());
m.set(true);
console.log(m.get());

const c: Box<number | string> = new Box<number>(3);
c.set("x");
console.log(c.get());

const arr: Box<unknown>[] = [new Box<number>(1), new Box<string>("a"), new Box<boolean>(false)];
arr[0]!.set("zero");
arr[2]!.set(2);
console.log(arr.map((b) => String(b.get())).join(","));

const st: Stack<unknown> = new Stack<number>();
st.push(1);
st.push("two");
st.push({ three: 3 });
console.log(st.at(0), st.at(1), JSON.stringify(st.at(2)));

// narrow and wide allocation sites of the same class side by side
const narrow = new Box<number>(10);
narrow.set(narrow.get() + 1);
const wide: Box<unknown> | null = Math.random() < 2 ? new Box<number>(20) : null;
if (wide !== null) wide.set("w");
console.log(narrow.get(), wide === null ? "null" : wide.get());
