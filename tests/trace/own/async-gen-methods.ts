// Async generators as methods, with `this`, parameters and closures; nested for-await.
class Range {
  lo: number;
  hi: number;
  constructor(lo: number, hi: number) {
    this.lo = lo;
    this.hi = hi;
  }
  async *items(step: number = 1): AsyncGenerator<number, void, unknown> {
    for (let i = this.lo; i < this.hi; i += step) {
      await null;
      yield i;
    }
  }
  static async *pairs(a: number[], b: string[]): AsyncGenerator<[number, string], void, unknown> {
    for (const x of a) for (const y of b) yield [x, y];
  }
}

const obj = {
  name: "obj",
  async *chars(s: string): AsyncGenerator<string, number, unknown> {
    let n = 0;
    for (const c of s) {
      n++;
      yield this.name + ":" + c;
    }
    return n;
  },
};

function thrower(): number {
  throw new Error("default param");
}

async function* withDefault(x: number = thrower()): AsyncGenerator<number, void, unknown> {
  yield x;
}

async function* mapAsync<T, U>(src: AsyncIterable<T>, f: (x: T) => U | Promise<U>): AsyncGenerator<U, void, unknown> {
  for await (const x of src) yield await f(x);
}

async function* take<T>(src: AsyncIterable<T>, n: number): AsyncGenerator<T, void, unknown> {
  if (n <= 0) return;
  let i = 0;
  for await (const x of src) {
    yield x;
    if (++i >= n) return;
  }
}

async function* naturals(): AsyncGenerator<number, void, unknown> {
  let i = 0;
  try {
    for (;;) yield i++;
  } finally {
    console.log("naturals closed at", i);
  }
}

async function collect<T>(src: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of src) out.push(x);
  return out;
}

async function main(): Promise<void> {
  console.log((await collect(new Range(0, 7).items(2))).join(","));
  console.log((await collect(Range.pairs([1, 2], ["a", "b"]))).map((p) => p[0] + p[1]).join(","));
  const it = obj.chars("hey");
  let r = await it.next();
  while (!r.done) {
    console.log(r.value);
    r = await it.next();
  }
  console.log("count", r.value);

  try {
    withDefault();
  } catch (e) {
    console.log("sync throw:", (e as Error).message);
  }
  console.log((await collect(withDefault(5))).join(","));

  const doubled = mapAsync(take(naturals(), 4), async (x: number) => x * 2);
  console.log((await collect(doubled)).join(","));

  let total = 0;
  for await (const a of new Range(1, 3).items()) {
    for await (const b of new Range(10, 12).items()) {
      total += a * b;
    }
  }
  console.log("total", total);

  // closures capturing loop variables across awaits inside an async generator
  async function* fns(): AsyncGenerator<() => number, void, unknown> {
    for (let i = 0; i < 3; i++) {
      await null;
      yield () => i * 100;
    }
  }
  const fs: (() => number)[] = [];
  for await (const f of fns()) fs.push(f);
  console.log(fs.map((f) => f()).join(","));
}
main();
