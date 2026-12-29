// Getters that use `this`, inlined by MIR in hot loops (inline-method): the receiver check comes first (the same
// TypeError as the read), `this` is the checked receiver, the getter's own reads, side effects and nested getters keep
// their order, and an overriding subclass getter is not inlined in place of the base one.
class Vec {
  #items: number[];
  reads = 0;
  constructor(items: number[]) {
    this.#items = items;
  }
  get length(): number {
    this.reads++;
    return this.#items.length;
  }
  get first(): number {
    return this.#items[0] ?? -1;
  }
  get twice(): number {
    return this.length * 2;
  }
  at(i: number): number {
    return this.#items[i]!;
  }
}

class Base {
  constructor(readonly n: number) {}
  get size(): number {
    return this.n;
  }
}
class Big extends Base {
  override get size(): number {
    return this.n * 100;
  }
}

function sum(v: Vec): number {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v.at(i) + v.first;
  return s;
}

function twice(v: Vec): number {
  let s = 0;
  for (let i = 0; i < 3; i++) s += v.twice;
  return s;
}

function sizes(bs: Base[]): number {
  let s = 0;
  for (let i = 0; i < bs.length; i++) s += bs[i]!.size;
  return s;
}

function maybe(v: Vec | null): number {
  let s = 0;
  for (let i = 0; i < 2; i++) s += v!.length;
  return s;
}

const v = new Vec([3, 4, 5]);
console.log(sum(v), v.reads, twice(v), v.reads);
console.log(sizes([new Base(1), new Big(2), new Base(3)]));
console.log(maybe(v));
try {
  console.log(maybe(null));
} catch (e) {
  console.log("caught", e instanceof TypeError);
}
const empty = new Vec([]);
console.log(sum(empty), empty.first, empty.reads);
