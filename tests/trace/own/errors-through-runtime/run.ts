// Errors that leave the runtime are caught in the program, wherever its frames lie between. A wrong exception table in the archives ends the
// program here. The Android test packages/lapis/test/android/errors.test.mjs runs the same.
import { Worker } from "lith:worker";

type Log = (line: string) => void;

function caught(fn: () => unknown): string {
  try { fn(); return "no error"; } catch (e) { return (e as Error).name + ": " + (e as Error).message; }
}

/** The error passes `depth` frames that each have something to do. */
function through(depth: number, left: () => void): unknown {
  try { return depth === 0 ? JSON.parse("{") : [through(depth - 1, left)]; } finally { left(); }
}

function fromWorker(what: string, log: Log): Promise<void> {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { workerData: what });
  worker.on("message", line => { log("worker " + String(line)); });
  worker.on("error", e => { log("worker failed with " + (e as Error).name + ": " + (e as Error).message); });
  return new Promise(resolve => { worker.on("exit", () => { resolve(); }); });
}

export async function run(log: Log): Promise<void> {
  log("json " + caught(() => JSON.parse("{\"a\":")));
  log("length " + caught(() => new Array(-1)));
  log("uri " + caught(() => decodeURIComponent("%")));
  log("bigint " + caught(() => BigInt("x")));
  log("url " + caught(() => new URL("::")));
  // the texts of these differ from Node
  const open = String.fromCharCode(40);
  log("base64 " + caught(() => atob("*")).split(":")[0]!);
  log("regexp " + caught(() => new RegExp(open)).split(":")[0]!);
  log("utf-8 " + caught(() => new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array([255]))).split(":")[0]!);

  let left = 0;
  log("through " + caught(() => through(50, () => { left++; })) + ", " + left + " frames");
  let same = 0;
  for (let i = 0; i < 1000; i++) if (caught(() => JSON.parse("[1,")).startsWith("SyntaxError")) same++;
  log("again and again " + same);

  await fetch("http://127.0.0.1:1/").then(() => { log("fetch no error"); }, (e: unknown) => { log("fetch " + (e as Error).name); });
  await fromWorker("caught", log);
  await fromWorker("uncaught", log);
}
