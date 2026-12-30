// Built by ../android-body.test.mjs, which looks at the notices in every form Android gives them.
import { createChannel, show } from "@lapisui/notifications";
import { scheduleExact } from "@lapisui/notifications/alarm";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const actions = [{ id: "allow", title: "Allow" }, { id: "deny", title: "Deny" }];
const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");

async function main(): Promise<void> {
  await createChannel({ id: "high", name: "High", importance: "high" });
  const post = async (title: string, body: string): Promise<void> => {
    await show({ id: "n", title, body, channelId: "high", actions });
    logLine("shown " + title);
    await pause(25000);
  };
  await post("Five lines", lines(5));
  await post("Changed", lines(6));
  await scheduleExact({ id: "alarm", title: "From an alarm", body: lines(5), channelId: "high", actions }, Date.now() + 1000);
  logLine("alarm");
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
