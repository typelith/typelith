import type * as Contract from "../contract.d.ts";
import type { WindowLifecycle } from "@lapisui/core/window-runtime";
import { events, fail, mounted, titleBar } from "./lifecycle.js";
export { openWindow, asDesktopWindow } from "./lifecycle.js";

export function appWindow(window: WindowLifecycle, activate: Contract.AppWindow["activate"]): Contract.AppWindow {
  async function close() { window.close(); }
  return {
    close, [Symbol.asyncDispose]: close, activate, ...titleBar(window),
    events: () => events(window),
    onCloseRequested: handler => window.guard(handler),
    async setTitle(title: string) { if (!window.setTitle(title)) fail(); },
    async setCaptureProtection() { return "unsupported"; },
  };
}

export function currentWindow(): Contract.AppWindow {
  return appWindow(mounted(), async () => fail());
}
currentWindow satisfies typeof Contract.currentWindow;
