// Worker for main.ts: accesses the private temporary keychain from a second thread to verify objc_sync serialization.
import { parentPort, workerData } from "lith:worker";
import { PlatformError } from "@lapisui/keychain";
import { passwords } from "../../src/host/macos.js";
import { existing } from "./temporary.js";

const { path, shared } = workerData as { path: string; shared: SharedArrayBuffer };
const view = new Int32Array(shared);

await existing(path, async ref => {
  Atomics.store(view, 0, 1);
  Atomics.notify(view, 0);
  let outcome = "ok";
  try {
    await passwords(ref).getPassword("a", { interaction: "deny" });
  } catch (error) {
    outcome = error instanceof PlatformError ? error.code : String(error);
  }
  Atomics.store(view, 1, 1);
  Atomics.notify(view, 1);
  parentPort!.postMessage(outcome);
  parentPort!.close();
});
