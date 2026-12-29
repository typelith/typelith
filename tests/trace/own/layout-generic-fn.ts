// `Stack<T>` / `new Stack<T>()` in generic functions: functions are cloned by the key of the call site (number → number variant, others → the original = erased version),
// and the erased and cloned versions behave the same. T passed between generic functions, recursion, captured by nested closures.
class Pt {
  x: number;
  constructor(x: number) {
    this.x = x;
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
  size(): number {
    return this.items.length;
  }
}

function make<T>(): Stack<T> {
  return new Stack<T>();
}

function fill<T>(s: Stack<T>, x: T, n: number): Stack<T> {
  for (let i = 0; i < n; i++) s.push(x);
  return s;
}

function firstOr<T>(s: Stack<T>, d: T): T {
  return s.size() > 0 ? s.at(0) : d;
}

function twice<T>(x: T): Stack<T> {
  const s = make<T>();
  s.push(x);
  s.push(x);
  return s;
}

function viaClosure<T>(x: T): T {
  const f = (): T => firstOr<T>(twice<T>(x), x);
  return f();
}

function depth<T>(s: Stack<T>, k: number): number {
  return k === 0 ? s.size() : depth<T>(s, k - 1) + 1;
}

const sn = fill<number>(make<number>(), 2.5, 3);
const ss = fill<string>(make<string>(), "s", 2);
const sp = fill<Pt>(make<Pt>(), new Pt(7), 4);
console.log(sn.size(), sn.at(2), ss.size(), ss.at(1), sp.size(), sp.at(3).x);
console.log(firstOr<number>(make<number>(), -1), firstOr<string>(ss, "d"), firstOr<Pt>(make<Pt>(), new Pt(9)).x);
console.log(twice<number>(4).at(1), twice<string>("t").at(0), twice<Pt>(new Pt(5)).at(1).x);
console.log(viaClosure<number>(8), viaClosure<string>("v"), viaClosure<Pt>(new Pt(6)).x);
console.log(depth<number>(sn, 5), depth<string>(ss, 2), depth<Pt>(sp, 0));

// nested: a Stack of Stacks
const nested = make<Stack<number>>();
nested.push(sn);
nested.push(make<number>());
console.log(nested.size(), nested.at(0).at(0), nested.at(1).size());
