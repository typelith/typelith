import type * as Contract from "../../contract-web.d.ts";
import type { AppWindow } from "../../contract.d.ts";
import { PlatformError, unsupported, webError } from "@lapisui/capability-types";
import { handle } from "../web.js";

export async function openWindow(options: Contract.WindowOptions = {}): Promise<AppWindow> {
  if (!globalThis.window?.open) unsupported();
  if (options.kind !== undefined && options.kind !== "normal") throw new PlatformError("UNSUPPORTED_OPTION");
  const features: string[] = [];
  for (const key of ["width", "height"] as const) {
    const value = options[key];
    if (value === undefined) continue;
    if (!Number.isSafeInteger(value) || value <= 0) throw new PlatformError("UNSUPPORTED_OPTION");
    features.push(key + "=" + value);
  }
  let child: Window | null = null;
  try {
    const route = options.route === undefined ? null : new URL(options.route, window.location.href);
    if (route && (route.origin !== window.location.origin || !["http:", "https:"].includes(route.protocol))) {
      throw new PlatformError("UNSUPPORTED_OPTION");
    }
    child = window.open("about:blank", "_blank", features.join(","));
    if (!child) throw new PlatformError("SYSTEM_POLICY");
    child.opener = null;
    if (route) {
      child.location.replace(route.href);
      // Wait for the new document before assigning the title or binding events.
      const deadline = Date.now() + 30000;
      while (true) {
        if (child.closed) throw new PlatformError("USER_CANCELLED");
        if (child.location.href !== "about:blank" && child.document.readyState !== "loading") break;
        if (Date.now() >= deadline) throw new PlatformError("SYSTEM_POLICY");
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    }
    if (options.title !== undefined) child.document.title = options.title;
    return handle(child, true);
  } catch (error) {
    child?.close();
    throw webError(error);
  }
}

openWindow satisfies typeof Contract.openWindow;
