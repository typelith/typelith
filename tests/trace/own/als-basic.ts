// AsyncLocalStorage (a global, no import — Node's baseline gets it from node:async_hooks): run / getStore /
// exit / snapshot / bind; propagation through then (captured at registration), await, Promise.all / race,
// queueMicrotask, timers, file I/O callbacks, sync and async generators (Node's ALS: no capture at creation), a throw
// inside run restoring the outer store, and the log.ts-style nested merge of fields.
import * as fs from "lith:fs";

const als = new AsyncLocalStorage<string>();
const out: string[] = [];
const note = (what: string, target: string[] = out): void => { target.push(what + "=" + String(als.getStore())); };

function flush(title: string): void {
  console.log(title + ": " + out.join(" "));
  out.length = 0;
}

function tick(): Promise<void> {
  return new Promise<void>((r) => setTimeout(r, 0));
}

// synchronous run / nesting / exit / return value
note("outside");
const rv = als.run("A", () => {
  note("in A");
  als.run("B", () => note("in B"));
  note("back in A");
  als.exit(() => note("exit"));
  note("after exit");
  return 42;
});
note("after");
out.push("rv=" + rv);
flush("sync");

// a throw inside run restores the outer store
als.run("outer", () => {
  try {
    als.run("inner", () => {
      note("before throw");
      throw new Error("boom");
    });
  } catch (e) {
    note("caught");
  }
});
note("top");
flush("throw");

// then captures at registration: A creates, B registers, C resolves -> the callback sees B
let p: Promise<void> = Promise.resolve();
let res: () => void = () => {};
als.run("A", () => { p = new Promise<void>((r) => { res = r; }); });
const registered = als.run("B", () => p.then(() => note("then")));
als.run("C", () => res());
await registered;
// a settled promise: registration context too
const settled = Promise.resolve(1);
const finalized = als.run("D", () => settled.then(() => note("settled then")).finally(() => note("finally")));
const chained = als.run("E", () => settled.catch(() => 0).then(() => note("chained")));
await Promise.all([finalized, chained]);
flush("then");

// await keeps the context across suspensions; nested run across await
async function worker(tag: string, late: string[]): Promise<string> {
  note(tag + " start");
  await null;
  note(tag + " after await");
  await als.run(tag + "-nested", async () => {
    note(tag + " nested");
    await tick();
    note(tag + " nested after tick", late);
  });
  note(tag + " after nested", late);
  return String(als.getStore());
}
// The workers overlap. Report their timer continuations in worker order.
const w1Late: string[] = [];
const w2Late: string[] = [];
const w = await Promise.all([als.run("w1", () => worker("w1", w1Late)), als.run("w2", () => worker("w2", w2Late))]);
for (const entry of w1Late) out.push(entry);
for (const entry of w2Late) out.push(entry);
out.push("results=" + w.join(","));
note("main after all");
flush("await");

// Promise.all / race / allSettled / any callbacks
await als.run("P", async () => {
  const a = Promise.all([Promise.resolve(1), tick()]).then(() => note("all"));
  const b = Promise.race([tick(), Promise.resolve(2)]).then(() => note("race"));
  const c = Promise.allSettled([Promise.reject(new Error("x"))]).then(() => note("allSettled"));
  const d = Promise.any([Promise.resolve(3)]).then(() => note("any"));
  await Promise.all([a, b, c, d]);
  note("after combinators");
});
flush("combinators");

// queueMicrotask / setTimeout / setInterval capture at the call
als.run("M", () => queueMicrotask(() => note("microtask")));
const timeout = new Promise<void>((done) => {
  als.run("T", () => setTimeout(() => { note("timeout"); done(); }, 1));
});
let count = 0;
const intervals: string[] = [];
const interval = new Promise<void>((done) => {
  als.run("I", () => {
    const id = setInterval(() => {
      note("interval" + count, intervals);
      if (++count === 2) {
        clearInterval(id);
        done();
      }
    }, 1);
  });
});
await Promise.all([timeout, interval]);
for (const entry of intervals) out.push(entry);
flush("timers");

// file I/O callbacks
const dir = "out/tmp/als-basic";
await als.run("F", async () => {
  await fs.writeFile(dir + "/a.txt", "x");
  note("after write");
  const text = await fs.readFile(dir + "/a.txt", "utf8");
  note("after read " + text);
});
await als.run("G", () => fs.readFile(dir + "/a.txt", "utf8").then(() => note("read then")));
flush("io");

// generators: the body runs in the context of each next() (no capture at creation)
function* gen(): Generator<number> {
  note("gen first");
  yield 1;
  note("gen second");
  yield 2;
}
const g = als.run("created", () => gen());
als.run("next1", () => g.next());
als.run("next2", () => g.next());
async function* agen(): AsyncGenerator<number> {
  note("agen first");
  yield 1;
  await null;
  note("agen after await");
  yield 2;
}
const ag = als.run("acreated", () => agen());
await als.run("anext1", () => ag.next());
await als.run("anext2", () => ag.next());
await als.run("loop", async () => {
  for await (const v of agen()) note("for await " + v);
});
flush("generators");

// snapshot / bind
const snap = als.run("S", () => AsyncLocalStorage.snapshot());
const bound = als.run("BD", () => AsyncLocalStorage.bind(() => String(als.getStore())));
als.run("other", () => {
  out.push("snapshot=" + snap(() => String(als.getStore())));
  out.push("bound=" + bound());
  note("still other");
});
flush("snapshot");

// two stores are independent
const other = new AsyncLocalStorage<number>();
als.run("x", () => other.run(7, () => {
  out.push(String(als.getStore()) + "/" + String(other.getStore()));
  als.run("y", () => out.push(String(als.getStore()) + "/" + String(other.getStore())));
}));
flush("two stores");

// log.ts style: a child context merges its fields over the parent's
type Fields = { [k: string]: string };
const logCtx = new AsyncLocalStorage<Fields>();
function withFields<R>(fields: Fields, fn: () => R): R {
  const parent = logCtx.getStore();
  const merged: Fields = {};
  if (parent !== undefined) for (const k of Object.keys(parent)) merged[k] = parent[k]!;
  for (const k of Object.keys(fields)) merged[k] = fields[k]!;
  return logCtx.run(merged, fn);
}
function log(msg: string): void {
  const f = logCtx.getStore();
  out.push(msg + (f === undefined ? "" : " " + JSON.stringify(f)));
}
await withFields({ req: "1" }, async () => {
  log("start");
  await withFields({ user: "u" }, async () => {
    await tick();
    log("inner");
    withFields({ req: "override" }, () => log("override"));
  });
  log("end");
});
log("outside");
flush("log");
