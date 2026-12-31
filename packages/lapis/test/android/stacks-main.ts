// Built by stacks.test.mjs, which names the lines of this file.
import { logLine } from "../../../bindgen-android/test-support/log.js";

/** The named functions of this program and their lines. */
function show(what: string, error: Error): void {
  const frames: string[] = [];
  for (const line of error.stack!.split("\n")) {
    const m = /^ +at ((?:async )?(?:inner|leaf|mid|chain|fails)) \(.*:(\d+):\d+\)$/.exec(line);
    if (m) frames.push(m[1]! + " " + m[2]!);
  }
  logLine(what + ": " + frames.join(", "));
}
function inner(): Error { return new Error("sync"); }
async function leaf(what: string): Promise<void> {
  await 1;
  show(what, new Error(what));
}
async function mid(what: string): Promise<void> {
  await leaf(what);
}
async function chain(): Promise<void> {
  await mid("after await");
  await mid("second await");
  await fails().catch((e: unknown) => { show("after a timer", e as Error); });
}
async function fails(): Promise<void> {
  await new Promise<void>(done => { setTimeout(done, 1); }); throw new RangeError("late");
}
show("sync", inner());
chain().then(() => { logLine("done"); }, (e: unknown) => { logLine("error " + String(e)); });
