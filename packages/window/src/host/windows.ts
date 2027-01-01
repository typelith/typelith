// Windows (@lapisui/window): wraps the active Lapis surface lifecycle (@lapisui/core/window-runtime) and binds Win32
// SetWindowDisplayAffinity / SetWindowTextW via ../gen/windows.gen.ts (`lith bindgen winmd` of Windows.Win32.winmd,
// roots in ../../bindgen/windows/win32.roots).
// - setCaptureProtection: calls SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE | WDA_NONE) on the Lapis HWND;
//   falls back to WDA_MONITOR ("limited") if WDA_EXCLUDEFROMCAPTURE fails on pre-2004 Windows, or "unsupported" when
//   headless (no HWND).
// - setTitle: SetWindowTextW(hwnd, title).
// - activate: lapis-host restores the window and calls SetForegroundWindow, which Windows refuses while the user works in another
//   application that did not pass the right on; then, and without a user action, the task bar button flashes (FlashWindowEx).
// - openWindow: NOT_IMPLEMENTED, asDesktopWindow: null (multi-window orchestration is separate).
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { wide } from "@typelith/bindgen-windows/win32";
import { SetWindowDisplayAffinity, SetWindowTextW, WINDOW_DISPLAY_AFFINITY } from "../gen/windows.gen.js";
import { activate, events, mounted, titleBar } from "./lifecycle.js";
export { openWindow, asDesktopWindow } from "./lifecycle.js";

export function currentWindow(): Contract.AppWindow {
  const window = mounted();
  async function close() { window?.close(); }
  return {
    close, [Symbol.asyncDispose]: close, ...titleBar(window),
    events: () => events(window),
    onCloseRequested: handler => window.guard(handler),
    activate: after => activate(window, after),
    async setTitle(title: string) {
      const hwnd = window.nativeWindow();
      if (hwnd === 0n) throw new PlatformError("UNSUPPORTED_OS", new Error("active Lapis surface has no native HWND"));
      if (SetWindowTextW(hwnd, wide(title)) === 0) throw new PlatformError("INTERNAL", new Error("SetWindowTextW failed"));
    },
    async setCaptureProtection(enabled: boolean): Promise<"enforced" | "limited" | "unsupported"> {
      const hwnd = window.nativeWindow();
      if (hwnd === 0n) return "unsupported";
      if (!enabled) {
        return SetWindowDisplayAffinity(hwnd, WINDOW_DISPLAY_AFFINITY.WDA_NONE) !== 0 ? "enforced" : "unsupported";
      }
      if (SetWindowDisplayAffinity(hwnd, WINDOW_DISPLAY_AFFINITY.WDA_EXCLUDEFROMCAPTURE) !== 0) return "enforced";
      if (SetWindowDisplayAffinity(hwnd, WINDOW_DISPLAY_AFFINITY.WDA_MONITOR) !== 0) return "limited";
      return "unsupported";
    },
  };
}
currentWindow satisfies typeof Contract.currentWindow;
