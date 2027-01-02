// Windows (@lapisui/app/dialog): native alert/confirm via TaskDialogIndirect with dynamic ComCtl32 v6 activation context.
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { unlinkSync, writeFileSync } from "lith:fs";
import { Worker } from "lith:worker";
import { NativeBlock, executableName, fromWide, readPointer, wide, writePointer, writeU32 } from "@typelith/bindgen-windows/win32";
import {
  ACTCTXW, ActivateActCtx, CreateActCtxW, DeactivateActCtx, GetTempPathW, ReleaseActCtx,
} from "../../gen/windows.gen.js";

const INVALID_HANDLE_VALUE = (1n << 64n) - 1n;

const COMCTL6_MANIFEST = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
    </dependentAssembly>
  </dependency>
</assembly>`;

function tempDir(): string {
  const buf = new Uint8Array(32768 * 2);
  const len = GetTempPathW(32768, buf);
  return len > 0 ? fromWide(buf, len) : "C:\\Windows\\Temp\\";
}

/** Dialogs take turns: each activates a context on this thread and leaves it after an await, and only the last one activated may leave. */
let dialogs: Promise<unknown> = Promise.resolve();
function runTaskDialog(kind: "alert" | "confirm", message: string): Promise<boolean> {
  const shown = dialogs.then(() => showTaskDialog(kind, message));
  dialogs = shown.catch(() => {});
  return shown;
}

async function showTaskDialog(kind: "alert" | "confirm", message: string): Promise<boolean> {
  const manifestPath = tempDir().replace(/\\+$/, "") + "\\lith-comctl6-" + String(Date.now()) + "-" + String(Math.floor(Math.random() * 1e6)) + ".manifest";
  writeFileSync(manifestPath, COMCTL6_MANIFEST);
  const pathBlock = NativeBlock.of(wide(manifestPath));
  const act = new Uint8Array(ACTCTXW.size);
  writeU32(act, ACTCTXW.fields.cbSize.offset, ACTCTXW.size);
  writePointer(act, ACTCTXW.fields.lpSource.offset, pathBlock.address);
  const hActCtx = CreateActCtxW(act);
  pathBlock.free();
  const cookieOut = new Uint8Array(8);
  const activated = hActCtx !== 0n && hActCtx !== INVALID_HANDLE_VALUE && ActivateActCtx(hActCtx, cookieOut) !== 0;
  try {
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
  } finally {
    if (activated) DeactivateActCtx(0, readPointer(cookieOut, 0));
    if (hActCtx !== 0n && hActCtx !== INVALID_HANDLE_VALUE) ReleaseActCtx(hActCtx);
    try { unlinkSync(manifestPath); } catch { /* best-effort temp cleanup */ }
  }
}

export const alert: typeof Contract.alert = async (message) => {
  await runTaskDialog("alert", message);
};

export const confirm: typeof Contract.confirm = async (message) => {
  return runTaskDialog("confirm", message);
};
