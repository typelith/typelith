// A worker with its own module and imports shares SAB bytes with the main entry.
import { Worker, parentPort, threadId, workerData } from "lith:worker";

{
  console.log("main", threadId, workerData, parentPort === null);
  const sab = new SharedArrayBuffer(16);
  const flags = new Int32Array(sab);
  const bytes = new Uint8Array(sab, 8, 4);
  const w = new Worker(new URL("./worker.ts", import.meta.url), { workerData: { sab, n: 5, label: "w1" } });
  // Block until the Worker has published its sum through the shared memory.
  while (Atomics.load(flags, 0) === 0) Atomics.wait(flags, 0, 0, 10000);
  console.log("sum", Atomics.load(flags, 1));
  const box = new SharedArrayBuffer(4);
  w.on("message", (m: unknown) => {
    const msg = m as unknown[];
    const kind = msg[0] as string;
    if (kind === "ready") {
      console.log("ready", msg[1] as string, msg[2] as number);
      w.postMessage(box);
      w.postMessage(bytes);
      w.postMessage("hello");
      w.postMessage("stop");
    } else if (kind === "stored") {
      console.log("stored", Atomics.load(new Int32Array(box), 0));
    } else if (kind === "view") {
      console.log("view", bytes[0]!, bytes[3]!);
    } else if (kind === "echo") {
      console.log("echo", msg[1] as string);
    } else {
      console.log(kind, msg[1] as number);
    }
  });
  w.on("exit", (code: unknown) => {
    console.log("exit", code as number);
    const idle = new Worker(new URL("./worker.ts", import.meta.url), { workerData: { sab, n: 0, label: "idle" } });
    idle.on("message", (_m: unknown) => {
      void idle.terminate().then((c: number) => console.log("terminated", c));
    });
  });
}
