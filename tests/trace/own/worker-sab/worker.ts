import { parentPort, threadId, workerData } from "lith:worker";
import { sumTo } from "./math.js";

interface Data {
  sab: SharedArrayBuffer;
  n: number;
  label: string;
}

const data = workerData as Data;
const port = parentPort!;
if (data.label === "idle") {
  port.on("message", (_m: unknown) => {});
  port.postMessage(["ready"]);
} else {
  const shared = new Int32Array(data.sab);
  Atomics.store(shared, 1, sumTo(data.n));
  Atomics.store(shared, 0, 1);
  Atomics.notify(shared, 0);
  port.on("message", (m: unknown) => {
    if (m instanceof SharedArrayBuffer) {
      Atomics.store(new Int32Array(m), 0, 42);
      port.postMessage(["stored"]);
    } else if (m instanceof Uint8Array) {
      m[0] = 99;
      m[3] = 7;
      port.postMessage(["view"]);
    } else if (m === "stop") {
      port.postMessage(["bye", threadId]);
      port.close();
    } else {
      port.postMessage(["echo", m]);
    }
  });
  port.postMessage(["ready", data.label, threadId]);
}
