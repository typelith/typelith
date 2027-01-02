// Android: QR codes in the frames of a LapisCamera sink, read by crates/lith-barcode on a thread of LapisScanner; without Google services.
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { pulled } from "@lapisui/capability-types/feed";
import { installScanner } from "lith:native:barcode";
import { LapisScanner, LapisScanner_Callback } from "../../gen/android-scanner.gen.js";
import { scannerHandle, toError, type CameraScannerHandle } from "../android.js";

export const scan: typeof Contract.scan = (session, options) => {
  const formats = options?.formats;
  let handle: CameraScannerHandle | null = null;
  let initialized = false;
  // stop() is by camera session: only the feed whose scan is out may call it
  let active: LapisScanner | null = null;
  let cancelRead: (() => void) | null = null;

  return pulled<Contract.Barcode>(async signal => {
    if (!initialized) {
      if (formats && !formats.includes("qr_code")) throw new PlatformError("UNSUPPORTED_OPTION", "only qr_code can be read on Android");
      handle = scannerHandle(session);
      if (handle.isClosed()) throw new PlatformError("INTERNAL", "camera session is closed");
      if (!installScanner()) throw new PlatformError("INTERNAL", "the scanner's natives are missing");
      initialized = true;
    }
    if (signal.aborted) return { done: true };
    if (handle!.isClosed()) throw new PlatformError("INTERNAL", "camera session is closed");
    if (handle!.isScanning()) throw new PlatformError("INTERNAL", "a scan is already running");
    const value = await new Promise<string | undefined>((resolve, reject) => {
      let settled = false;
      const done = (err: unknown, text?: string) => {
        if (settled) return;
        settled = true;
        cancelRead = null;
        if (err !== null) reject(err);
        else resolve(text);
      };
      cancelRead = () => done(null, undefined);
      const cb = LapisScanner_Callback.implement({
        onResult(text, code, message) {
          const scanner = active;
          active = null;
          if (scanner !== null) {
            scanner.close();
            handle!.setScanning(false);
          }
          queueMicrotask(() => cb.close());
          if (code !== null) done(toError(code, message));
          else done(null, text ?? undefined);
        },
      }, 0).ref();
      active = LapisScanner.start(handle!.pump, cb);
      handle!.setScanning(true);
    });
    if (value === undefined || signal.aborted) return { done: true };
    return { done: false, value: { format: "qr_code", value } };
  }, () => {
    const scanner = active;
    active = null;
    if (scanner !== null) {
      scanner.stop();
      scanner.close();
      handle?.setScanning(false);
    }
    cancelRead?.();
  }, options?.signal);
};
