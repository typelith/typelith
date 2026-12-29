// Corner cases of generators and async generators through the coroutine state machine.
function log(...xs: unknown[]): void { console.log(xs.join(" ")); }
function tick<T>(v: T): Promise<T> { return Promise.resolve(v); }

function* basic(a: number): Generator<number, string, number> {
  let s = a;
  s += yield s;
  s += (yield s) * (yield s + 1);
  const arr = [yield 100, s, yield 200];
  log("basic arr", arr.join());
  return "r" + s;
}

// return() / throw() at a yield inside try, finally yields
function* fin(): Generator<unknown, unknown, number> {
  try {
    try {
      yield 1;
      yield 2;
    } catch (e) {
      log("fin caught", e as string);
      yield 3;
    } finally {
      log("fin finally");
      yield 4;
    }
    yield 5;
  } finally {
    log("fin outer");
  }
  return 99;
}

// the variable written in try, read in the handler
function* tryVar(): Generator<number, number, number> {
  let x = 0;
  try {
    x = yield 1;
    x = x + (yield 2);
    throw new Error("t");
  } catch {
    log("tryVar", x);
    x = yield 3;
  }
  return x;
}

// parameter defaults run at the call (a sync throw); the body runs on next()
function boom(): number { throw new Error("boom"); }
function* dflt(a: number = boom()): Generator<number> { log("dflt body"); yield a; }

class Tree {
  constructor(readonly v: number, readonly l: Tree | null, readonly r: Tree | null) {}
  *walk(): Generator<number> {
    if (this.l !== null) yield* this.l.walk();
    yield this.v;
    if (this.r !== null) yield* this.r.walk();
  }
  *[Symbol.iterator](): Iterator<number> { yield* this.walk(); }
}

function* delegates(): Generator<unknown, unknown, number> {
  const r1 = yield* inner(1);
  log("delegates", r1);
  const r2 = yield* [7, 8];
  log("delegates", r2);
  try {
    yield* inner(2);
  } catch (e) {
    log("delegates caught", e as string);
  }
  return 55;
}
function* inner(k: number): Generator<number, string, number> {
  const got = yield k;
  log("inner got", got);
  yield k + 1;
  return "I" + k;
}

// for-of with early exit closes a generator (break, return, throw) even when the body is in a generator itself
function* source(): Generator<number> {
  try {
    yield 1; yield 2; yield 3;
  } finally {
    log("source closed");
  }
}
function* forOfInGen(): Generator<number> {
  for (const x of source()) {
    if (x === 2) break;
    yield x * 10;
  }
  for (const x of source()) yield x;
}
function firstOf(): number {
  for (const x of source()) return x;
  return -1;
}

// destructuring with yield in a default, yield in conditions and short circuits
function* patterns(): Generator<number, string, number> {
  let a: number | undefined;
  let b: number | undefined;
  let c: number | undefined;
  const src: (number | undefined)[] = [undefined, 5];
  [a = yield 1, b = yield 2] = src;
  ({ c = yield 3 } = {} as { c?: number });
  const d = (yield 4) > 0 ? yield 5 : yield 6;
  const e = (yield 7) || (yield 8);
  return [a, b, c, d, e].join();
}

function show(r: unknown): string { return JSON.stringify(r); }

function drive<T>(g: Generator<number, T, number>): void {
  let i = 0;
  for (;;) {
    const r = g.next(i++);
    log("drive", r.value, r.done);
    if (r.done) return;
  }
}

async function* agen(n: number): AsyncGenerator<number, string, number | undefined> {
  let t = 0;
  try {
    for (let i = 0; i < n; i++) {
      const got = yield await tick(i);
      t += got ?? 0;
    }
    return "total" + t;
  } finally {
    await tick(0);
    log("agen finally", t);
  }
}

async function* agenDelegate(): AsyncGenerator<number, string, number | undefined> {
  const r = yield* agen(2);
  log("agenDelegate", r);
  yield* [10, 11];
  yield* (async function* (): AsyncGenerator<number> { yield 20; })();
  return await tick("x");
}

async function* agenThrows(): AsyncGenerator<number> {
  yield 1;
  throw new Error("agenThrows");
}

class AsyncCounter {
  constructor(readonly n: number) {}
  async *[Symbol.asyncIterator](): AsyncGenerator<number> {
    for (let i = 0; i < this.n; i++) { await tick(0); yield i; }
  }
}

async function forAwaits(): Promise<void> {
  for await (const x of agen(2)) log("forAwait", x);
  for await (const x of [tick(1), 2]) log("forAwait sync", x);
  for await (const { v, w = 9 } of [{ v: 1 }, { v: 2, w: 3 }] as { v: number; w?: number }[]) log("forAwait pattern", v, w);
  let y = 0;
  for await (y of new AsyncCounter(2)) log("forAwait assign", y);
  for await (const x of agen(5)) {
    if (x === 1) break;
    log("forAwait break", x);
  }
  outer: for (const a of [1, 2]) {
    for await (const x of agen(3)) {
      if (x === 1) continue outer;
      log("forAwait label", a, x);
    }
  }
  try {
    for await (const x of agen(3)) {
      await tick(0);
      throw new Error("in body " + x);
    }
  } catch (e) {
    log("forAwait", (e as Error).message);
  }
  try {
    for await (const x of agenThrows()) log("forAwait", x);
  } catch (e) {
    log("forAwait", (e as Error).message);
  }
  const r = await (async (): Promise<number> => {
    for await (const x of agen(3)) {
      if (x === 1) return x + 100;
    }
    return -1;
  })();
  log("forAwait return", r);
}

async function protocol(): Promise<void> {
  const g = agen(3);
  log("protocol", JSON.stringify(await g.next()), JSON.stringify(await g.next(5)));
  log("protocol", JSON.stringify(await g.return("early")));
  log("protocol", JSON.stringify(await g.next()));
  const h = agen(3);
  await h.next();
  try { await h.throw(new Error("into")); } catch (e) { log("protocol", (e as Error).message); }
  const d = agenDelegate();
  for (let i = 0; i < 8; i++) log("protocol d", JSON.stringify(await d.next(i)));
}

async function main(): Promise<void> {
  drive(basic(1));
  const f = fin();
  log(f.next(0).value, f.throw("x").value);
  log(f.next(0).value, f.return(7).value);
  log(show(f.next(0)));
  const f2 = fin();
  f2.next(0);
  log(show(f2.return(8)), show(f2.next(0)), show(f2.next(0)));
  drive(tryVar());
  try { dflt(); log("no throw"); } catch (e) { log("dflt", (e as Error).message); }
  const dd = dflt(1);
  log("dflt made");
  log(dd.next().value);
  const t = new Tree(2, new Tree(1, null, null), new Tree(3, null, null));
  log([...t.walk()].join(), [...t].join());
  const de = delegates();
  log(de.next(0).value, de.next(11).value, de.next(12).value, de.next(13).value);
  log(de.next(14).value, de.next(15).value);
  log(de.throw("into inner").value);
  log([...forOfInGen()].join());
  log(firstOf());
  drive(patterns());
  await forAwaits();
  await protocol();
  log("end");
}
main();
