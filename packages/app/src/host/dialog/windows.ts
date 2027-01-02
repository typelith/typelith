// Windows (@lapisui/app/dialog): alert and confirm with TaskDialogIndirect, each on a thread of its own (../windows-dialog-thread.ts).
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { Worker } from "lith:worker";
import { executableName } from "@typelith/bindgen-windows/win32";

async function showTaskDialog(kind: "alert" | "confirm", message: string): Promise<boolean> {
  const worker = new Worker(new URL("../windows-dialog-thread.ts", import.meta.url), {
    workerData: { kind, title: executableName(), message },
  });
  const done = Promise.withResolvers<{ ok: boolean; hr: number; accepted: boolean }>();
  worker.on("message", (v: unknown) => {
    done.resolve(v as { ok: boolean; hr: number; accepted: boolean });
  });
  worker.on("error", (err: unknown) => {
    done.reject(err);
  });
  worker.on("exit", () => {
    done.reject(new PlatformError("INTERNAL", new Error("TaskDialogIndirect worker exited without replying")));
  });
  const res = await done.promise;
  if (!res.ok) {
    throw new PlatformError("INTERNAL", new Error("TaskDialogIndirect failed: HRESULT 0x" + (res.hr >>> 0).toString(16)));
  }
  return res.accepted;
}

export const alert: typeof Contract.alert = async (message) => {
  await showTaskDialog("alert", message);
};

export const confirm: typeof Contract.confirm = async (message) => {
  return showTaskDialog("confirm", message);
};
