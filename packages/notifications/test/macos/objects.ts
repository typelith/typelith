// Run outside an application bundle. Build real requests and a delegate without ever attaching them to a notification center.
import { canRequireAuthentication, cancel, createChannel, interactions, permission, PlatformError, show } from "@lapisui/notifications";
import { available, cancel as cancelAlarm, schedule } from "@lapisui/notifications/alarm";
import { register, unregister } from "@lapisui/notifications/push";
import { start } from "@lapisui/notifications/foreground";
import * as UN from "../../src/gen/macos.gen.js";
import { notificationDelegate, requestFor } from "../../src/host/macos.js";
import { icon } from "../icon-source.js";

async function refuses(work: Promise<unknown>, code: string): Promise<void> {
  try {
    await work;
  } catch (error) {
    if (error instanceof PlatformError && error.code === code) return;
    throw error;
  }
  throw new Error("expected " + code);
}

const notice = { id: "alarm", title: "Tea", body: "Ready", channelId: "quiet" };
const future = Date.now() + 60000;
await createChannel({ id: "quiet", name: "Quiet", importance: "low" });
if (await canRequireAuthentication()) throw new Error("locked actions");
await refuses(createChannel({ id: "", name: "Empty", importance: "low" }), "UNSUPPORTED_OPTION");
await refuses(permission.get(), "BUNDLE_REQUIRED");
await refuses(permission.request(), "BUNDLE_REQUIRED");
await refuses(show(notice), "BUNDLE_REQUIRED");
await refuses(cancel(notice.id), "BUNDLE_REQUIRED");
await refuses(interactions()[Symbol.asyncIterator]().next(), "BUNDLE_REQUIRED");
await refuses(available(), "BUNDLE_REQUIRED");
await refuses(schedule(notice, future), "BUNDLE_REQUIRED");
await refuses(cancelAlarm(notice.id), "BUNDLE_REQUIRED");
await refuses(cancelAlarm(""), "UNSUPPORTED_OPTION");
await refuses(schedule(notice, 0), "UNSUPPORTED_OPTION");
await refuses(schedule(notice, NaN), "UNSUPPORTED_OPTION");
await refuses(schedule({ ...notice, id: "" }, future), "UNSUPPORTED_OPTION");
await refuses(schedule({ ...notice, channelId: "missing" }, future), "UNSUPPORTED_OPTION");
await refuses(schedule({ ...notice, ongoing: true }, future), "UNSUPPORTED_OPTION");
await refuses(schedule({ ...notice, progress: 0 }, future), "UNSUPPORTED_OPTION");
await refuses(schedule({ ...notice, icon }, future), "UNSUPPORTED_OPTION");
await refuses(schedule({ ...notice, actions: [{ id: "reply", title: "Reply", replyPlaceholder: "Say" }] }, future), "UNSUPPORTED_OPTION");
await refuses(register(), "NOT_IMPLEMENTED");
await refuses(unregister(), "NOT_IMPLEMENTED");
await refuses(start({ notification: notice, type: "dataSync", stopTitle: "Stop" }), "UNSUPPORTED_OS");
console.log("refusals checked");

async function objects(): Promise<void> {
  using immediate = await requestFor({ id: "now", title: "Now" }, false);
  using now = immediate.content;
  using sound = now.sound;
  if (sound === null || now.body !== "" || immediate.trigger !== null) throw new Error("immediate notice");

  const before = Date.now();
  const target = before + 123456;
  using request = await requestFor(notice, true, "buttons", target);
  using content = request.content;
  if (request.identifier !== notice.id || content.title !== notice.title || content.body !== notice.body ||
      content.categoryIdentifier !== "buttons" || content.sound !== null) throw new Error("alarm content");
  using trigger = request.trigger;
  if (trigger === null) throw new Error("missing trigger");
  using timer = new UN.UNTimeIntervalNotificationTrigger(trigger.as("UNTimeIntervalNotificationTrigger"));
  using next = timer.nextTriggerDate();
  if (trigger.repeats || next === null || Math.abs(next.timeIntervalSince1970 * 1000 - target) >= 1000) throw new Error("alarm date");
  const delay = timer.timeInterval * 1000;
  if (!(delay > 0 && delay <= target - before && delay >= target - Date.now())) throw new Error("alarm interval");
  // The shared delegate object is created once and starts unref'd so the process exits without active feeds.
  const first = notificationDelegate();
  const second = notificationDelegate();
  if (first !== second) throw new Error("expected one delegate");
}
await objects();
console.log("requests checked");
