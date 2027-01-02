// Built for Windows by ../windows.test.mjs and run in the VM's console session with LITH_UI_WINDOW=1:
// opens a real Lapis window, sets its title, toggles protectFromCapture(true/false), and reads back
// GetWindowDisplayAffinity from Win32 + lets PowerShell inspect the same HWND by title.
import { View, Window } from "@lapisui/core";
import { nativeWindow } from "@lapisui/core/window-runtime";
import { DynamicLibrary, fromPointer } from "lith:ffi";
import { argv } from "lith:process";
import { readU32 } from "@typelith/bindgen-windows/win32";

const GetWindowDisplayAffinity = fromPointer(
  new DynamicLibrary("USER32.dll").getSymbol("GetWindowDisplayAffinity"),
  { arguments: ["pointer", "pointer"], return: "int32" } as const,
);

const [title, holdMs] = argv.slice(2);
const win = Window.open(() => View({}), { width: 320, height: 240 });
await win.opened;

const hwnd = nativeWindow(win);
console.log("hwnd " + String(hwnd));
if (title) win.title = title;

const affBuf = new Uint8Array(4);
const on = await win.protectFromCapture(true);
const okOn = GetWindowDisplayAffinity(hwnd, affBuf);
console.log("on " + on + " affinity " + (okOn !== 0 ? String(readU32(affBuf, 0)) : "err"));

if (holdMs && Number(holdMs) > 0) {
  await new Promise<void>(resolve => setTimeout(() => resolve(), Number(holdMs)));
}

const off = await win.protectFromCapture(false);
const okOff = GetWindowDisplayAffinity(hwnd, affBuf);
console.log("off " + off + " affinity " + (okOff !== 0 ? String(readU32(affBuf, 0)) : "err"));

win.close();
await win.closed;
console.log("closed");
