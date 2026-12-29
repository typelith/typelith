// local-free: results of FA_FRESH registry primitives (the pair of __probeMember, array copies, slices) and fresh results of single-target method calls
// (send.invoke direct) are freed at the last use. Cases that must match Node line by line: the result is stored into an array / field / global, returned,
// captured by a closure, or returned as is by the method (the result is the argument or the receiver).

class Named {
  constructor(readonly name: string, readonly n: number) {}
  toString(): string {
    return this.name + "#" + this.n;
  }
}

class Plain {
  v = 3;
}

// String(x) goes through __rt_toString: every probe of toString gets a new pair, dropped after reading
function label(xs: unknown[]): string {
  let s = "";
  for (const x of xs) s += String(x) + ";";
  return s;
}

class Box {
  items: number[] = [];
  constructor(n: number) {
    for (let i = 0; i < n; i++) this.items.push(i * i);
  }
  // returns a new array
  copy(): number[] {
    return this.items.slice(0);
  }
  // returns the receiver's own array (not new)
  own(): number[] {
    return this.items;
  }
  // a new array or the argument
  either(a: number[], fresh: boolean): number[] {
    return fresh ? this.items.slice(1) : a;
  }
  self(): Box {
    return this;
  }
}

const saved: number[][] = [];
let global: number[] | null = null;

class Keeper {
  last: number[] = [];
}

function work(b: Box, k: Keeper, i: number): number {
  const c = b.copy(); // discarded after use
  let s = c.length + c[c.length - 1]!;
  const o = b.own(); // the receiver's array, must not be freed
  s += o.length;
  const e = b.either(o, i % 2 === 0); // sometimes the argument itself
  s += e.length + o[0]!;
  const t = b.self(); // the receiver itself
  s += t.items.length;
  if (i % 5 === 0) saved.push(b.copy()); // stored into an array
  if (i % 7 === 0) global = b.copy(); // stored into a global
  if (i % 3 === 0) k.last = b.copy(); // stored into a field
  return s;
}

function grab(b: Box): () => number {
  const c = b.copy();
  return () => c.length;
}

function back(b: Box): number[] {
  const c = b.copy();
  return c;
}

const box = new Box(6);
const keeper = new Keeper();
let acc = 0;
for (let i = 0; i < 30; i++) {
  acc += work(box, keeper, i);
  acc += label([new Named("a", i), new Plain(), i, "s", [i, i + 1]]).length;
}
const g = grab(box);
const r = back(box);
box.items.push(99);
console.log(acc, g(), r.join(","), box.own().length);
console.log(saved.length, saved[1]!.join(","), global === null ? -1 : (global as number[]).length, keeper.last.join(","));
console.log(label([new Named("z", 9), new Plain(), null, undefined, true]));
