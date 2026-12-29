// @lapisui/tray on Linux, end to end (test/linux.test.mjs builds this with `lith build`, dev and release, and drives it with
// busctl against the real snixembed watcher on a private bus). Prints one line per step; events are printed as they arrive.
import { createTray, PlatformError } from "@lapisui/tray";
import * as process from "lith:process";

const ICON = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
const iconOf = (bytes: Uint8Array, mimeType: string) => ({ name: "icon", mimeType, size: bytes.length, replay: "reopen" as const,
  async openStream(): Promise<ReadableStream<Uint8Array>> {
    return new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } });
  } });
const icon = iconOf(ICON, "image/png");
const RED = iconOf(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22"><rect width="22" height="22" fill="#f00"/></svg>'), "image/svg+xml");
const BROKEN = { ...icon, openStream: async (): Promise<ReadableStream<Uint8Array>> => { throw new Error("no bytes"); } };
/** What update() does: its error code, or "ok". */
async function code(done: Promise<void>): Promise<string> {
  try { await done; return "ok"; } catch (e) { return e instanceof PlatformError ? e.code : "other"; }
}

async function main(): Promise<void> {
  if (process.argv[2] === "nobus") {
    try { await createTray({ icon }); console.log("created"); } catch (e) { console.log("no bus", e instanceof PlatformError ? e.code : "other"); }
    return;
  }
  const tray = await createTray({
    icon, title: "Lapis test", tooltip: "Lapis tooltip",
    menu: [{ id: "open", title: "Open_file" }, { id: "off", title: "Disabled", enabled: false }, { id: "dark", title: "Dark", checked: true },
      { id: "rename", title: "Rename" }, { id: "quit", title: "Quit" }, { id: "swap", title: "Swap" }],
  });
  console.log("created");
  let second = "no error";
  try { await createTray({ icon }); } catch (e) { second = e instanceof PlatformError ? e.code : "other"; }
  console.log("second tray", second);
  let bare = false;
  for await (const e of tray.events()) {
    if (e.type === "menu-item") {
      console.log("event menu-item", e.id);
      if (e.id === "rename") { await tray.setTitle("Renamed"); console.log("title set"); }
      if (e.id === "swap") {
        console.log("broken icon", await code(tray.update({ icon: BROKEN, tooltip: "never", menu: [] })));
        // started together, applied in order
        const done = await Promise.all([
          tray.update({ icon, tooltip: "first" }),
          tray.update({ icon: RED, tooltip: "Swapped", menu: [{ id: "quit", title: "Quit" }, { id: "bare", title: "Bare", checked: false }], menuOnLeftClick: true }),
        ].map(code));
        console.log("swapped", done.join(" "));
      }
      if (e.id === "bare") {
        bare = true;
        console.log("bare", await code(tray.update({ menu: [] })));
      }
      if (e.id === "quit") break;
    } else {
      console.log("event", e.type, e.button, String(e.bounds));
      if (bare && e.button === "middle") break;
    }
  }
  await tray.close();
  console.log("closed", await code(tray.update({ tooltip: "late" })));
}

await main();
