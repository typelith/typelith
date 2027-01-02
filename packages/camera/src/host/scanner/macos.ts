import { PlatformError } from "@lapisui/capability-types";
import { pulled } from "@lapisui/capability-types/feed";
import { readStr, type Reader } from "@typelith/bindgen-runtime/bincode-le";
import { MacCamera } from "lith:native:camera";
import type * as Contract from "../../contract.d.ts";
import { MacSession, result } from "../macos.js";
import { barcodeFormat, selectedTypes } from "../macos-values.js";

function barcode(reader: Reader): Contract.Barcode | undefined {
  if (reader.at === reader.bytes.length) return undefined;
  const format = barcodeFormat(readStr(reader));
  if (format === undefined) throw new PlatformError("INTERNAL", "unexpected barcode format");
  return { format, value: readStr(reader) };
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
