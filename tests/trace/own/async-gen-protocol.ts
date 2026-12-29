const log: string[] = [];

async function* withFinally(): AsyncGenerator<number, string, unknown> {
  try {
    yield 1;
    yield 2;
    return "ret";
  } finally {
    log.push("finally");
    await null;
    log.push("finally after await");
  }
}

async function* inner(): AsyncGenerator<string, string, unknown> {
  try {
    const a = yield "i1";
    log.push("inner got " + String(a));
    yield "i2";
  } catch (e) {
    log.push("inner caught " + String(e));
    yield "i3";
  } finally {
    log.push("inner finally");
  }
  return "inner-ret";
}

async function* outer(): AsyncGenerator<string, string, unknown> {
  yield "o1";
  const r = yield* inner();
  log.push("delegate result " + r);
  const s = yield* ["s1", "s2"];
  log.push("sync delegate result " + String(s));
  return "outer-ret";
}

class Ticker {
  n: number;
  constructor(n: number) { this.n = n; }
  async *[Symbol.asyncIterator](): AsyncGenerator<number, void, unknown> {
    for (let i = 0; i < this.n; i++) yield i * 10;
  }
  async *values(): AsyncGenerator<number, void, unknown> {
    yield* this;
  }
}

const manual = {
  i: 0,
  [Symbol.asyncIterator]() {
    return {
      next: (): Promise<IteratorResult<number, undefined>> => {
        manual.i++;
        log.push("manual next " + manual.i);
        return Promise.resolve(manual.i > 3 ? { value: undefined, done: true } : { value: manual.i, done: false });
      },
      return: (): Promise<IteratorResult<number, undefined>> => {
        log.push("manual return");
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  },
};

function* syncGen(): Generator<number, void, unknown> {
  try {
    yield 1;
    yield 2;
    yield 3;
  } finally {
    log.push("syncGen finally");
  }
}

async function main(): Promise<void> {
  const g = withFinally();
  console.log(JSON.stringify(await g.next()));
  console.log(JSON.stringify(await g.return("early")));
  console.log(JSON.stringify(await g.next()));
  console.log(log.join("|"));
  log.length = 0;

  const o = outer();
  for (let i = 0; i < 8; i++) {
    const r = i === 2 ? await o.next("sent") : i === 3 ? await o.throw("boom") : await o.next();
    console.log(i, JSON.stringify(r));
  }
  console.log(log.join("|"));
  log.length = 0;

  for await (const v of new Ticker(3)) console.log("ticker", v);
  for await (const v of new Ticker(2).values()) console.log("values", v);

  for await (const v of manual) {
    console.log("manual", v);
    if (v === 2) break;
  }
  console.log(log.join("|"));
  log.length = 0;

  try {
    for await (const v of syncGen()) {
      console.log("sg", v);
      if (v === 2) throw new Error("stop");
    }
  } catch (e) {
    console.log("caught", (e as Error).message);
  }
  console.log(log.join("|"));
  log.length = 0;

  // throw at start / return at start
  const g2 = withFinally();
  try { await g2.throw("t0"); } catch (e) { console.log("throw at start", e); }
  console.log(JSON.stringify(await g2.next()));
  const g3 = withFinally();
  console.log(JSON.stringify(await g3.return(Promise.resolve("r0"))));

  // rejection in the async-from-sync wrapper closes the sync iterator
  try {
    for await (const v of (function* () { try { yield 1; yield Promise.reject("rej"); yield 3; } finally { log.push("closed"); } })()) {
      console.log("w", v);
    }
  } catch (e) {
    console.log("rejected", e);
  }
  console.log(log.join("|"));
  log.length = 0;

  // labeled continue / return inside for await
  async function find(): Promise<number> {
    outerLoop: for await (const a of new Ticker(3)) {
      for await (const b of [1, 2]) {
        if (b === 2) continue outerLoop;
        if (a === 20) return a + b;
      }
    }
    return -1;
  }
  console.log("find", await find());
}
main();
