// Android: QR codes in the frames of a LapisCamera sink, read by crates/lith-barcode on a thread of LapisScanner; without Google services.
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { installScanner } from "lith:native:barcode";
import { LapisScanner, LapisScanner_Callback } from "../../gen/android-scanner.gen.js";
import { scannerHandle, toError } from "../android.js";

export const scan: typeof Contract.scan = async (session, formats) => {
  if (formats && !formats.includes("qr_code")) throw new PlatformError("UNSUPPORTED_OPTION", "only qr_code can be read on Android");
  const handle = scannerHandle(session);
  if (handle.isClosed()) throw new PlatformError("INTERNAL", "camera session is closed");
  if (!installScanner()) throw new PlatformError("INTERNAL", "the scanner's natives are missing");
  let closed = false;
  // stop() is by camera session: only the feed whose scan is out may call it
  let active: LapisScanner | null = null;
  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    const scanner = active;
    active = null;
    if (scanner !== null) {
      scanner.stop();
      scanner.close();
      handle.setScanning(false);
    }
  }
  return {
    close, [Symbol.asyncDispose]: close,
    async *[Symbol.asyncIterator]() {
      try {
        while (!closed) {
          if (handle.isClosed()) throw new PlatformError("INTERNAL", "camera session is closed");
          if (handle.isScanning()) throw new PlatformError("INTERNAL", "a scan is already running");
          const value = await new Promise<string | undefined>((resolve, reject) => {
            const cb = LapisScanner_Callback.implement({
              onResult(text, code, message) {
                const scanner = active;
                active = null;
                if (scanner !== null) {
                  scanner.close();
                  handle.setScanning(false);
                }
                queueMicrotask(() => cb.close());
                if (code !== null) reject(toError(code, message));
                else resolve(text ?? undefined);
              },
            }, 0).ref();
            active = LapisScanner.start(handle.pump, cb);
            handle.setScanning(true);
          });
          if (value === undefined || closed) return;
          yield { format: "qr_code", value };
        }
      } finally { await close(); }
    },
  };
};
