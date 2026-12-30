// Built by ../linux.test.mjs and run under Xvfb: sets the window's title and prints its events and closes it once resized.
import { View, render } from "@lapisui/core";
import { currentWindow } from "@lapisui/window";
import { argv } from "lith:process";

const app = render(() => View({}), { width: 320, height: 240 });
await app.nextFrame();
const win = currentWindow();
const events = win.events();
await win.setTitle(argv[2]!);
console.log("ready");
for await (const event of events) {
  console.log(event.type);
  if (event.type === "focus") await win.setTitle(argv[2]! + " focused");
  if (event.type === "resize") win.close();
}
