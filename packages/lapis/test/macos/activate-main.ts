// By hand in a macOS app bundle, allow notifications, minimize and switch apps, check the Dock bounce, then press Restore on the notice.
import { View, Window } from "@lapisui/core";
import { effect } from "@lapisui/core/signals";
import { createChannel, interactions, requestPermission, show } from "../../../notifications/src/index.js";

if (await requestPermission() !== "granted") throw new Error("notification permission required");
await createChannel({ id: "quiet", name: "Window", importance: "low" });
const notices = await interactions();
let asked = false;
const win = Window.open(w => {
  let prevActive: boolean | undefined;
  effect(() => {
    const active = w.active;
    if (prevActive !== undefined && active !== prevActive) {
      if (!active && !asked) {
        asked = true;
        void (async () => {
          await new Promise<void>(resolve => setTimeout(resolve, 3000));
          await w.activate();
          await show({
            id: "window",
            channelId: "quiet",
            title: "Did the window stay minimized?",
            actions: [{ id: "restore", title: "Restore" }],
          });
        })();
      } else if (active && asked) {
        w.title = "Window focused";
      }
    }
    prevActive = active;
  });
  return View({});
}, { width: 460, height: 180, title: "Minimize this window and switch apps" });

await win.opened;
async function restore(): Promise<void> {
  for await (const action of notices) {
    try {
      if (action.actionId === "restore") await win.activate(action.userAction);
    } finally { await action.ack(); }
  }
}
void restore();
await win.closed;
await notices.close();
