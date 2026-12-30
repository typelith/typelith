// Android: QR codes in the frames of a LapisCamera session, read by crates/lith-barcode on a thread of LapisScanner; without Google services.
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { createAndroidBinding } from "@typelith/bindgen-android";
import { installScanner } from "lith:native:barcode";
import { LapisScanner, installTransport } from "../../gen/android-scanner.gen.js";
import { JNI_TABLE } from "../../gen/android-scanner.jni.gen.js";
import { sessionId, toError } from "../android.js";

const ensure = createAndroidBinding(JNI_TABLE, installTransport);

export const scan: typeof Contract.scan = async (session, formats) => {
  if (formats && !formats.includes("qr_code")) throw new PlatformError("UNSUPPORTED_OPTION", "only qr_code can be read on Android");
  const id = sessionId(session);
  if (id === 0) throw new PlatformError("INTERNAL", "camera session is closed");
  ensure();
  if (!installScanner()) throw new PlatformError("INTERNAL", "the scanner's natives are missing");
  let closed = false;
  // stop() is by camera session: only the feed whose scan is out may call it
  let scanning = false;
  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    if (scanning) LapisScanner.stop(id);
  }
  return {
    close, [Symbol.asyncDispose]: close,
    async *[Symbol.asyncIterator]() {
      try {
        while (!closed) {
          const value = await new Promise<string | undefined>((resolve, reject) => {
            scanning = true;
            LapisScanner.scan(id, (text, code, message) => {
              scanning = false;
              if (code !== undefined) reject(toError(code, message)); else resolve(text);
            });
          });
          if (value === undefined || closed) return;
          yield { format: "qr_code", value };
        }
      } finally { await close(); }
    },
  };
};
