// Each worker publishes one sequence in its ring lane. Atomic increments
// give every publication a unique ticket. Only report order-independent data.
import { launch, options } from "../dfz/launch.mjs";

export function stress(seed) {
  const workers = 4 + seed % 5;
  const rounds = 32 + seed % 97;
  const files = {
    "main.ts": `import { Worker } from "lith:worker";
const sab = new SharedArrayBuffer(4 * (2 + 8 * ${workers}));
const words = new Int32Array(sab);
let ready = 0;
let done = 0;
let total = 0;
for (let lane = 0; lane < ${workers}; lane++) {
  const w = new Worker(new URL("./worker.ts", import.meta.url), { workerData: { sab, lane } });
  w.on("message", (value: unknown) => {
    if (value === "ready") {
      if (++ready === ${workers}) { Atomics.store(words, 1, 1); Atomics.notify(words, 1); }
      return;
    }
    total += value as number;
    if (++done === ${workers}) {
      let valid = true;
      for (let i = 2; i < words.length; i++) {
        const last = ${rounds - 1};
        if (Atomics.load(words, i) !== last - ((last - (i - 2)) & 7)) valid = false;
      }
      const count = ${workers * rounds};
      if (!valid || Atomics.load(words, 0) !== count || total !== count * (count - 1) / 2) throw new Error("publication");
      console.log(valid, Atomics.load(words, 0), total);
    }
  });
}`,
    "worker.ts": `import { parentPort, workerData } from "lith:worker";
const data = workerData as { sab: SharedArrayBuffer; lane: number };
const words = new Int32Array(data.sab);
async function start(): Promise<void> {
  parentPort!.postMessage("ready");
  while (Atomics.load(words, 1) === 0) {
    if (data.lane % 2 === 0) Atomics.wait(words, 1, 0, 5);
    else {
      const ticket = Atomics.waitAsync(words, 1, 0, ${seed % 5 + 1});
      if (ticket.async) await ticket.value;
    }
  }
  publish();
}
function publish(): void {
let sum = 0;
for (let i = 0; i < ${rounds}; i++) {
  const key = { index: i };
  const refs = new WeakMap<object, Uint8Array>();
  refs.set(key, new Uint8Array([i]));
  Atomics.store(words, 2 + data.lane * 8 + (i & 7), refs.get(key)![0]!);
  sum += Atomics.add(words, 0, 1);
}
parentPort!.postMessage(sum);
clearTimeout(guard);
}
const guard = setTimeout(() => { throw new Error("missed wake"); }, 15000);
start();`,
  };
  return { sequence: [files], env: { LITH_GC_STRESS: "1", LITH_GC_VERIFY: "1" },
    node: src => Object.fromEntries(Object.entries(src).map(([name, s]) => [name, s.replace("lith:worker", "node:worker_threads")])) };
}
if (import.meta.main) await launch(options(), stress);
