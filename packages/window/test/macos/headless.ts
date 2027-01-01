// Stepping mode has a live surface and no platform window. It cannot show a window or request attention.
import { View } from "@lapisui/core";
import { renderNativeTest } from "@lapisui/core/native-test";
import { currentLifecycle } from "@lapisui/core/window-runtime";
import { currentWindow, PlatformError } from "@lapisui/window";
import { openWindow } from "@lapisui/window/web";

async function refused(code: string, call: () => unknown): Promise<void> {
  try { await call(); }
  catch (error) {
    if (error instanceof PlatformError && error.code === code) return;
    throw error;
  }
  throw new Error("expected " + code);
}

await refused("SYSTEM_POLICY", currentWindow);
await refused("UNSUPPORTED_OS", () => openWindow());
const app = renderNativeTest(() => View({}), { mode: "step", width: 160, height: 100 });
const win = currentWindow();
const owner = currentLifecycle()!;
const closing = owner.closing;
if (closing.aborted) throw new Error("already closed");

await refused("NOT_IMPLEMENTED", () => win.setTitle("会话"));
await refused("UNSUPPORTED_OS", () => win.activate());
await refused("UNSUPPORTED_OS", () => win.activate({}));
await refused("UNSUPPORTED_OS", () => win.setTitleBar("system"));
await refused("UNSUPPORTED_OS", () => win.setTitleBar("app"));
await refused("UNSUPPORTED_OS", () => win.beginMove());
await refused("UNSUPPORTED_OS", () => win.minimize());
await refused("UNSUPPORTED_OS", () => win.toggleMaximize());
await refused("UNSUPPORTED_OS", () => win.showMenu());
if (await win.setCaptureProtection(true) !== "unsupported" || await win.setCaptureProtection(false) !== "unsupported") {
  throw new Error("unexpected capture protection");
}

const feed = win.events();
const events = feed[Symbol.asyncIterator]();
let vetoed = 0;
const off = win.onCloseRequested(request => request.preventDefault());
owner.request(() => { vetoed++; });
const first = await events.next();
if (first.done || first.value.type !== "close-requested" || !first.value.defaultPrevented || vetoed !== 1 || app.stopped) {
  throw new Error("close request was not vetoed");
}
off();
const pending = events.next();
await win.close();
await win.close();
await win[Symbol.asyncDispose]();
const last = await pending;
if (last.done || last.value.type !== "closed" || !(await events.next()).done) throw new Error("expected one final close");
if (!closing.aborted || !app.stopped) throw new Error("the surface is still running");
await feed.close();
await feed[Symbol.asyncDispose]();
await refused("SYSTEM_POLICY", currentWindow);
await refused("NOT_IMPLEMENTED", () => win.setTitle("late"));
await refused("UNSUPPORTED_OS", () => win.activate());
console.log("window closed");
