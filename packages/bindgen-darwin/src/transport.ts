import { TableBridgeTransport, type NativeDispatcher } from "@typelith/bindgen-runtime/bridge";
import type { CallbackMode, Invoke, Reply } from "@typelith/bindgen-runtime/transport";

/** What the transport needs of the dispatcher (`lith:native:swift` in a program; a loopback in the tests). */
export interface SwiftDispatcher extends NativeDispatcher {
  /** The calling thread's tag. */
  tag(): number;
}

const none: readonly Uint8Array[] = [];

/** u32 attachment count, u64 length + bytes each, then the body (lith-core swift.rs takes it apart). */
export function frame(body: Uint8Array, attachments: readonly Uint8Array[]): Uint8Array {
  let size = 4 + body.length;
  for (const a of attachments) size += 8 + a.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, attachments.length, true);
  let at = 4;
  for (const a of attachments) {
    view.setBigUint64(at, BigInt(a.length), true);
    out.set(a, at + 8);
    at += 8 + a.length;
  }
  out.set(body, at);
  return out;
}

export function unframe(bytes: Uint8Array): Reply {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const attachments: Uint8Array[] = [];
  let at = 4;
  for (let i = view.getUint32(0, true); i > 0; i--) {
    const n = Number(view.getBigUint64(at, true));
    attachments.push(bytes.subarray(at + 8, at + 8 + n));
    at += 8 + n;
  }
  return { bytes: bytes.subarray(at), attachments };
}

/** The bridge every `lith bindgen` platform shares, with Swift's two differences: `Data` crosses as attachments, and a
 * callback id names the thread that listens, because Swift calls back from any thread. A table is a module name. */
export class SwiftTransport extends TableBridgeTransport<string> {
  private readonly swift: SwiftDispatcher;

  constructor(native: SwiftDispatcher, modules: readonly string[]) {
    super(native, modules, m => m, "apple transport: Swift");
    this.swift = native;
  }
  override call(method: string, request: Uint8Array, attachments: readonly Uint8Array[]): Reply {
    return unframe(super.call(method, frame(request, attachments), none).bytes);
  }
  override async callAsync(method: string, request: Uint8Array, attachments: readonly Uint8Array[], main: boolean): Promise<Reply> {
    return unframe((await super.callAsync(method, frame(request, attachments), none, main)).bytes);
  }
  override async execBatch(program: Uint8Array, attachments: readonly Uint8Array[], main: boolean): Promise<Reply> {
    return unframe((await super.execBatch(frame(program, attachments), none, main)).bytes);
  }
  override callback(mode: CallbackMode, invoke: Invoke): bigint {
    const id = super.callback(mode, (bytes): Reply | Promise<Reply> => {
      const args = unframe(bytes);
      return invoke(args.bytes, args.attachments);
    });
    return (BigInt(this.swift.tag()) << 32n) | id;
  }
}
