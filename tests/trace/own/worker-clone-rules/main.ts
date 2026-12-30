// postMessage and workerData follow the rules of structuredClone in both directions: getters run in the sender, a class
// instance arrives as a plain object, shared and cyclic references stay, and what cannot be cloned throws a DataCloneError
// where it is sent.
import { Worker } from "lith:worker";
import { describeValue, samples, uncloneable } from "./values.js";

class Point {
  x = 1;
  #hidden = 2;
  get sum(): number { return this.x + this.#hidden; }
}

let reads = 0;
const shared = new Uint8Array([1, 2, 3, 4]);
const cycle: Record<string, unknown> = { name: "cycle" };
cycle.self = cycle;
const w = new Worker(new URL("./worker.ts", import.meta.url), { workerData: { pattern: /d(?<n>\d)/giu, at: new Date(5) } });
const next = (): Promise<unknown> => new Promise(resolve => w.once("message", resolve));

console.log("workerData:", await next());
for (const [name, value] of samples()) {
  w.postMessage(value);
  console.log(name, "->", await next(), "|", describeValue(await next()));
}

const live = { get n(): number { return ++reads; }, set only(_v: number) { console.log("setter"); } };
w.postMessage(live);
console.log("getter ->", await next(), "|", describeValue(await next()), "reads", reads);
w.postMessage(new Point());
console.log("instance ->", await next(), "|", describeValue(await next()));
w.postMessage({ a: shared.subarray(1, 3), b: shared, c: [shared.buffer] });
await next();
const views = await next() as { a: Uint8Array; b: Uint8Array; c: ArrayBuffer[] };
views.b[1] = 9;
console.log("one buffer:", views.a[0], views.a.byteOffset, new Uint8Array(views.c[0]!)[1], shared[1]);
w.postMessage(cycle);
await next();
const back = await next() as Record<string, unknown>;
console.log("cycle:", back.self === back, back !== cycle, back.name);
const file = new Blob(["ab", "cd"], { type: "text/plain" });
w.postMessage(file);
await next();
const blob = await next() as Blob;
console.log("blob:", blob.size, blob.type, await blob.text());

for (const [name, make] of uncloneable()) {
  try {
    w.postMessage(make());
    console.log(name, "was sent");
  } catch (e) {
    console.log(name, "->", (e as Error).name, e instanceof DOMException, e instanceof TypeError);
  }
}
try {
  w.postMessage({ get bad(): number { throw new RangeError("from the getter"); } });
} catch (e) {
  console.log("throwing getter ->", (e as Error).name, (e as Error).message);
}
w.postMessage("refuse");
console.log("in the worker:", await next());
w.on("exit", (code: unknown) => console.log("exit", code));
w.postMessage("stop");
