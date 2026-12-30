// Built by ../android.test.mjs: one notice of running work through its life, beside another one that must stay. Every step is
// logged and then left on the screen while the test reads it from NotificationManagerService.
import { cancel, show } from "@lapisui/notifications";
import { icon } from "../icon-source.js";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function step(name: string): Promise<void> {
  logLine(name);
  await new Promise<void>(resolve => setTimeout(resolve, 6000));
}

async function main(): Promise<void> {
  await cancel("never shown");
  await show({ id: "other", title: "Other", icon });
  await show({ id: "job", title: "Building", body: "3 of 12", ongoing: true, progress: 0.25 });
  await step("started");
  await show({ id: "job", title: "Testing", ongoing: true, progress: 0.75 });
  await step("updated");
  await show({ id: "job", title: "Publishing", ongoing: true, progress: "indeterminate" });
  await step("moving");
  await show({ id: "job", title: "Done" });
  await step("finished");
  await cancel("job");
  await step("cancelled");
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
