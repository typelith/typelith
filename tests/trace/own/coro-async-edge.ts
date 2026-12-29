// Corner cases of the coroutine state machine: values and variables across suspensions,
// exception regions with and without suspension points, finally with await, parameters, this, closures.
function log(...xs: unknown[]): void { console.log(xs.join(" ")); }
function tick<T>(v: T): Promise<T> { return Promise.resolve(v); }
function fail(m: string): Promise<number> { return Promise.reject(new Error(m)); }

function sum3(a: number, b: number, c: number): number { return a * 100 + b * 10 + c; }

// operands evaluated before an await keep their values; a variable changed by an operand
async function order(): Promise<void> {
  let x = 1;
  log("order", sum3(x, await tick(2), x));
  log("order", x + (x = 5, await tick(1)) + x);
  const a = [10, 20];
  let i = 0;
  a[i++] = await tick(7);
  log("order", a[0], a[1], i);
  a[i]! += await tick(1);
  log("order", a[1]);
  const o = { n: 1 };
  o.n += await tick(2);
  log("order", o.n);
  log("order", (await tick(1)) + (await tick(2)) * (await tick(3)));
  log("order", `${await tick("a")}-${await tick("b")}`);
  log("order", [await tick(1), x, await tick(3)].join());
  const c = await tick(true) ? await tick("t") : "f";
  log("order", c, (await tick(0)) || (await tick("rhs")), (await tick(0)) && (await tick("no")), (await tick(null)) ?? (await tick("dflt")));
}

// method and closure calls with a suspension in the arguments
class Rec {
  k = 1;
  m(a: number, b: number): number { return this.k + a * 10 + b * 100; }
}
async function calls(): Promise<void> {
  let r = new Rec();
  const p = r;
  log("calls", r.m(await tick(1), 2), r.m(3, await tick(4)));
  log("calls", (r = new Rec(), r).m(await tick(5), await tick(6)), p === r);
  const f = (a: number, b: number): number => a - b;
  log("calls", f(await tick(9), await tick(1)));
  const o: { g?: (x: number) => number } = { g: (x: number): number => x + 1 };
  log("calls", o.g?.(await tick(1)), [1, 2].map((x) => x + 1).concat(await tick([3])).join());
  log("calls", Math.max(await tick(1), 5), String(await tick(7)), "abc".charAt(await tick(1)));
  const u = undefined as Rec | undefined;
  log("calls", u?.m(await tick(1), 0));
  try {
    (null as unknown as Rec).m(await tick(1), 0);
  } catch (e) {
    log("calls", (e as Error).name);
  }
}

// a variable written in try and read in catch, across suspensions on both sides
async function catchVar(): Promise<number> {
  let x = 0;
  await tick(0);
  try {
    x = 1;
    await tick(0);
    x = 2;
    throw new Error("e");
  } catch (e) {
    log("catchVar", x, (e as Error).message);
    await tick(0);
    log("catchVar", (e as Error).message, x);
    x = 3;
  }
  return x;
}

// no suspension inside the try, but a suspension before and after: the structured region stays
async function plainTry(): Promise<void> {
  let x = 1;
  await tick(0);
  try {
    if (x === 1) x = 2;
    log("plainTry", x);
    throw 5;
  } catch (e) {
    log("plainTry", e as number, x);
    x = 3;
  }
  await tick(0);
  log("plainTry", x);
  let y = 1;
  await tick(0);
  try {
    if (x === 0) y = 2;
    throw 6;
  } catch {
    log("plainTry", y);
  }
}

// suspension only in catch; only in finally (an exception crosses the await)
async function handlerAwait(): Promise<void> {
  try {
    throw new Error("a");
  } catch (e) {
    log("handlerAwait", await tick((e as Error).message));
  }
  try {
    try {
      throw new Error("b");
    } finally {
      await tick(0);
      log("handlerAwait finally");
    }
  } catch (e) {
    log("handlerAwait", (e as Error).message);
  }
}

// return / break / continue through finally blocks that await; a return in finally overrides
async function finallyFlow(): Promise<string> {
  const out: string[] = [];
  for (let i = 0; i < 4; i++) {
    try {
      if (i === 0) continue;
      if (i === 2) break;
      out.push("body" + i);
      await tick(0);
    } finally {
      await tick(0);
      out.push("fin" + i);
    }
  }
  log("finallyFlow", out.join());
  const r = await (async (): Promise<number> => {
    try {
      return await tick(1);
    } finally {
      await tick(0);
      log("finallyFlow return passes");
    }
  })();
  log("finallyFlow", r);
  const r2 = await (async (): Promise<number> => {
    try {
      throw new Error("lost");
    } finally {
      await tick(0);
      // eslint-disable-next-line no-unsafe-finally
      return 2;
    }
  })();
  log("finallyFlow", r2);
  outer: for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      try {
        if (j === 1) continue outer;
        if (i === 2) break outer;
        await tick(0);
        log("finallyFlow", i, j);
      } finally {
        log("finallyFlow fin", i, j);
      }
    }
  }
  return "done";
}

// nested tries, a rejected await in the inner one, rethrow to the outer one
async function nested(): Promise<void> {
  try {
    try {
      await fail("inner");
    } catch (e) {
      log("nested", (e as Error).message);
      await fail("from catch");
    } finally {
      log("nested finally");
    }
    log("nested unreachable");
  } catch (e) {
    log("nested", (e as Error).message);
  }
  for (let i = 0; i < 2; i++) {
    try {
      try {
        throw new Error("x" + i);
      } catch (e) {
        await tick(0);
        throw new Error((e as Error).message + "y");
      }
    } catch (e) {
      log("nested", (e as Error).message);
    }
  }
}

// a loop without a suspension inside a function that has them; switch; do-while; a suspension only on one path
async function loops(n: number): Promise<number> {
  let s = 0;
  for (let i = 0; i < n; i++) s += i;
  await tick(0);
  for (let i = 0; i < n; i++) {
    if (i % 2 === 0) s += await tick(i);
    else s -= 1;
  }
  let k = 0;
  do {
    k++;
    if (k === 2) await tick(0);
  } while (k < 3);
  while (await tick(k) > 0) k--;
  switch (await tick(n)) {
    case 1:
      s += 1000;
      break;
    case 3:
      s += await tick(100);
    // falls through
    case 4:
      s += 10;
      break;
    default:
      s = -1;
  }
  return s + k;
}

// per-iteration closures and boxed variables across suspensions
async function closures(): Promise<void> {
  const fs: (() => number)[] = [];
  for (let i = 0; i < 3; i++) {
    await tick(0);
    fs.push(() => i * 2);
  }
  log("closures", fs.map((f) => f()).join());
  let shared = 1;
  const inc = (): void => { shared++; };
  inc();
  await tick(0);
  inc();
  log("closures", shared);
  const later = async (): Promise<number> => { await tick(0); shared += 10; return shared; };
  log("closures", await later(), shared);
}

class Counter {
  n = 1;
  async add(k: number = 2): Promise<number> {
    await tick(0);
    this.n += k;
    const f = async (): Promise<number> => { await tick(0); return this.n * 2; };
    return await f();
  }
  static async make(): Promise<Counter> { await tick(0); return new Counter(); }
}

// parameter defaults and patterns reject the promise (async functions)
function boom(): number { throw new Error("boom"); }
async function dflt(a: number = boom()): Promise<number> { return a; }
async function pattern({ x, y = 2 }: { x: number; y?: number }, [z]: number[]): Promise<number> { await tick(0); return x + y + z!; }

async function noAwait(): Promise<number> { return 1; }
async function noAwaitThrow(): Promise<number> { throw new Error("sync body"); }
async function voidAwait(): Promise<void> { await undefined; await voidAwaitInner(); }
async function voidAwaitInner(): Promise<void> {}

// resolving with a promise; thenables; awaiting non-promises
async function resolving(): Promise<void> {
  log("resolving", await (async (): Promise<number> => tick(9))());
  const thenable = { then(f: (v: number) => void): void { f(4); } };
  log("resolving", await (thenable as unknown));
  log("resolving", await 3);
}

async function main(): Promise<void> {
  await order();
  await calls();
  log("catchVar", await catchVar());
  await plainTry();
  await handlerAwait();
  log(await finallyFlow());
  await nested();
  log("loops", await loops(3), await loops(1));
  await closures();
  const c = await Counter.make();
  log("Counter", await c.add(), await c.add(5), c.n);
  try { await dflt(); } catch (e) { log("dflt", (e as Error).message); }
  log("dflt", await dflt(1));
  log("pattern", await pattern({ x: 1 }, [3]));
  log("noAwait", await noAwait());
  noAwaitThrow().catch((e: unknown) => log("noAwaitThrow", (e as Error).message));
  await voidAwait();
  await resolving();
  log("end");
}
main();
