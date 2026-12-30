// ../android.test.mjs: a Worker is terminated while its sign-in waits; the redirect is then free for the program, and the browser's late answer
// to the Worker reaches nobody.
import { Worker } from "lith:worker";
import { openAuthSession, type AuthSessionResult } from "@lapisui/browser";
import { deepLinks } from "../../../app/src/host/android.js";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const signIn = (state: string): Promise<string> =>
  openAuthSession({ state, redirect: { kind: "fixed", uri: "lithauth://callback" }, authorizationUrl: () => "https://example.com/" + state })
    .then((r: AuthSessionResult) => JSON.stringify(r), (e: unknown) => (e as { code?: string }).code ?? String(e));

async function main(): Promise<void> {
  void (async () => { for await (const link of deepLinks({ consumer: "router" })) logLine("router " + link.url); })();
  const worker = new Worker(new URL("./auth-worker.ts", import.meta.url), { workerData: "of-the-worker" });
  logLine("worker " + await new Promise<unknown>(resolve => { worker.on("message", resolve); }));
  logLine("beside it " + await signIn("beside"));
  const over = new Promise<unknown>(resolve => { worker.on("exit", resolve); });
  void worker.terminate();
  logLine("worker exit " + String(await over));
  const mine = signIn("of-the-program");
  logLine("after it " + await Promise.race([mine, new Promise<string>(resolve => setTimeout(() => resolve("waits"), 1000))]));
  logLine("mine " + await mine);

  // One that ends by itself, answered, leaves the redirect as free
  const second = new Worker(new URL("./auth-worker.ts", import.meta.url), { workerData: "of-the-second" });
  const ended = new Promise<unknown>(resolve => { second.on("exit", resolve); });
  second.on("message", m => { logLine("second " + String(m)); });
  await ended;
  const last = signIn("last");
  logLine("ready");
  logLine("last " + await last);
  logLine("done");
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
