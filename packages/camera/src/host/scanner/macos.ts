import { PlatformError } from "@lapisui/capability-types";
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

export const scan: typeof Contract.scan = async (session, formats) => {
  const owner = MacSession.from(session);
  const types = selectedTypes(owner.camera.formats(), formats);
  let closed = false;
  let pending: Promise<Contract.Barcode | undefined> | undefined;
  async function close(): Promise<void> {
    // Stop is queued. A new feed can take over as soon as close resolves.
    if (!closed && pending) owner.camera.stop();
    closed = true;
    await pending;
  }
  return {
    close, [Symbol.asyncDispose]: close,
    async *[Symbol.asyncIterator]() {
      if (pending) throw new PlatformError("INTERNAL", "scan already in progress");
      try {
        while (!closed && !owner.closing) {
          if (owner.reading) throw new PlatformError("INTERNAL", "scan already in progress");
          owner.reading = true;
          let code: Contract.Barcode | undefined;
          try {
            pending = result(MacCamera.read(owner.camera, types), barcode);
            code = await pending;
          } finally {
            owner.reading = false;
            pending = undefined;
          }
          if (!code || closed || owner.closing) return;
          yield code;
        }
      } finally { await close(); }
    },
  };
};
