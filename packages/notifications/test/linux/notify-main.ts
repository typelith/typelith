// Built by ../linux.test.mjs with `lith build` and run against a real org.freedesktop.Notifications server (dunst) on a
// private session bus: permission, a channel, a notice shown twice (the second replaces the first), then the first
// Interaction the user triggers on it.
import { PlatformError, canRequireAuthentication, cancel, createChannel, interactions, getPermission, requestPermission, show } from "@lapisui/notifications";
import { icon, notIcon } from "../icon-source.js";

async function main(): Promise<void> {
  console.log("permission", await getPermission(), await requestPermission());
  await createChannel({ id: "urgent", name: "Urgent", importance: "high" });
  console.log("authentication", await canRequireAuthentication());
  const feed = await interactions();
  await show({ id: "n1", title: "first <b>title</b>", body: "a & b", channelId: "urgent", actions: [{ id: "open", title: "Open", replyPlaceholder: "say" }] });
  await show({ id: "n1", title: "second <b>title</b>", body: "a & b", channelId: "urgent", icon, actions: [{ id: "allow", title: "Allow", authenticationRequired: true }, { id: "open", title: "Open", replyPlaceholder: "say" }] });
  try {
    await show({ id: "n2", title: "x", channelId: "nope" });
  } catch (e) {
    console.log("unknown channel", e instanceof PlatformError ? e.code : String(e));
  }
  try {
    await show({ id: "n2", title: "x", icon: notIcon });
  } catch (e) {
    console.log("no PNG", e instanceof PlatformError ? e.code : String(e));
  }
  console.log("shown");
  const it = feed[Symbol.asyncIterator]();
  const first = await it.next();
  if (first.done === true) console.log("interaction done");
  else {
    const i = first.value;
    console.log("interaction", i.notificationId, String(i.actionId), String(i.reply));
    await i.ack();
  }
  await feed.close();
  console.log("closed", (await it.next()).done === true);
  await show({ id: "job", title: "working", ongoing: true, progress: 0.4 });
  await cancel("job");
  await cancel("job");
  console.log("cancelled");
}

await main();
