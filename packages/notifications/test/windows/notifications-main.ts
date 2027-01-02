// Built for Windows by ../windows.test.mjs and run in the VM's console session:
// verifies AUMID + Start Menu .lnk registration, permission.get(), createChannel(), show() with actions via
// WinRT ToastNotificationManager, and /push + /alarm NOT_IMPLEMENTED typed errors.
import { cancel, createChannel, interactions, permission, show, PlatformError } from "@lapisui/notifications";
import { register as registerPush } from "@lapisui/notifications/push";
import { available as alarmAvailable } from "@lapisui/notifications/alarm";
import { icon } from "../icon-source.js";
import { argv, exit } from "lith:process";
import { Worker } from "lith:worker";

const [title, body, waitMs] = argv.slice(2);
if (title === "threads") {
  const answers = Array.from({ length: 8 }, () => {
    const worker = new Worker(new URL("../windows/aumid-thread.ts", import.meta.url)), said = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()];
    let n = 0;
    worker.on("message", m => { said[n++]!.resolve(m); }).on("error", e => { said[0]!.reject(e); });
    return { worker, ready: said[0]!.promise, end: said[1]!.promise };
  });
  await Promise.all(answers.map(a => a.ready));
  for (const a of answers) a.worker.postMessage(0);
  console.log([...new Set(await Promise.all(answers.map(a => a.end)))].join(" | "));
  exit(0);
}
try {
  const perm = await permission.get();
  const req = await permission.request();
  console.log("permission " + perm + " " + req);
  await createChannel({ id: "updates", name: "Updates", importance: "default" });
  const feed = interactions();
  await show({
    id: "capw2-toast-1",
    title: title ?? "Lith Toast",
    body: body ?? "Hello from Windows WinRT ToastNotificationManager",
    channelId: "updates",
    icon,
    actions: [{ id: "open", title: "Open" }, { id: "reply", title: "Reply", replyPlaceholder: "Type reply" }],
  });
  console.log("shown");
  if (waitMs && Number(waitMs) > 0) {
    await new Promise<void>(resolve => setTimeout(() => resolve(), Number(waitMs)));
  }
  await show({ id: "job", title: "Copy", body: "3 of 12", progress: 0.25 });
  await show({ id: "job", title: "Copy", body: "6 of 12", progress: 0.5 });
  await cancel("job");
  await cancel("capw2-toast-1");
  await cancel("never shown");
  console.log("cancelled");
  await feed.close();
} catch (e) {
  console.log("fatal " + (e instanceof PlatformError ? e.code + " " + String(e.cause) : String(e)));
}
try { await registerPush(); } catch (e) { console.log("push " + (e instanceof PlatformError ? e.code : String(e))); }
try { await alarmAvailable(); } catch (e) { console.log("alarm " + (e instanceof PlatformError ? e.code : String(e))); }
