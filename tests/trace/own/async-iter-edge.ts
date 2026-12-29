// Edge cases of async iteration: protocol errors, missing methods, tick order.
const log: string[] = [];

function tick(label: string, n: number): Promise<void> {
  return (async () => {
    for (let i = 0; i < n; i++) {
      log.push(label + i);
      await undefined;
    }
  })();
}

// an async iterator object without throw / return
function plainAsync(limit: number): AsyncIterable<number, string> {
  let i = 0;
  return {
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<number, string>> {
          i++;
          return Promise.resolve(i > limit ? { value: "done-" + String(i), done: true } : { value: i, done: false });
        },
      };
    },
  };
}

async function* delegating(src: AsyncIterable<number, unknown>): AsyncGenerator<number, unknown, unknown> {
  const r = yield* src;
  log.push("delegate returned " + String(r));
  return r;
}

// a sync iterator whose return() throws
function badReturn(): Iterable<number> {
  return {
    [Symbol.iterator]() {
      let i = 0;
      return {
        next(): IteratorResult<number, undefined> {
          i++;
          return { value: i, done: false };
        },
        return(): IteratorResult<number, undefined> {
          log.push("badReturn.return");
          throw new Error("from return");
        },
      };
    },
  };
}

// a next() that returns a non-object
function nonObject(): AsyncIterable<number> {
  return {
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<number, undefined>> {
          return Promise.resolve(42 as unknown as IteratorResult<number, undefined>);
        },
      };
    },
  };
}

async function* throwsInside(): AsyncGenerator<number, void, unknown> {
  yield 1;
  throw new Error("inside");
}

async function* awaitsRejected(): AsyncGenerator<number, void, unknown> {
  try {
    yield await Promise.reject(new Error("rejected await"));
  } catch (e) {
    log.push("caught " + (e as Error).message);
    yield 7;
  }
}

async function main(): Promise<void> {
  const dual = {
    *[Symbol.iterator]() { yield "sync"; },
    async *[Symbol.asyncIterator]() { yield "async"; },
  };
  for await (const kind of dual) console.log("dual", kind);
  // delegation to a plain async iterator: next() works, throw() closes and fails, return() passes through
  const d = delegating(plainAsync(2));
  console.log(JSON.stringify(await d.next()));
  console.log(JSON.stringify(await d.next()));
  console.log(JSON.stringify(await d.next()));
  console.log(log.join("|"));
  log.length = 0;

  const d2 = delegating(plainAsync(5));
  await d2.next();
  try {
    await d2.throw(new Error("into delegate"));
  } catch (e) {
    console.log("delegate throw:", e instanceof TypeError);
  }
  console.log(JSON.stringify(await d2.next()));

  const d3 = delegating(plainAsync(5));
  await d3.next();
  console.log(JSON.stringify(await d3.return("bye")));

  // the original exception wins over an error from return()
  try {
    for await (const v of badReturn()) {
      if (v === 2) throw new Error("body");
    }
  } catch (e) {
    console.log("caught", (e as Error).message);
  }
  // a break propagates the error from return()
  try {
    for await (const v of badReturn()) {
      if (v === 2) break;
    }
  } catch (e) {
    console.log("caught", (e as Error).message);
  }
  console.log(log.join("|"));
  log.length = 0;

  try {
    for await (const v of nonObject()) console.log(v);
  } catch (e) {
    console.log("non-object:", e instanceof TypeError);
  }

  try {
    for await (const v of throwsInside()) console.log("ti", v);
  } catch (e) {
    console.log("ti caught", (e as Error).message);
  }

  for await (const v of awaitsRejected()) console.log("ar", v);
  console.log(log.join("|"));
  log.length = 0;

  // microtask interleaving of the request queue against plain async functions
  async function* slow(): AsyncGenerator<number, string | undefined, unknown> {
    log.push("slow start");
    yield 1;
    await null;
    log.push("slow mid");
    yield 2;
    return undefined;
  }
  const s = slow();
  const pa = s.next();
  const pb = s.next();
  const pc = s.next();
  const t = tick("t", 6);
  pa.then((r) => log.push("a:" + JSON.stringify(r)));
  pb.then((r) => log.push("b:" + JSON.stringify(r)));
  pc.then((r) => log.push("c:" + JSON.stringify(r)));
  s.return(Promise.resolve("late")).then((r) => log.push("ret:" + JSON.stringify(r)));
  s.next().then((r) => log.push("after:" + JSON.stringify(r)));
  await t;
  await null;
  await null;
  console.log(log.join("|"));
  log.length = 0;

  // for await over a sync iterable of promises vs plain values: tick counts
  const t2 = tick("u", 8);
  (async () => {
    for await (const v of [Promise.resolve("p1"), "v2", Promise.resolve("p3")]) log.push(String(v));
    log.push("loop done");
  })();
  await t2;
  console.log(log.join("|"));
}
main();
