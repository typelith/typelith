import type * as Contract from "../contract.d.ts";
import { PlatformError, unsupported, webError } from "@lapisui/capability-types";

interface Reader extends EventTarget {
  scan(options: { signal: AbortSignal }): Promise<void>;
  write(message: { records: readonly Contract.NdefRecord[] }, options: { signal?: AbortSignal }): Promise<void>;
}
type Reading = Event & {
  serialNumber: string;
  message: { records: (Omit<Contract.NdefRecord, "data"> & { data: DataView | null })[] };
};

function constructorForNfc() {
  return (globalThis as typeof globalThis & { NDEFReader?: new () => Reader }).NDEFReader;
}
export async function available() {
  return typeof constructorForNfc() === "function";
}
export async function open({ technology, signal }: Contract.NfcSessionOptions): Promise<Contract.NfcTag> {
  const Reader = constructorForNfc() ?? unsupported();
  if (technology !== "ndef") throw new PlatformError("UNSUPPORTED_OPTION");
  const scan = new AbortController();
  try {
    signal?.throwIfAborted();
    const reader = new Reader();
    const event = await new Promise<Reading>((resolve, reject) => {
      reader.addEventListener("reading", e => resolve(e as Reading), { signal: scan.signal });
      reader.addEventListener("readingerror", () => reject(new PlatformError("CORRUPT")), { signal: scan.signal });
      signal?.addEventListener("abort", () => reject(new PlatformError("USER_CANCELLED")), { signal: scan.signal });
      reader.scan({ signal: scan.signal }).catch(reject);
    });
    let closed = false;
    async function close() { closed = true; }
    return {
      serialNumber: event.serialNumber, close, [Symbol.asyncDispose]: close,
      async readNdef() {
        if (closed) throw new PlatformError("HARDWARE_UNAVAILABLE");
        return event.message.records.map(({ recordType, mediaType, id, encoding, lang, data }) => ({
          recordType, ...(mediaType && { mediaType }), ...(id && { id }),
          ...(encoding && { encoding }), ...(lang && { lang }),
          data: data ? new Uint8Array(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)) : new Uint8Array(),
        }));
      },
      async transceive() { throw new PlatformError("UNSUPPORTED_OPTION"); },
    };
  } catch (e) { throw webError(e); }
  finally { scan.abort(); }
}
export async function write(records: readonly Contract.NdefRecord[], opts?: { signal?: AbortSignal }) {
  const Reader = constructorForNfc() ?? unsupported();
  try { await new Reader().write({ records }, opts?.signal ? { signal: opts.signal } : {}); }
  catch (e) { throw webError(e); }
}

available satisfies typeof Contract.available;
open satisfies typeof Contract.open;
write satisfies typeof Contract.write;
