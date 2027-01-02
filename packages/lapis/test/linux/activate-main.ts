// Built by ../linux-activate.test.mjs. argv: a title and a mode ("default", "buttons", "manual", or "other").
import { View, Window } from "@lapisui/core";
import { createChannel, interactions, show } from "../../../notifications/src/index.js";
import { argv } from "lith:process";

const win = Window.open(() => View({}), { width: 320, height: 240, title: argv[2]! });
await win.opened;
const mode = argv[3]!;
await createChannel({ id: "urgent", name: "Urgent", importance: "high" });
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
await win.closed;
