export type { CallbackMode, Invoke, Reply } from "./transport.js";
import type { CallbackMode, Invoke, Reply } from "./transport.js";
import { Reader, readStr, readU8 } from "@typelith/bindgen-runtime/bincode-le";

/** One event-handler call the dispatcher reports (`dropped`: the platform released the delegate, `args` is empty). */
export interface NativeCallbackEvent {
  readonly id: bigint;
  readonly args: Uint8Array;
  readonly dropped: boolean;
}

/** What the transport needs of the dispatcher (JNI / WinRT in a program; a loopback in the tests). */
export interface NativeDispatcher {
  load(table: string): void;
  call(method: string, request: Uint8Array): Uint8Array;
  callAsync(method: string, request: Uint8Array, main: boolean): Promise<Uint8Array>;
  batch(program: Uint8Array, main: boolean): Promise<Uint8Array>;
  release(handle: bigint, main: boolean): void;
  /** Starts reporting event-handler calls; the returned close stops it (an open listener keeps the program alive). */
  listen(deliver: (event: NativeCallbackEvent) => void): { close(): void };
}

export const noAttachments: readonly Uint8Array[] = [];
export const reply = (bytes: Uint8Array): Reply => ({ bytes, attachments: noAttachments });

/** A reply envelope u8 1 + str code + str message (Bincode-LE: u64 byte count + UTF-8). */
export function errorReply(code: string, message: string): Uint8Array {
  const enc = new TextEncoder();
  const c = enc.encode(code);
  const m = enc.encode(message);
  const out = new Uint8Array(1 + 8 + c.length + 8 + m.length);
  const view = new DataView(out.buffer);
  out[0] = 1;
  view.setBigUint64(1, BigInt(c.length), true);
  out.set(c, 9);
  view.setBigUint64(9 + c.length, BigInt(m.length), true);
  out.set(m, 17 + c.length);
  return out;
}

/** The code and message of an error envelope, undefined for a result. */
function errorOf(bytes: Uint8Array): string | undefined {
  const r = new Reader(bytes);
  if (readU8(r) !== 1) return undefined;
  const error = readStr(r) + ": " + readStr(r);
  r.end();
  return error;
}

/** Calls an event handler. The platform takes no answer to an event, so a failure is reported here: generated handlers pack what
 * the program's function threw, or rejected with, into the reply. */
export function deliverEvent(label: string, invoke: Invoke, args: Uint8Array): void {
  const failed = (x: unknown): void => { console.error(label + " callback failed:", x); };
  const read = (r: Reply): void => {
    const e = errorOf(r.bytes);
    if (e !== undefined) failed(e);
  };
  try {
    const r = invoke(args, noAttachments);
    if (r instanceof Promise) r.then(read).catch(failed);
    else read(r);
  } catch (x) { failed(x); }
}

/** IDs are never recycled, even across listener restarts. D-Bus transfers ownership to a match,
 * while JNI / WinRT keep the registration until a native drop. */
export class CallbackRegistry {
  private readonly handlers = new Map<bigint, Invoke>();
  private next = 1n;

  add(invoke: Invoke): bigint {
    const id = this.next++;
    this.handlers.set(id, invoke);
    return id;
  }
  get size(): number { return this.handlers.size; }
  get(id: bigint): Invoke | undefined { return this.handlers.get(id); }
  take(id: bigint): Invoke | undefined {
    const invoke = this.get(id);
    this.handlers.delete(id);
    return invoke;
  }
  clear(): void { this.handlers.clear(); }
}

class SharedNativeListener {
  private readonly native: NativeDispatcher;
  private readonly entries = new Map<bigint, { readonly owner: TableBridgeTransport<unknown>; readonly label: string; readonly invoke: Invoke }>();
  private listener: { close(): void } | null = null;
  private next = 1n;

  constructor(native: NativeDispatcher) { this.native = native; }
  countOf(owner: TableBridgeTransport<unknown>): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.owner === owner) n++;
    return n;
  }
  add(owner: TableBridgeTransport<unknown>, label: string, invoke: Invoke): bigint {
    if (this.listener === null) this.listener = this.native.listen(e => this.deliver(e));
    const id = this.next++;
    this.entries.set(id, { owner, label, invoke });
    return id;
  }
  private deliver(e: NativeCallbackEvent): void {
    if (e.dropped) {
      if (e.id === 0n) this.entries.clear();
      else this.entries.delete(e.id);
      if (this.entries.size === 0 && this.listener !== null) { this.listener.close(); this.listener = null; }
      return;
    }
    const entry = this.entries.get(e.id);
    if (entry !== undefined) deliverEvent(entry.label, entry.invoke, e.args);
  }
}

const sharedListeners = new WeakMap<NativeDispatcher, SharedNativeListener>();
function listenerFor(native: NativeDispatcher): SharedNativeListener {
  let shared = sharedListeners.get(native);
  if (shared === undefined) sharedListeners.set(native, shared = new SharedNativeListener(native));
  return shared;
}

/** One native sink per isolate's NativeDispatcher, multiplexed across every TableBridgeTransport over that native handle. */
export class TableBridgeTransport<T> {
  private readonly native: NativeDispatcher;
  private readonly encode: (table: T) => string;
  private readonly label: string;
  private readonly shared: SharedNativeListener;

  constructor(native: NativeDispatcher, tables: readonly T[], encode: (table: T) => string, label: string) {
    this.native = native;
    this.encode = encode;
    this.label = label;
    this.shared = listenerFor(native);
    this.addTables(tables);
  }
  addTables(tables: readonly T[]): void {
    for (const t of tables) this.native.load(this.encode(t));
  }
  private unsupported(): Reply {
    return reply(errorReply("UNSUPPORTED_OPTION", this.label + " calls carry no attachments"));
  }
  call(method: string, request: Uint8Array, attachments: readonly Uint8Array[]): Reply {
    return attachments.length ? this.unsupported() : reply(this.native.call(method, request));
  }
  async callAsync(method: string, request: Uint8Array, attachments: readonly Uint8Array[], main: boolean): Promise<Reply> {
    return attachments.length ? this.unsupported() : reply(await this.native.callAsync(method, request, main));
  }
  async execBatch(program: Uint8Array, attachments: readonly Uint8Array[], main: boolean): Promise<Reply> {
    return attachments.length ? this.unsupported() : reply(await this.native.batch(program, main));
  }
  async release(handle: bigint, main: boolean): Promise<void> { this.native.release(handle, main); }
  get liveCallbacks(): number { return this.shared.countOf(this as TableBridgeTransport<unknown>); }

  callback(_mode: CallbackMode, invoke: Invoke): bigint {
    return this.shared.add(this as TableBridgeTransport<unknown>, this.label, invoke);
  }
}
