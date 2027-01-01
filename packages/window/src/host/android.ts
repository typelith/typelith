// Android (@lapisui/window): the Lapis surface lifecycle (@lapisui/core/window-runtime) owns closing, as on every native platform: Back asks
// the guards, and a closed window finishes the Activity. LapisWindow (crates/lapis-host/android) adds the title, FLAG_SECURE and
// focus / blur / resize. An application has one window: openWindow is NOT_IMPLEMENTED until a second Activity can show a surface.
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { queuedFeed } from "@lapisui/capability-types/feed";
import { androidApplication, createAndroidBinding } from "@typelith/bindgen-android";
import type { WindowLifecycle } from "@lapisui/core/window-runtime";
import { JNI_TABLE } from "../gen/android.jni.gen.js";
import { LapisContext, LapisWindow, installTransport } from "../gen/android.gen.js";
import { mounted, titleBar } from "./lifecycle.js";

const ensureTransport = androidApplication(createAndroidBinding(JNI_TABLE, installTransport), () => LapisContext.application());

const pushers = new Set<(event: Contract.WindowEvent) => void>();
let listening = false;
function listen(): void {
  if (listening) return;
  listening = true;
  LapisWindow.addEventListener(kind => {
    if (kind !== "focus" && kind !== "blur" && kind !== "resize") return;
    for (const push of [...pushers]) push({ type: kind });
  });
}

function events(window: WindowLifecycle): Feed<Contract.WindowEvent> {
  const push = (event: Contract.WindowEvent): void => feed.push(event);
  let unobserve = (): void => {};
  const stop = (): void => { pushers.delete(push); unobserve(); };
  const feed = queuedFeed<Contract.WindowEvent>(stop);
  listen();
  pushers.add(push);
  unobserve = window.observe(event => {
    // Reported by LapisWindow above: the shared session compares frames, and an application in the background draws none.
    if (event.type === "focus" || event.type === "blur" || event.type === "resize") return;
    push(event);
    if (event.type !== "closed") return;
    stop();
    feed.end();
  });
  return feed;
}

export function currentWindow(): Contract.AppWindow {
  const window = mounted();
  ensureTransport();
  const open = (): void => {
    if (!window.mounted) throw new PlatformError("SYSTEM_POLICY", "window is closed");
  };
  const close = async (): Promise<void> => window.close();
  return {
    close, [Symbol.asyncDispose]: close, ...titleBar(window),
    events: () => events(window),
    onCloseRequested: handler => window.guard(handler),
    async setTitle(title) {
      open();
      if (!LapisWindow.setTitle(title)) throw new PlatformError("INTERNAL", "Android did not apply the window title");
    },
    async activate() { throw new PlatformError("UNSUPPORTED_OS", "Android lets only the user open an application"); },
    async setCaptureProtection(enabled) {
      open();
      if (!LapisWindow.setCaptureProtection(enabled)) throw new PlatformError("INTERNAL", "Android did not apply the capture protection");
      return "enforced";
    },
  };
}
currentWindow satisfies typeof Contract.currentWindow;

export async function openWindow(): Promise<never> {
  throw new PlatformError("NOT_IMPLEMENTED", "a second window");
}
openWindow satisfies typeof Contract.openWindow;

export const asDesktopWindow: typeof Contract.asDesktopWindow = () => null;
