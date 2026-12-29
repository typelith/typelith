import { parentPort, workerData } from "lith:worker";

const data = workerData as { sab: SharedArrayBuffer };
const i32 = new Int32Array(data.sab);
const port = parentPort!;
port.on("message", (m: unknown) => {
  if (m === "notify2") {
    // FIFO: two of the three main-thread async waiters wake, the third stays queued.
    port.postMessage(["notified", Atomics.notify(i32, 0, 2)]);
  } else if (m === "syncwait") {
    Atomics.store(i32, 3, 1);
    port.postMessage(["woke", Atomics.wait(i32, 2, 0, 10000)]);
  } else if (m === "shapes") {
    const equal = Atomics.waitAsync(i32, 1, 1, 0);
    const zero = Atomics.waitAsync(i32, 1, 0, 0);
    const timed = Atomics.wait(i32, 1, 0, 30);
    const mismatch = Atomics.wait(i32, 1, 5, 30);
    port.postMessage(["shapes", equal.async, equal.async ? "" : equal.value, zero.async, zero.async ? "" : zero.value, timed, mismatch]);
  } else if (m === "stop") {
    port.close();
  }
});
port.postMessage(["ready"]);
