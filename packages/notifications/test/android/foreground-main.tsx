// Built by ../android-foreground.test.mjs, which reads the service and its notification from the system after each line.
import { Worker } from "lith:worker";
import { View, Window } from "@lapisui/core";
import { start as startForeground, type ForegroundOptions, type ForegroundService } from "@lapisui/notifications/foreground";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const options = (type: ForegroundOptions["type"]): ForegroundOptions =>
  ({ type, stopTitle: "Stop", notification: { id: "run", title: "2 agents working", body: "refactor the parser" } });
async function start(what: string, type: ForegroundOptions["type"]): Promise<ForegroundService | undefined> {
  try {
    const service = await startForeground(options(type));
    logLine(what + " started");
    return service;
  } catch (e) {
    logLine(what + " " + ((e as { code?: string }).code ?? String(e)));
    return undefined;
  }
}

async function main(): Promise<void> {
  const first = await start("first", "connectedDevice");
  const worker = new Worker(new URL("./foreground-worker.ts", import.meta.url));
  logLine("second " + await new Promise(resolve => { worker.on("message", resolve); worker.on("error", resolve); }));
  await pause(5000);
  await first!.update({ id: "run", title: "1 agent working", progress: 0.5 });
  logLine("updated");
  logLine("first ended " + await first!.ended); // the test presses Stop
  await first!.update({ id: "run", title: "too late" });
  const own = await start("own", "dataSync");
  await pause(3000);
  await own!.close();
  logLine("own ended " + await own!.ended);
  const limited = await start("limited", "dataSync"); // the test has shortened the limit
  logLine("limited ended " + await limited!.ended);
  logLine("waiting"); // long enough in the background for Android to refuse
  await pause(25000);
  await start("background", "connectedDevice");
}
Window.open(() => <View class="w-full h-full bg-sky-500"/>);
main().catch((e: unknown) => { logLine("error " + String(e)); });
