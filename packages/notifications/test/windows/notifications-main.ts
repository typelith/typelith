// Built for Windows by ../windows.test.mjs and run in the VM's console session:
// verifies AUMID + Start Menu .lnk registration, getPermission(), createChannel(), show() with actions via
// WinRT ToastNotificationManager, and /push + /alarm NOT_IMPLEMENTED typed errors.
import { cancel, createChannel, interactions, getPermission, requestPermission, show, PlatformError } from "@lapisui/notifications";
import { register as registerPush } from "@lapisui/notifications/push";
import { canScheduleExactAlarms } from "@lapisui/notifications/alarm";
import { icon } from "../icon-source.js";
import { argv } from "lith:process";

const [title, body, waitMs] = argv.slice(2);
try {
  const perm = await getPermission();
  const req = await requestPermission();
  console.log("permission " + perm + " " + req);
  await createChannel({ id: "updates", name: "Updates", importance: "default" });
  const feed = await interactions();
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
try { await canScheduleExactAlarms(); } catch (e) { console.log("alarm " + (e instanceof PlatformError ? e.code : String(e))); }
