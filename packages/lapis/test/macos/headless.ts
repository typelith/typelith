// Stepping mode has a live surface and no platform window. It cannot show a window or request attention.
import { PlatformError, View, type Window } from "@lapisui/core";
import { renderNativeTest } from "@lapisui/core/native-test";
import { activeWindow, windowClosing } from "@lapisui/core/window-runtime";
import { requestWindowClose } from "../../src/window/owner.js";

async function refused(code: string, call: () => unknown): Promise<void> {
  try { await call(); }
  catch (error) {
    if (error instanceof PlatformError && error.code === code) return;
    throw error;
  }
  throw new Error("expected " + code);
}

if (activeWindow() !== undefined) throw new Error("expected no window before mount");
const app = renderNativeTest(() => View({}), { mode: "step", width: 160, height: 100 });
const win = activeWindow<Window>()!;
const closing = windowClosing(win)!;
if (closing.aborted) throw new Error("already closed");

await refused("NOT_IMPLEMENTED", () => { win.title = "会话"; });
await refused("UNSUPPORTED_OS", () => win.activate());
await refused("UNSUPPORTED_OS", () => win.activate({}));
await refused("UNSUPPORTED_OS", () => win.beginMove());
await refused("UNSUPPORTED_OS", () => win.showMenu());
await refused("UNSUPPORTED_OS", () => win.protectFromCapture(true));
await refused("UNSUPPORTED_OS", () => win.protectFromCapture(false));
await refused("NOT_IMPLEMENTED", () => win.setState("fullscreen"));
await refused("NOT_IMPLEMENTED", () => win.resize(200, 150));

let vetoed = 0;
const off = win.onClose(request => request.preventDefault());
const prevented = requestWindowClose(win, () => { vetoed++; });
if (!prevented || vetoed !== 1 || app.stopped) {
  throw new Error("close request was not vetoed");
}
off();
win.close();
win.close();
await win.closed;
if (!closing.aborted || !app.stopped) throw new Error("the surface is still running");
if (activeWindow() !== undefined) throw new Error("expected no active window after close");
await refused("SYSTEM_POLICY", () => { win.title = "late"; });
await refused("SYSTEM_POLICY", () => win.activate());
console.log("window closed");
