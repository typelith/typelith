// E2E program for @lapisui/notifications + @lapisui/notifications/alarm:
// 1. Before permission: getPermission() === "prompt", show() -> PERMISSION_DENIED, scheduleExact without app-op -> PERMISSION_DENIED.
// 2. requestPermission() shows the real Android system permission dialog (tapped by the test via uiautomator) -> "granted".
// 3. createChannel + show (plain + with actions + inline RemoteInput) -> dumpsys notification verifies channels, records & actions.
// 4. interactions() receives the real action tap from the notification shade via LapisReceiver PendingIntent and acks it.
// 5. After appops grants SCHEDULE_EXACT_ALARM: scheduleExact(a1, +3s) + scheduleExact(a2, +60s) -> cancelExact(a2) -> a1 fires via AlarmManager!
import { cancel, createChannel, interactions, getPermission, requestPermission, show } from "@lapisui/notifications";
import { canScheduleExactAlarms, cancelExact, scheduleExact } from "@lapisui/notifications/alarm";
import { icon } from "../icon-source.js";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
async function code(f: () => Promise<unknown>): Promise<unknown> {
  try { return await f(); } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

async function main(): Promise<void> {
  logLine("before " + JSON.stringify({
    permission: await getPermission(),
    show: await code(() => show({ id: "early", title: "dropped" })),
    exact: await canScheduleExactAlarms(),
    scheduleDenied: await code(() => scheduleExact({ id: "denied", title: "no" }, Date.now() + 60000)),
  }));

  // Trigger real Android runtime permission dialog; test taps Allow via uiautomator
  logLine("requesting_perm");
  const req = await requestPermission();
  logLine("granted " + JSON.stringify({ permission: await getPermission(), request: req }));

  await createChannel({ id: "e2e.high", name: "E2E High", importance: "high" });
  await show({
    id: "n3", title: "Lith Action Notice", body: "Tap Approve", channelId: "e2e.high",
    actions: [{ id: "approve", title: "Approve" }, { id: "reply", title: "Reply", replyPlaceholder: "Write reply" }],
  });
  logLine("shown_action");

  // Listen for real notification action tap delivered via PendingIntent -> LapisReceiver
  const feed = await interactions();
  logLine("listening_interactions");
  const next = await feed[Symbol.asyncIterator]().next();
  if (!next.done) {
    logLine("interaction " + JSON.stringify({
      notificationId: next.value.notificationId, actionId: next.value.actionId, reply: next.value.reply,
      hasDeliveryId: next.value.deliveryId.length > 0,
    }));
    await next.value.ack();
  }
  await feed.close();

  // Android 15 puts two notices into a group, and a tap on the group opens the application without naming one
  await cancel("n3");
  await show({ id: "n0", title: "Tap the body", channelId: "e2e.high" });
  const taps = await interactions();
  logLine("tap_me");
  const tap = await taps[Symbol.asyncIterator]().next();
  if (!tap.done) {
    logLine("tapped " + JSON.stringify({ notificationId: tap.value.notificationId, actionId: tap.value.actionId, reply: tap.value.reply }));
    await tap.value.ack();
  }
  await taps.close();
  logLine("no_channel " + JSON.stringify(await code(() => show({ id: "lost", title: "lost", channelId: "never.created" }))));

  await show({ id: "n1", title: "lith title ✓", body: "lith body", channelId: "e2e.high" });
  await show({ id: "n2", title: "on the default channel" });
  logLine("shown");

  // Wait until test grants SCHEDULE_EXACT_ALARM appop
  for (let i = 0; i < 40 && !(await canScheduleExactAlarms()); i++) await pause(500);
  logLine("exact_allowed " + JSON.stringify(await canScheduleExactAlarms()));
  const now = Date.now();
  await scheduleExact({ id: "alarm-fire", title: "Alarm Fired", icon, body: "from AlarmManager", channelId: "e2e.high" }, now + 3500);
  await scheduleExact({ id: "alarm-cancel", title: "Should Cancel", channelId: "e2e.high" }, now + 120000);
  logLine("alarms_scheduled");
  await pause(1500);
  await cancelExact("alarm-cancel");
  logLine("alarm_cancelled");
  await pause(5000);
  logLine("done");
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
