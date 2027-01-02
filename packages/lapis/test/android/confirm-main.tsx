// E2E program for Lapis Window on Android: every close request is declined, and close() ends the window after a confirmation.
import { View, Window } from "@lapisui/core";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function main(): Promise<void> {
  const win = Window.open(() => <View class="w-full h-full bg-sky-800" />, { clearColor: 0x075985ff });
  await win.opened;
  win.onClose(request => {
    request.preventDefault();
    logLine("asked");
    setTimeout(() => { logLine("confirmed"); win.close(); }, 1000);
  });
  logLine("guarded");
  await win.closed;
  logLine("closed");
}
main().catch((e: unknown) => logLine("error " + String(e)));
