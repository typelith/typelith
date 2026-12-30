// Built by ../linux-activate.test.mjs. argv: a title and a mode: "default" (this program does nothing about clicks), "buttons" (the same, and
// it prints a pressed button), "manual" (clicks one after another: nothing, activate(), activate(userAction)), or "other" (no notice: the
// window the user works in).
import { View, render } from "@lapisui/core";
import { currentWindow } from "@lapisui/window";
import { createChannel, interactions, show } from "../../../notifications/src/index.js";
import { argv } from "lith:process";

const app = render(() => View({}), { width: 320, height: 240 });
await app.nextFrame();
const win = currentWindow();
const events = win.events();
await win.setTitle(argv[2]!);
const mode = argv[3]!;
await createChannel({ id: "urgent", name: "Urgent", importance: "high" }); // stays until it is clicked
const notice = { id: "n", channelId: "urgent", title: "done", body: "the task is done", actions: [{ id: "later", title: "Later" }] };

async function manual(): Promise<void> {
  let clicks = 0;
  for await (const { actionId, userAction } of await interactions({ activateWindow: false })) {
    clicks++;
    if (clicks === 2) await win.activate();
    if (clicks === 3) await win.activate(userAction);
    console.log("click", clicks, String(actionId), userAction.activationToken === undefined ? "no token" : "token");
    await show(notice);
    console.log("shown", clicks);
  }
}
if (mode === "manual") void manual();
async function buttons(): Promise<void> {
  for await (const { actionId } of await interactions()) if (actionId !== null) console.log("pressed", actionId);
}
if (mode === "buttons") void buttons();
if (mode !== "other") await show(notice);
console.log("ready");
for await (const event of events) console.log(event.type);
