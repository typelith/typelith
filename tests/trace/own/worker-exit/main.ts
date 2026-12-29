// Every way a Worker can end tells its parent, whatever the Worker's modules import: messages, then error, then exit with
// Node's exit code. plain.ts and helper-only.ts use neither lith:worker nor a promise: the job-end checkpoint they share with
// the rest of the program needs its module's state in each isolate, and without it such a Worker spun forever after its last
// job. (No lith:http or fetch here: with them every entry has that module anyway. Their Worker is own/worker-exit-network.)
import { exit } from "lith:process";
import { Worker } from "lith:worker";

type End = { lines: string[]; ms: number };

function run(name: string, w: Worker, onMessage?: (m: unknown) => void): Promise<End> {
  const lines: string[] = [], start = performance.now();
  return new Promise<End>((resolve: (end: End) => void): void => {
    const late = setTimeout(() => { console.log(name + ": still running after 10 s"); exit(1); }, 10000);
    w.on("message", (m: unknown) => { lines.push("message " + String(m)); if (onMessage !== undefined) onMessage(m); });
    w.on("error", (_e: unknown) => { lines.push("error"); });
    w.on("exit", (code: unknown) => {
      clearTimeout(late);
      lines.push("exit " + String(code));
      console.log(name + ": " + lines.join(", "));
      resolve({ lines, ms: performance.now() - start });
    });
  });
}

await run("plain", new Worker(new URL("./plain.ts", import.meta.url)));
await run("helper only", new Worker(new URL("./helper-only.ts", import.meta.url)));
await run("throws", new Worker(new URL("./throws.ts", import.meta.url)));
await run("rejects after an await", new Worker(new URL("./rejects.ts", import.meta.url)));
const waiting = new Worker(new URL("./await.ts", import.meta.url));
waiting.postMessage("early");
await run("top-level await", waiting);
await run("top-level rejection", new Worker(new URL("./await-reject.ts", import.meta.url)));
await run("unhandled rejection", new Worker(new URL("./unhandled.ts", import.meta.url)));
await run("process.exit(3)", new Worker(new URL("./exit3.ts", import.meta.url)));
const timer = await run("timer", new Worker(new URL("./timer.ts", import.meta.url)));
console.log("the timer ran: " + (timer.ms >= 145));
await run("message, then a late throw", new Worker(new URL("./late.ts", import.meta.url)));
await run("nested", new Worker(new URL("./nested.ts", import.meta.url)));

const idle = new Worker(new URL("./idle.ts", import.meta.url));
let terminated: Promise<number> | undefined;
await run("terminate", idle, () => { terminated = idle.terminate() as Promise<number>; });
console.log("terminate() gave " + (await terminated!));
console.log("done");
