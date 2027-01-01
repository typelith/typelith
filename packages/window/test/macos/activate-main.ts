// By hand in a macOS app bundle, allow notifications, minimize and switch apps, check the Dock bounce, then press Restore on the notice.
import { View, render } from "@lapisui/core";
import { currentWindow } from "@lapisui/window";
import { createChannel, interactions, requestPermission, show } from "../../../notifications/src/index.js";

if (await requestPermission() !== "granted") throw new Error("notification permission required");
await createChannel({ id: "quiet", name: "Window", importance: "low" });
const notices = await interactions();
const app = render(() => View({}), { width: 460, height: 180 });
const win = currentWindow();
await win.setTitle("Minimize this window and switch apps");
const events = win.events();
async function restore(): Promise<void> {
  for await (const action of notices) {
    try {
      if (action.actionId === "restore") await win.activate(action.userAction);
    } finally { await action.ack(); }
  }
}
void restore();
let asked = false;
for await (const event of events) {
  if (event.type === "blur" && !asked) {
    asked = true;
    await new Promise<void>(resolve => setTimeout(resolve, 3000));
    await win.activate();
    await show({ id: "window", channelId: "quiet", title: "Did the window stay minimized?",
      actions: [{ id: "restore", title: "Restore" }] });
  }
  if (event.type === "focus" && asked) await win.setTitle("Window focused");
}
await notices.close();
await events.close();
await app.closed;
