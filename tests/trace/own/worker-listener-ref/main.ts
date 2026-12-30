// What keeps the two ends of a Worker alive, as in Node: the first "message" listener refers the channel again, also after
// unref(), and the removal of the last one lets it go. A message that arrives between two listeners waits for the next one.
import { Worker } from "lith:worker";

const start = (mode: string): Worker => new Worker(new URL("./worker.ts", import.meta.url), { workerData: mode });
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

// The Worker's end: does it stay alive after what `mode` does?
for (const mode of ["none", "on", "unref on", "on unref", "on unref on", "on off", "error only", "ref", "once", "once unref", "closed"]) {
  const w = start(mode);
  const seen: unknown[] = [];
  const exited = new Promise<void>(resolve => w.on("exit", () => resolve()));
  w.on("message", (m: unknown) => seen.push(m));
  w.postMessage("hello");
  const timer = setTimeout(() => {
    seen.push("alive");
    w.terminate();
  }, 700);
  await exited;
  clearTimeout(timer);
  console.log(mode + ":", seen.join(", "));
}

// The parent's end: nobody listened to 0 to 3 when they came, except once.
const burst = start("burst");
const heard: string[] = [];
burst.once("message", (m: unknown) => heard.push("once " + String(m)));
await sleep(400);
heard.push("later");
burst.on("message", (m: unknown) => {
  heard.push("on " + String(m));
  queueMicrotask(() => heard.push("job " + String(m)));
});
await new Promise<void>(resolve => burst.on("exit", () => resolve()));
console.log(heard.join(", "));

// Let go and taken up again: the last message keeps the process alive, and an unreferred Worker does not.
const silent = start("on");
silent.unref();
const late = start("late");
late.unref();
late.on("message", (m: unknown) => {
  console.log("late message", m);
  late.unref();
});
console.log("main done");
