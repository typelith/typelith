import { webElement } from "../preview.js";
import type * as Contract from "../../contract.d.ts";
import { unsupported, webError, type Feed } from "@lapisui/capability-types";
import { pulled } from "@lapisui/capability-types/feed";

interface Detector {
  detect(element: object): Promise<{ format: string; rawValue: string }[]>;
}

export function scan(session: Contract.CameraSession, options?: { formats?: readonly string[]; signal?: AbortSignal }): Feed<Contract.Barcode> {
  const formats = options?.formats;
  let video: HTMLVideoElement | undefined;
  let detector: Detector | undefined;
  const buffered: Contract.Barcode[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wake: (() => void) | undefined;

  return pulled<Contract.Barcode>(async signal => {
    if (detector === undefined) {
      const { BarcodeDetector } = globalThis as typeof globalThis & {
        BarcodeDetector?: new (opts?: { formats: readonly string[] }) => Detector;
      };
      if (!BarcodeDetector) unsupported();
      video = webElement(session) as HTMLVideoElement;
      try { detector = new BarcodeDetector(formats ? { formats } : undefined); }
      catch (error) { throw webError(error); }
    }
    try {
      while (!signal.aborted && video!.srcObject) {
        if (buffered.length > 0) return { done: false, value: buffered.shift()! };
        for (const code of await detector.detect(video!)) {
          buffered.push({ format: code.format, value: code.rawValue });
        }
        if (buffered.length > 0) return signal.aborted || !video!.srcObject ? { done: true } : { done: false, value: buffered.shift()! };
        await new Promise<void>(resolve => {
          wake = resolve;
          timer = setTimeout(() => { timer = undefined; wake = undefined; resolve(); }, 100);
        });
      }
      return { done: true };
    } catch (error) { throw webError(error); }
  }, () => {
    buffered.length = 0;
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    wake?.();
    wake = undefined;
  }, options?.signal);
}

scan satisfies typeof Contract.scan;
