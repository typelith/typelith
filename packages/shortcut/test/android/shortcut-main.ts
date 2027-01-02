// E2E test program for @lapisui/shortcut on Android.
import { jni } from "lith:ffi";
import { PlatformError, open } from "@lapisui/shortcut";
import { activity } from "@typelith/bindgen-android/context";
import { logLine } from "../../../bindgen-android/test-support/log.js";

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const KeyProbe = jni.find("test.KeyProbe");
const attachProbe = KeyProbe.staticMethod("attach", { arguments: ["android.app.Activity"], return: "void", thread: "main" });
const probeNow = KeyProbe.staticMethod("now", { arguments: [], return: "long" });
const probeSeenA = KeyProbe.staticField("seenA", "boolean");
const probeSawK = KeyProbe.staticField("sawK", "boolean");
const probeSeenAAt = KeyProbe.staticField("seenAAt", "long");
const probeLatencyMs = KeyProbe.staticField("latencyMs", "long");

async function main(): Promise<void> {
  try {
    {
      using act = activity();
      if (act === null) throw new Error("no foreground Activity");
      await attachProbe(act);
    }

    let globalErr = "";
    try {
      await open("Ctrl+K", { scope: "global" });
    } catch (e) {
      globalErr = e instanceof PlatformError ? e.code : String(e);
    }

    let badErr = "";
    try {
      await open("Ctrl+Ctrl+K");
    } catch (e) {
      badErr = e instanceof PlatformError ? e.code : String(e);
    }

    let count = 0;
    let wakeHit: (() => void) | undefined;
    const hitPromise = new Promise<void>(resolve => { wakeHit = resolve; });

    const reg = await open("Ctrl+K", { title: "Quick Find" });
    void (async () => {
      for await (const _ of reg.presses()) {
        count++;
        wakeHit?.();
      }
    })();

    logLine("registered " + JSON.stringify({ globalErr, badErr, eff: reg.accelerator }));

    await hitPromise;
    logLine("triggered " + JSON.stringify({ count }));

    // Spin for 2 s while the test injects KEYCODE_A (non-shortcut) and Ctrl+K (shortcut).
    let wakeBusyHit: (() => void) | undefined;
    const busyHitPromise = new Promise<void>(resolve => { wakeBusyHit = resolve; });
    wakeHit = () => { if (count >= 2) wakeBusyHit?.(); };
    logLine("busy");
    const busyStart = performance.now();
    while (performance.now() - busyStart < 2000) {
      // intentional busy wait
    }
    const busyEndAt = probeNow();
    if (count < 2) await Promise.race([busyHitPromise, sleep(2000)]);
    const seenAAt = probeSeenAAt.get();
    logLine("busy_done " + JSON.stringify({
      seenA: probeSeenA.get(),
      sawK: probeSawK.get(),
      latencyMs: Number(probeLatencyMs.get()),
      duringBusy: seenAAt > 0n && seenAAt < busyEndAt,
      count,
    }));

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
