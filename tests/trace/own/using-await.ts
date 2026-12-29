// `await using`: the microtask ticks of the disposal against an interleaved promise chain — the sync
// fallback, an async [Symbol.asyncDispose], null (one extra Await(undefined) when nothing else awaited), a sync
// `using` after a null `await using` (DisposeResources step 3.d) — plus errors, for-await heads and async generators.

const log: string[] = [];

function ticks(n: number): Promise<void> {
  let p = Promise.resolve();
  for (let i = 1; i <= n; i++) {
    const k = i;
    p = p.then(() => { log.push("t" + k); });
  }
  return p;
}

async function settle(title: string, run: () => Promise<void>): Promise<void> {
  const done = run();
  await ticks(6);
  await done;
  await new Promise<void>((r) => setTimeout(r, 0));
  console.log(title + ": " + log.join(","));
  log.length = 0;
}

class AsyncRes {
  name: string;
  fail: boolean;
  constructor(name: string, fail = false) {
    this.name = name;
    this.fail = fail;
  }
  async [Symbol.asyncDispose](): Promise<void> {
    log.push("ad " + this.name);
    if (this.fail) throw new Error("ad-" + this.name);
  }
}

class SyncRes {
  name: string;
  constructor(name: string) { this.name = name; }
  [Symbol.dispose](): void { log.push("sd " + this.name); }
}

function describe(e: unknown): string {
  if (e instanceof SuppressedError) return "Suppressed(" + describe(e.error) + " over " + describe(e.suppressed) + ")";
  if (e instanceof Error) return e.message;
  return String(e);
}

await settle("null", async () => {
  { await using x = null; log.push("in"); }
  log.push("after");
});

await settle("undefined + value", async () => {
  { await using x = undefined; await using y = new AsyncRes("y"); log.push("in"); }
  log.push("after");
});

await settle("sync fallback", async () => {
  { await using a = new SyncRes("a"); log.push("in"); }
  log.push("after");
});

await settle("async dispose", async () => {
  { await using a = new AsyncRes("a"); log.push("in"); }
  log.push("after");
});

await settle("literal async dispose", async () => {
  {
    await using a = { async [Symbol.asyncDispose](): Promise<void> { log.push("lit"); } };
    await using b = { [Symbol.asyncDispose]: (): Promise<void> => { log.push("arrow"); return Promise.resolve(); } };
    log.push("in");
  }
  log.push("after");
});

await settle("null then sync using", async () => {
  { await using n = null; using s = new SyncRes("s"); log.push("in"); }
  log.push("after");
});

await settle("sync using then null", async () => {
  { using s = new SyncRes("s"); await using n = null; log.push("in"); }
  log.push("after");
});

await settle("mixed order", async () => {
  {
    await using a = new AsyncRes("a");
    using b = new SyncRes("b");
    await using c = new SyncRes("c");
    await using d = null;
    log.push("in");
  }
  log.push("after");
});

await settle("errors", async () => {
  try {
    await using a = new AsyncRes("a", true);
    await using b = new AsyncRes("b", true);
    throw new Error("body");
  } catch (e) {
    log.push(describe(e));
  }
});

await settle("sync throw in fallback", async () => {
  try {
    await using a = { [Symbol.dispose](): void { throw new Error("sync-fallback"); } };
    log.push("in");
  } catch (e) {
    log.push("caught " + describe(e));
  }
});

await settle("type error", async () => {
  try {
    await using a = 1 as unknown as AsyncDisposable;
  } catch (e) {
    log.push(e instanceof TypeError ? "TypeError" : "other");
  }
  try {
    await using b = {} as unknown as AsyncDisposable;
  } catch (e) {
    log.push(e instanceof TypeError ? "TypeError" : "other");
  }
});

await settle("return through await using", async () => {
  async function f(): Promise<string> {
    await using a = new AsyncRes("ret");
    return "value";
  }
  log.push(await f());
});

await settle("for await head", async () => {
  async function* src(): AsyncGenerator<AsyncRes> {
    yield new AsyncRes("g1");
    yield new AsyncRes("g2");
  }
  for await (await using r of src()) log.push("body " + r.name);
  for (await using r of [new AsyncRes("l1"), new SyncRes("l2")]) log.push("loop");
});

await settle("async generator", async () => {
  async function* g(): AsyncGenerator<number> {
    await using r = new AsyncRes("agen");
    yield 1;
    yield 2;
  }
  for await (const v of g()) {
    log.push("v" + v);
    break;
  }
});

// top-level await using in the entry module
await using top = { async [Symbol.asyncDispose](): Promise<void> { console.log("top disposed"); } };
console.log("module end");
