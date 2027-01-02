// E2E program for Lapis Window on Android: an application with a surface. The first close request is declined, the second is not.
import { PlatformError, View, Window } from "@lapisui/core";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const win = Window.open(() => <View class="w-full h-full bg-sky-800" />, { clearColor: 0x075985ff });
  await win.opened;

  win.title = "LithWindowTitle";
  const secure = await win.protectFromCapture(true);
  logLine("secure_on " + JSON.stringify({ secure }));
  await sleep(3000);
  logLine("secure_off " + JSON.stringify({ secure: await win.protectFromCapture(false) }));

  let second = "opened";
  try { await Window.open({ title: "Second" }).opened; } catch (e) { second = e instanceof PlatformError ? e.code : String(e); }
  logLine("second_window " + second);

  let asked = 0;
  win.onClose(request => {
    if (++asked === 1) request.preventDefault();
    logLine(`asked ${asked} ${request.defaultPrevented}`);
  });
  logLine("guarded");
  await win.closed;
  logLine("event closed");
  let late = "applied";
  try { win.title = "late"; } catch (e) { late = e instanceof PlatformError ? e.code : String(e); }
  logLine("title after close " + late);
}
main().catch((e: unknown) => logLine("error " + String(e)));
