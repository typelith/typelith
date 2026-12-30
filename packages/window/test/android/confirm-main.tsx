// E2E program for @lapisui/window on Android: every close request is declined, and close() ends the window after a confirmation.
import { View, render } from "@lapisui/core";
import { currentWindow } from "@lapisui/window";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function main(): Promise<void> {
  const app = render(() => <View class="w-full h-full bg-sky-800" />, { clearColor: 0x075985ff });
  const win = currentWindow();
  win.onCloseRequested(request => {
    request.preventDefault();
    logLine("asked");
    setTimeout(() => { logLine("confirmed"); void win.close(); }, 1000);
  });
  logLine("guarded");
  await app.closed;
  logLine("closed");
}
main().catch((e: unknown) => logLine("error " + String(e)));
