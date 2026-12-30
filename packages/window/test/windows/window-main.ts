// Built for Windows by ../windows.test.mjs and run in the VM's console session with LITH_UI_WINDOW=1:
// opens a real Lapis window, sets its title, toggles setCaptureProtection(true/false), and reads back
// GetWindowDisplayAffinity from Win32 + lets PowerShell inspect the same HWND by title.
import { View, render } from "@lapisui/core";
import { currentLifecycle } from "@lapisui/core/window-runtime";
import { currentWindow } from "@lapisui/window";
import { argv } from "lith:process";
import { readU32 } from "@typelith/bindgen-windows/win32";
import { GetWindowDisplayAffinity } from "../../src/gen/windows.gen.js";

const [title, holdMs] = argv.slice(2);
const app = render(() => View({}), { width: 320, height: 240 });
await app.nextFrame();

const win = currentWindow();
const hwnd = currentLifecycle()!.nativeWindow();
console.log("hwnd " + String(hwnd));
if (title) await win.setTitle(title);

const affBuf = new Uint8Array(4);
const on = await win.setCaptureProtection(true);
const okOn = GetWindowDisplayAffinity(hwnd, affBuf);
console.log("on " + on + " affinity " + (okOn !== 0 ? String(readU32(affBuf, 0)) : "err"));

if (holdMs && Number(holdMs) > 0) {
  await new Promise<void>(resolve => setTimeout(() => resolve(), Number(holdMs)));
}

const off = await win.setCaptureProtection(false);
const okOff = GetWindowDisplayAffinity(hwnd, affBuf);
console.log("off " + off + " affinity " + (okOff !== 0 ? String(readU32(affBuf, 0)) : "err"));

await win.close();
console.log("closed");
