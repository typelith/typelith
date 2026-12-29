// Built for Windows by ../windows.test.mjs and run in the VM's console session: registers a global hotkey, prints
// "registered", and waits for the PowerShell side to press it (SendInput) or to probe the chord with its own
// RegisterHotKey; then unregisters and prints "closed".
import { registerShortcut, PlatformError } from "@lapisui/shortcut";
import { argv } from "lith:process";

const [accelerator, mode] = argv.slice(2);
try {
  if (mode === "app") {
    const reg = await registerShortcut(accelerator!, () => {});
    const feed = reg.changes();
    const pending = feed[Symbol.asyncIterator]().next();
    await reg.close();
    const ended = (await pending).done;
    console.log("app " + reg.effectiveAccelerator + " " + String(ended));
  } else {
    const pressed = Promise.withResolvers<void>();
    let count = 0;
    const reg = await registerShortcut(accelerator!, () => { count++; pressed.resolve(); }, { scope: "global" });
    console.log("registered " + reg.effectiveAccelerator);
    const timeout = new Promise<string>(resolve => setTimeout(() => resolve("timeout"), Number(mode ?? "15000")));
    const outcome = await Promise.race([pressed.promise.then(() => "pressed"), timeout]);
    console.log(outcome + " " + String(count));
    await reg.close();
    console.log("closed");
  }
} catch (e) {
  console.log("error " + (e instanceof PlatformError ? e.code : String(e)));
}
