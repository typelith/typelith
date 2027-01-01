import { webElement } from "../preview.js";
import type * as Contract from "../../contract.d.ts";
import { PlatformError, unsupported, webError, type Feed } from "@lapisui/capability-types";

interface Detector {
  detect(element: object): Promise<{ format: string; rawValue: string }[]>;
}

export async function scan(session: Contract.CameraSession, formats?: readonly string[]): Promise<Feed<Contract.Barcode>> {
  const { BarcodeDetector } = globalThis as typeof globalThis & {
    BarcodeDetector?: new (options?: { formats: readonly string[] }) => Detector;
  };
  if (!BarcodeDetector) unsupported();
  const video = webElement(session) as HTMLVideoElement;
  let detector: Detector;
  try { detector = new BarcodeDetector(formats ? { formats } : undefined); }
  catch (error) { throw webError(error); }
  let closed = false;
  async function close() { closed = true; }
  return {
    close, [Symbol.asyncDispose]: close,
    async *[Symbol.asyncIterator]() {
      try {
        while (!closed && video.srcObject) {
          for (const code of await detector.detect(video)) {
            if (closed || !video.srcObject) return;
            yield { format: code.format, value: code.rawValue };
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      } catch (error) { throw webError(error); }
      finally { await close(); }
    },
  };
}

scan satisfies typeof Contract.scan;
