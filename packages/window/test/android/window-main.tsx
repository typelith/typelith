// E2E program for @lapisui/window on Android: an application with a surface. The first close request is declined, the second is not.
import { View, render } from "@lapisui/core";
import { PlatformError, asDesktopWindow, currentWindow, openWindow } from "@lapisui/window";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const app = render(() => <View class="w-full h-full bg-sky-800" />, { clearColor: 0x075985ff });
  const win = currentWindow();
  const events = win.events();
  void (async () => { for await (const event of events) logLine("event " + event.type); logLine("events ended"); })();

  await win.setTitle("LithWindowTitle");
  const secure = await win.setCaptureProtection(true);
  logLine("secure_on " + JSON.stringify({ desktop: asDesktopWindow(win), secure }));
  await sleep(3000);
  logLine("secure_off " + JSON.stringify({ secure: await win.setCaptureProtection(false) }));
  let second = "opened";
  try { await openWindow({ title: "Second" }); } catch (e) { second = e instanceof PlatformError ? e.code : String(e); }
  logLine("second_window " + second);

  let asked = 0;
  win.onCloseRequested(request => {
    if (++asked === 1) request.preventDefault();
    logLine(`asked ${asked} ${request.defaultPrevented}`);
  });
  logLine("guarded");
  await app.closed;
  let late = "applied";
  try { await win.setTitle("late"); } catch (e) { late = e instanceof PlatformError ? e.code : String(e); }
  logLine("title after close " + late);
}
main().catch((e: unknown) => logLine("error " + String(e)));
