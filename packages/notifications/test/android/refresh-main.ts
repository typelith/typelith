// Built by ../android-handles.test.mjs: one notice of running work, shown again a thousand times.
import { show } from "@lapisui/notifications";
import { icon } from "../icon-source.js";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const pause = (ms: number): Promise<void> => new Promise<void>(resolve => setTimeout(resolve, ms));
const refresh = (n: number): Promise<void> => show({
  id: "job", title: `Step ${n}`, body: "running", icon, ongoing: true, progress: n / 1000,
  actions: [{ id: "stop", title: "Stop" }, { id: "say", title: "Reply", replyPlaceholder: "…" }],
});

async function main(): Promise<void> {
  for (let i = 0; i < 20; i++) await refresh(0);
  logLine("warm");
  await pause(8000);
  for (let i = 1; i <= 1000; i++) await refresh(i);
  await pause(3000); // Android drops updates that come too fast: the last one has to be alone
  await refresh(1000);
  logLine("refreshed");
  await pause(20_000); // the host test looks at the process: without a window it ends with main()
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
