// E2E test program for @lapisui/shortcut on Android.
import { PlatformError, registerShortcut } from "@lapisui/shortcut";
import { logLine } from "../../../bindgen-android/test-support/log.js";

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  try {
    let globalErr = "";
    try {
      await registerShortcut("Ctrl+K", () => {}, { scope: "global" });
    } catch (e) {
      globalErr = e instanceof PlatformError ? e.code : String(e);
    }

    let badErr = "";
    try {
      await registerShortcut("Ctrl+Ctrl+K", () => {});
    } catch (e) {
      badErr = e instanceof PlatformError ? e.code : String(e);
    }

    let count = 0;
    let wakeHit: (() => void) | undefined;
    const hitPromise = new Promise<void>(resolve => { wakeHit = resolve; });

    const reg = await registerShortcut("Ctrl+K", () => {
      count++;
      wakeHit?.();
    }, { title: "Quick Find" });

    logLine("registered " + JSON.stringify({ globalErr, badErr, eff: reg.effectiveAccelerator }));

    await hitPromise;
    logLine("triggered " + JSON.stringify({ count }));

    const changes = reg.changes();
    const it = changes[Symbol.asyncIterator]();
    await reg.close();
    const afterDone = await it.next();
    logLine("unregistered " + JSON.stringify({ changesEnded: afterDone.done }));

    // Wait for host to inject a second Ctrl+K and prove handler does NOT fire after close()
    await sleep(2500);
    logLine("after_close " + JSON.stringify({ count }));
    logLine("done");
  } catch (e) {
    logLine("error " + (e instanceof Error ? `${e.name}: ${e.message}` : String(e)));
  }
}

void main();
