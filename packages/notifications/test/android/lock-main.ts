// Built by ../android-lock.test.mjs, which presses the buttons on the lock screen.
import { canRequireAuthentication, createChannel, interactions, show } from "@lapisui/notifications";
import { canScheduleExactAlarms, scheduleExact } from "@lapisui/notifications/alarm";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const actions = [{ id: "allow", title: "Allow", authenticationRequired: true }, { id: "later", title: "Later" }];

async function main(): Promise<void> {
  logLine("authentication " + await canRequireAuthentication());
  logLine("alarms " + await canScheduleExactAlarms());
  const feed = await interactions();
  await createChannel({ id: "ask", name: "Questions", importance: "high" });
  await show({ id: "shown", title: "Shown question", channelId: "ask", actions });
  logLine("ready");
  for await (const i of feed) {
    logLine(`interaction ${i.notificationId} ${i.actionId}`);
    await i.ack();
    // the same buttons on a notice that Java posts, as it does for a foreground service
    if (i.actionId === "later") await scheduleExact({ id: "alarm", title: "Alarm question", channelId: "ask", actions }, Date.now() + 1000);
  }
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
