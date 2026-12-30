import { View, render } from "@lapisui/core";
import { existsSync, readFileSync } from "lith:fs";
import { cancel, schedule } from "@lapisui/background";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const base = "dev.typelith.e2ebg.";
const path = "/data/user/0/dev.typelith.e2ebg/task.txt";

async function main(): Promise<void> {
  const app = render(() => <View class="w-full h-full bg-sky-800" onClick={() => logLine("clicked")}/>);
  await app.nextFrame();
  if (existsSync(path)) {
    logLine("file " + readFileSync(path, "utf8"));
  } else {
    await expectUnknown(schedule(base + "unknown"));
    await expectUnknown(cancel(base + "unknown"));
    await schedule(base + "sync", { newMedia: true, earliestStartMs: 3600000 });
    await cancel(base + "sync");
    await schedule(base + "sync", { everyMs: 900000, network: "unmetered", charging: true });
    await schedule(base + "sync", { earliestStartMs: 3600000 });
    await schedule(base + "stop", { earliestStartMs: 3600000 });
    await schedule(base + "throw", { earliestStartMs: 3600000 });
    logLine("scheduled");
  }
}
async function expectUnknown(action: Promise<void>): Promise<void> {
  try { await action; }
  catch (e) { if ((e as { code?: string }).code === "UNSUPPORTED_OPTION") return; throw e; }
  throw new Error("accepted unregistered job");
}
main().catch((e: unknown) => logLine("error " + String(e)));
