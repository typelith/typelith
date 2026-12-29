// Cross-Worker Atomics.waitAsync / notify / wait ordering (ECMA-262 25.4.14-25.4.16); test262 can only run this under $262.agent.
import { Worker } from "lith:worker";

{
  const sab = new SharedArrayBuffer(16);
  const i32 = new Int32Array(sab);
  const w = new Worker(new URL("./worker.ts", import.meta.url), { workerData: { sab } });
  const a = Atomics.waitAsync(i32, 0, 0, 10000);
  const b = Atomics.waitAsync(i32, 0, 0, 10000);
  const c = Atomics.waitAsync(i32, 0, 0, 10000);
  console.log("async", a.async, b.async, c.async);
  const order: string[] = [];
  if (a.async && b.async && c.async) {
    void a.value.then((r) => order.push("a:" + r));
    void b.value.then((r) => order.push("b:" + r));
    const done = c.value.then((r) => {
      order.push("c:" + r);
      console.log("order", order.join(" "));
      w.postMessage("syncwait");
    });
    void done;
    w.on("message", (m: unknown) => {
      const msg = m as unknown[];
      const kind = msg[0] as string;
      if (kind === "ready") {
        w.postMessage("notify2");
      } else if (kind === "notified") {
        console.log("notified", msg[1] as number);
        void Promise.all([a.value, b.value]).then(() => {
          console.log("pending after two", order.join(" "));
          console.log("own notify", Atomics.notify(i32, 0), Atomics.notify(i32, 0));
        });
      } else if (kind === "woke") {
        console.log("sync waiter", msg[1] as string);
        // A wait that times out leaves the queue clean: nothing to notify afterwards.
        const timeout = Atomics.waitAsync(i32, 1, 0, 20);
        if (timeout.async) void timeout.value.then((r) => {
          console.log("timeout", r, Atomics.notify(i32, 1));
          w.postMessage("shapes");
        });
      } else if (kind === "shapes") {
        console.log("shapes", msg.slice(1).join(" "));
        w.postMessage("stop");
      }
    });
    w.on("exit", (code: unknown) => console.log("exit", code as number));
    // The worker stores to index 3 right before it blocks in wait; keep notifying index 2 until it is queued.
    const poll = setInterval(() => {
      if (Atomics.load(i32, 3) === 0) return;
      const n = Atomics.notify(i32, 2, 1);
      if (n > 0) {
        console.log("woke sync waiter", n);
        clearInterval(poll);
      }
    }, 1);
  }
}
