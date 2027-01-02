// Worker for perms-main.ts: asks for its assigned runtime permission when told.
import { parentPort, workerData } from "lith:worker";
import { ensurePermissions } from "@typelith/bindgen-android/context";

const { perm } = workerData as { name: string; perm: string };

parentPort!.on("message", async (msg: unknown) => {
  if (msg === "stop") {
    parentPort!.close();
    return;
  }
  if (msg === "ask") {
    try {
      await ensurePermissions([perm], "test " + perm);
      parentPort!.postMessage("done:ok");
    } catch (e) {
      const code = (e as { code?: string })?.code ?? "";
      parentPort!.postMessage("done:" + (e instanceof Error ? `${e.name}:${code}:${e.message}` : String(e)));
    }
  }
});

parentPort!.postMessage("ready");
