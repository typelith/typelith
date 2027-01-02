import { PlatformError } from "@lapisui/capability-types";
import { pulled } from "@lapisui/capability-types/feed";
import { MacCamera } from "lith:native:camera";
import type * as Contract from "../../contract.d.ts";
import { MacSession } from "../macos.js";
import { result, text } from "../macos-reply.js";
import { barcodeFormat, selectedTypes } from "../macos-values.js";

function barcode([type, value]: readonly Uint8Array[]): Contract.Barcode | undefined {
  if (type === undefined) return undefined;
  const format = barcodeFormat(text(type));
  if (format === undefined || value === undefined) throw new PlatformError("INTERNAL", "unexpected barcode");
  return { format, value: text(value) };
}

export const scan: typeof Contract.scan = (session, options) => {
  const formats = options?.formats;
  let owner: MacSession | undefined;
  let types: string[] | undefined;
  let reading = false;

  return pulled<Contract.Barcode>(async signal => {
    if (owner === undefined) {
      owner = MacSession.from(session);
      types = selectedTypes(owner.camera.formats(), formats);
    }
    if (signal.aborted || owner.closing) return { done: true };
    if (reading || owner.reading) throw new PlatformError("INTERNAL", "scan already in progress");
    reading = true;
    owner.reading = true;
    try {
      const code = await result(MacCamera.read(owner.camera, types!), barcode);
      return (!code || signal.aborted || owner.closing) ? { done: true } : { done: false, value: code };
    } finally {
      reading = false;
      owner.reading = false;
    }
  }, () => {
    // Stop is queued; `pulled` awaits the in-flight read before resolving close().
    if (reading && owner !== undefined) owner.camera.stop();
  }, options?.signal);
};
