// Built for Windows by ../windows.test.mjs and run in the VM's console session: adds a notification-area icon with
// a unique tooltip, prints "added" and the bounds of the first click event, then removes it. The PowerShell side
// finds the icon through UI Automation by that tooltip and clicks it.
import { createTray, PlatformError } from "@lapisui/tray";
import { argv } from "lith:process";
import { readFileSync } from "lith:fs";

const [iconPath, tooltip, waitMs, extra] = argv.slice(2);
const bytes = readFileSync(iconPath!);
const icon = {
  name: "icon.png", mimeType: "image/png", size: bytes.length, replay: "reopen" as const,
  async openStream(): Promise<ReadableStream<Uint8Array>> {
    return new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } });
  },
};
try {
  if (tooltip === "--title") {
    await createTray({ icon, title: "x" });
  } else {
    const menuMode = extra === "--menu";
    const wantEvents = extra === "--readd" || menuMode ? 2 : 1;
    const tray = await createTray({
      icon,
      tooltip: tooltip!,
      menu: [{ id: "pick-me", title: "PickMeItem" }],
      menuOnLeftClick: menuMode,
    });
    console.log("added");
    const events = tray.events();
    const it = events[Symbol.asyncIterator]();
    const deadline = Date.now() + Number(waitMs ?? "5000");
    for (let i = 0; i < wantEvents; i++) {
      const rem = Math.max(100, deadline - Date.now());
      const timeout = new Promise<"timeout">(resolve => setTimeout(() => resolve("timeout"), rem));
      const next = await Promise.race([it.next(), timeout]);
      if (next === "timeout") { console.log("no event"); break; }
      if (next.done) break;
      console.log("event " + JSON.stringify(next.value));
    }
    try { await tray.setTitle("x"); } catch (e) { console.log("setTitle " + (e instanceof PlatformError ? e.code : String(e))); }
    try { await tray.update({ title: "x" }); } catch (e) { console.log("update title " + (e instanceof PlatformError ? e.code : String(e))); }
    if (menuMode) {
      // the PowerShell side finds the icon under its new name and presses the menu item that was not there before
      await tray.update({ icon, tooltip: tooltip + "-2", menu: [{ id: "second", title: "SecondItem" }] });
      console.log("updated");
      const left = new Promise<"timeout">(resolve => setTimeout(() => resolve("timeout"), 15000));
      for (;;) {
        const next = await Promise.race([it.next(), left]);
        if (next === "timeout" || next.done) { console.log("no second item"); break; }
        if (next.value.type === "menu-item") { console.log("event " + JSON.stringify(next.value)); break; }
      }
    }
    await events.close();
    await tray.close();
    console.log("removed");
  }
} catch (e) {
  console.log("error " + (e instanceof PlatformError ? e.code : String(e)));
}
