// E2E program: process-wide runtime permission queue across main and Workers, including Worker termination.
// Worker 1 opens the first dialog and is terminated while it is on screen; Worker 2 queues behind it and is terminated
// before its turn (must be skipped without prompting); Worker 3 and main both queue behind them and must both succeed.
import { Worker } from "lith:worker";
import { ensurePermissions, hasPermission, permissionAsked } from "@typelith/bindgen-android/context";
import { logLine } from "../../test-support/log.js";

const P_W1 = "android.permission.RECORD_AUDIO";
const P_W2 = "android.permission.CAMERA";
const P_W3 = "android.permission.READ_CONTACTS";
const P_MAIN = "android.permission.READ_CALENDAR";

function spawn(name: string, perm: string): Promise<{ w: Worker; done: Promise<string>; exited: Promise<number> }> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./perms-worker.ts", import.meta.url), { workerData: { name, perm } });
    const done = Promise.withResolvers<string>();
    const exited = Promise.withResolvers<number>();
    w.on("message", (m: unknown) => {
      if (m === "ready") resolve({ w, done: done.promise, exited: exited.promise });
      else if (typeof m === "string" && m.startsWith("done:")) done.resolve(m.slice(5));
    });
    w.on("exit", (code: unknown) => exited.resolve(Number(code)));
    w.on("error", reject);
  });
}

async function main(): Promise<void> {
  const [w1, w2, w3] = await Promise.all([
    spawn("w1", P_W1),
    spawn("w2", P_W2),
    spawn("w3", P_W3),
  ]);

  const wait = (ms: number): Promise<void> => new Promise<void>(resolve => setTimeout(resolve, ms));

  // 1) Worker 1 triggers the first system permission dialog.
  w1.w.postMessage("ask");
  // Wait briefly so Worker 1's dialog is the active request, then enqueue Worker 2, Worker 3, and Main in order.
  await wait(300);
  w2.w.postMessage("ask");
  await wait(150);
  w3.w.postMessage("ask");
  await wait(150);
  const mainP = ensurePermissions([P_MAIN], "read calendar").then(
    () => "ok",
    (e: unknown) => e instanceof Error ? `${e.name}:${(e as { code?: string }).code ?? ""}:${e.message}` : String(e),
  );
  await wait(150);

  // 2) Terminate Worker 1 (active dialog owner) and Worker 2 (queued behind it) before the user answers dialog #1.
  await w1.w.terminate();
  await w2.w.terminate();
  await Promise.all([w1.exited, w2.exited]);
  logLine("armed");

  // 3) Wait for Worker 3 and Main to receive their turns and finish.
  const [w3Res, mainRes] = await Promise.all([w3.done, mainP]);
  w3.w.postMessage("stop");
  await w3.exited;
  logLine("result " + JSON.stringify({
    w3: w3Res,
    main: mainRes,
    hasW2: hasPermission(P_W2),
    askedW2: permissionAsked(P_W2),
    hasW3: hasPermission(P_W3),
    hasMain: hasPermission(P_MAIN),
  }));
}

main().catch((e: unknown) => { logLine("error " + String(e)); });
