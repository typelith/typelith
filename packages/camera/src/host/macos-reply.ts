import { PlatformError } from "@lapisui/capability-types";

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export const text = (part: Uint8Array): string => utf8.decode(part);

/** What the camera answers (crates/lith-core/src/reply.rs): a byte that is 0, or 1 for an error, then parts, each after its length as a
 * little-endian u64. An error has two, its code and its message. */
function partsOf(reply: Uint8Array): readonly Uint8Array[] {
  const view = new DataView(reply.buffer, reply.byteOffset, reply.byteLength), parts: Uint8Array[] = [];
  for (let at = 1; at < reply.byteLength;) {
    const from = at + 8, to = from + Number(view.getBigUint64(at, true));
    if (to > reply.byteLength) throw new RangeError("a camera reply is cut short");
    parts.push(reply.slice(from, to));
    at = to;
  }
  if (reply[0] === 0) return parts;
  const [code, message] = parts;
  if (reply[0] !== 1 || code === undefined || message === undefined) throw new RangeError("not a camera reply");
  throw PlatformError.fromWire(text(code), text(message));
}

export async function result<T>(reply: Promise<Uint8Array>, read: (parts: readonly Uint8Array[]) => T): Promise<T> {
  try { return read(partsOf(await reply)); }
  catch (e) { throw e instanceof PlatformError ? e : new PlatformError("INTERNAL", e); }
}
export const done = async (reply: Promise<Uint8Array>): Promise<void> => result(reply, () => {});
