// Run as a macOS app, grant notification permission and press Ready on the only notice, Tea, after ten seconds.
import { cancel, createChannel, interactions, permission } from "@lapisui/notifications";
import { available, cancel as cancelAlarm, schedule } from "@lapisui/notifications/alarm";

if (await permission.request() !== "granted" || !await available()) throw new Error("notification permission required");
await createChannel({ id: "quiet", name: "Quiet", importance: "low" });
const feed = interactions();
const id = "com.apple.UNNotificationDefaultActionIdentifier";
const notice = { id: "tea", channelId: "quiet", title: "Tea", actions: [{ id, title: "Ready" }] };
try {
  const start = Date.now();
  await schedule({ ...notice, id: "cancel", title: "Cancelled" }, start + 5000);
  await cancelAlarm("cancel");
  await cancelAlarm("cancel");
  await schedule({ ...notice, title: "Replaced", actions: [{ id: "old", title: "Old" }] }, start + 6000);
  await schedule(notice, start + 10000);
  const result = await feed[Symbol.asyncIterator]().next();
  if (result.done) throw new Error("no interaction");
  await result.value.finish();
  if (result.value.notificationId !== notice.id || result.value.actionId !== id || Date.now() < start + 9000) {
    throw new Error("unexpected interaction");
  }
  console.log("alarm received");
} finally {
  await feed.close();
  await feed.close();
  await cancel(notice.id);
  await cancel("cancel");
}
