// IteratorClose on a throw completion: an exception from return() is dropped and the body's exception wins;
// on break / return the exception from return() propagates. Covers sync for-of, for-of in an async function
// (the body awaits, so it is part of the state machine) and for-of in a generator.
class Src implements Iterable<number> {
  constructor(private tag: string, private throwsOnReturn: boolean) {}
  [Symbol.iterator](): Iterator<number> {
    let i = 0;
    const tag = this.tag;
    const bad = this.throwsOnReturn;
    return {
      next(): IteratorResult<number> {
        return { value: i++, done: false };
      },
      return(): IteratorResult<number> {
        console.log(tag, "return() at", i);
        if (bad) throw new Error(tag + ": from return()");
        return { value: undefined, done: true };
      },
    };
  }
}

function syncThrow(bad: boolean): void {
  try {
    for (const x of new Src("sync-throw", bad)) {
      if (x === 2) throw new Error("sync body");
    }
  } catch (e) {
    console.log("caught", (e as Error).message);
  }
}
function syncBreak(bad: boolean): void {
  try {
    for (const x of new Src("sync-break", bad)) {
      if (x === 1) break;
    }
    console.log("after sync break");
  } catch (e) {
    console.log("caught", (e as Error).message);
  }
}
function syncReturn(bad: boolean): number {
  try {
    for (const x of new Src("sync-return", bad)) {
      if (x === 3) return x;
    }
  } catch (e) {
    console.log("caught", (e as Error).message);
  }
  return -1;
}

async function tick(v: number): Promise<number> {
  return v;
}
async function asyncThrow(bad: boolean): Promise<void> {
  try {
    for (const x of new Src("async-throw", bad)) {
      const y = await tick(x);
      if (y === 2) throw new Error("async body");
    }
  } catch (e) {
    console.log("caught", (e as Error).message);
  }
}
async function asyncThrowUncaught(bad: boolean): Promise<void> {
  for (const x of new Src("async-reject", bad)) {
    if ((await tick(x)) === 1) throw new Error("async reject");
  }
}
async function asyncBreak(bad: boolean): Promise<void> {
  try {
    for (const x of new Src("async-break", bad)) {
      if ((await tick(x)) === 1) break;
    }
    console.log("after async break");
  } catch (e) {
    console.log("caught", (e as Error).message);
  }
}
async function asyncReturn(bad: boolean): Promise<number> {
  try {
    for (const x of new Src("async-return", bad)) {
      if ((await tick(x)) === 3) return x;
    }
  } catch (e) {
    console.log("caught", (e as Error).message);
  }
  return -1;
}

function* genThrow(bad: boolean): Generator<number> {
  for (const x of new Src("gen-throw", bad)) {
    yield x;
    if (x === 1) throw new Error("gen body");
  }
}

async function main(): Promise<void> {
  for (const bad of [false, true]) {
    console.log("--- return() throws:", bad);
    syncThrow(bad);
    syncBreak(bad);
    console.log("syncReturn", syncReturn(bad));
    await asyncThrow(bad);
    try {
      await asyncThrowUncaught(bad);
    } catch (e) {
      console.log("rejected", (e as Error).message);
    }
    await asyncBreak(bad);
    console.log("asyncReturn", await asyncReturn(bad));
    try {
      for (const v of genThrow(bad)) console.log("gen", v);
    } catch (e) {
      console.log("caught", (e as Error).message);
    }
  }
}
main();
