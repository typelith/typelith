// The parent of a Worker gets a copy of what nothing caught in it, whether the Worker's own modules use lith:worker or not.
import { Worker } from "lith:worker";

const names = ["syntax", "class", "cause", "text", "object", "rejection", "timer", "undefined"];
for (const name of names) {
  const worker = new Worker(new URL("./throws.ts", import.meta.url), { workerData: name });
  worker.on("error", e => {
    if (!(e instanceof Error)) { console.log(name, JSON.stringify(e)); return; }
    const { code } = e as { code?: unknown }, { cause } = e;
    console.log(name, e.name, e.message, e instanceof SyntaxError, code, cause instanceof RangeError ? cause.message : cause);
  });
  await new Promise<void>(resolve => { worker.on("exit", code => { console.log(name, "exit", code); resolve(); }); });
}
const plain = new Worker(new URL("./plain.ts", import.meta.url));
plain.on("error", e => { console.log("plain", (e as Error).name, (e as Error).message); });
plain.on("exit", code => { console.log("plain exit", code); });
