// The same function registered with once and with on: once ends its own registration only, off the last one.
import { Worker } from "lith:worker";

const messages = (label: string, add: (w: Worker, f: (m: unknown) => void) => void): Promise<void> => new Promise((done) => {
  const seen: unknown[] = [];
  const w = new Worker(new URL("./worker.ts", import.meta.url));
  add(w, (m) => { seen.push(m); });
  w.on("exit", (code: unknown) => { console.log(label, seen.join(), code); done(); });
});
await messages("once on", (w, f) => { w.once("message", f); w.on("message", f); });
await messages("on once", (w, f) => { w.on("message", f); w.once("message", f); });
await messages("on once off", (w, f) => { w.on("message", f); w.once("message", f); w.off("message", f); });
await messages("once once", (w, f) => { w.once("message", f); w.once("message", f); });
await messages("off inside", (w, f) => {
  const g = (m: unknown): void => { f(m); w.off("message", g); };
  w.on("message", g);
  w.on("message", g);
});
