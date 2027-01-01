import type * as Contract from "../contract.d.ts";
import type { WindowLifecycle } from "@lapisui/core/window-runtime";
import { PlatformError } from "@lapisui/capability-types";
import { activate, events, mounted, titleBar } from "./lifecycle.js";

export function fail(): never { throw new PlatformError("NOT_IMPLEMENTED"); }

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
  const window = mounted();
  return appWindow(window, after => activate(window, after));
}
currentWindow satisfies typeof Contract.currentWindow;
