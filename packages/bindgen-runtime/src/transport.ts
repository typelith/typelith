// SPDX-License-Identifier: MIT
// The native seam of `lith bindgen` modules: @typelith/bindgen-runtime/transport, also copied next to generated `.gen.ts` modules with
// bincode-le.ts (driver bindgen command; this file imports nothing so it can be copied as is). A platform backend
// (the Swift @_cdecl thunks, JNI, COM / WinRT, D-Bus) implements `Transport` once; generated code never calls the
// platform directly. Every request and reply is one Bincode-LE buffer plus its attachment table. A reply envelope is
// u8 0 + the result, or u8 1 + str code + str message (a PlatformError). Method ids are "<module>:<Class>.<method>" /
// "<module>:<function>" strings: content-addressed, so a re-generated module never shifts another method's id.
/** Structural contracts shared across independently generated modules. */
export interface Lease extends AsyncDisposable {
  close(): Promise<void>;
}
export type Feed<T> = AsyncIterable<T> & Lease;
export interface Source {
  readonly name: string;
  readonly mimeType: string;
  readonly size: number | null;
  readonly replay: "once" | "reopen";
  openStream(opts?: { signal?: AbortSignal }): Promise<ReadableStream<Uint8Array>>;
}

export interface Reply {
  readonly bytes: Uint8Array;
  readonly attachments: readonly Uint8Array[];
}
export type CallbackMode = "async" | "capture-before-return" | "native-sync" | "deferred";
/** A registered callback as the native side calls it: Bincode-LE arguments in, a reply envelope out. */
export type Invoke = (bytes: Uint8Array, attachments: readonly Uint8Array[]) => Reply | Promise<Reply>;

export interface Transport {
  /** A synchronous call on the calling thread (a thread-agnostic, synchronous native method). */
  call(method: string, request: Uint8Array, attachments: readonly Uint8Array[]): Reply;
  /** A call completed later: on the platform main thread / STA when `main`, else wherever the native side runs it. */
  callAsync(method: string, request: Uint8Array, attachments: readonly Uint8Array[], main: boolean): Promise<Reply>;
  /**
   * An execBatch program: `u8 1` + str method + arguments, per operation, then `u8 0`; one native transition (and one main
   * thread hop when `main`) for the whole program. A handle argument is u8 0 + u64 handle, or u8 1 + u32 index of an
   * earlier operation of the same program whose result it is. The reply envelope carries every result in order; on an
   * error no result is delivered.
   */
  execBatch(program: Uint8Array, attachments: readonly Uint8Array[], main: boolean): Promise<Reply>;
  /**
   * Registers a callback; the u64 id the native side calls it by. The native side owns its lifetime (it drops the id when
   * the platform releases the block / delegate / listener). `mode`: "async" may answer with a Promise;
   * "capture-before-return" / "native-sync" / "deferred" are answered before the native callback returns.
   */
  callback(mode: CallbackMode, invoke: Invoke): bigint;
  /**
   * Closes a retained handle: a later call naming it fails; a call already issued keeps the native object until it is answered,
   * and the object is dropped after the last of them (on the main thread / STA when `main`).
   */
  release(handle: bigint, main: boolean): Promise<void>;
}

export type PlatformErrorCode = "NOT_IMPLEMENTED" | "UNSUPPORTED_OS" | "UNSUPPORTED_OPTION" | "PERMISSION_DENIED" | "PERMISSION_RESTRICTED" |
  "USER_CANCELLED" | "BUNDLE_REQUIRED" | "HARDWARE_UNAVAILABLE" | "ON_DEVICE_UNAVAILABLE" | "LOCKED" | "KEY_INVALIDATED" | "CORRUPT" |
  "TOO_LARGE" | "TIMED_OUT" | "SYSTEM_POLICY" | "INTERNAL";
const CODES: readonly string[] = ["NOT_IMPLEMENTED", "UNSUPPORTED_OS", "UNSUPPORTED_OPTION", "PERMISSION_DENIED", "PERMISSION_RESTRICTED",
  "USER_CANCELLED", "BUNDLE_REQUIRED", "HARDWARE_UNAVAILABLE", "ON_DEVICE_UNAVAILABLE", "LOCKED", "KEY_INVALIDATED", "CORRUPT",
  "TOO_LARGE", "TIMED_OUT", "SYSTEM_POLICY", "INTERNAL"];

/** A media refusal can identify several tracks even when only one was refused. */
export interface UnsupportedMedia {
  reason: "video-codec" | "audio-codec" | "transfer" | "size" | "container";
  container?: string;
  videoCodec?: string;
  audioCodec?: string;
  /** For a transfer refusal, request SDR for "pq" or for "hlg" on Android devices unable to supply readable frames. */
  transfer?: "sdr" | "pq" | "hlg";
  width?: number;
  height?: number;
}
export class PlatformError extends Error {
  readonly code: PlatformErrorCode;
  declare unsupportedMedia?: UnsupportedMedia;
  constructor(code: PlatformErrorCode, cause?: unknown) {
    super(typeof cause === "string" ? cause : code, { cause });
    this.name = "PlatformError";
    this.code = code;
  }
  /** The code a native reply carries; an unknown one is taken as a D-Bus error name (DBusRemoteError, code INTERNAL). */
  static fromWire(code: string, message: string): PlatformError {
    return CODES.includes(code) ? new PlatformError(code as PlatformErrorCode, message) : new DBusRemoteError(code, message);
  }
}

/**
 * A retained native object (`Lease`): released by `close()` / `await using`, asynchronously because the release
 * may hop to the main thread. Using a closed handle throws.
 */
export class Handle implements Lease {
  readonly transport: Transport;
  readonly releaseOnMain: boolean;
  private live: bigint | undefined;
  constructor(transport: Transport, handle: bigint, releaseOnMain: boolean) {
    this.transport = transport;
    this.releaseOnMain = releaseOnMain;
    this.live = handle;
  }
  get handle(): bigint {
    if (this.live === undefined) throw new PlatformError("INTERNAL", "the native object is closed");
    return this.live;
  }
  close(): Promise<void> {
    const h = this.live;
    if (h === undefined) return Promise.resolve();
    this.live = undefined;
    return this.transport.release(h, this.releaseOnMain);
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

/** What a batch reads of a slot passed as a handle argument (a readonly view: any `BatchSlot<C>` is one). */
export interface SlotRef {
  readonly owner: object;
  readonly index: number;
}

/** The result of one execBatch operation: `get()` after the batch's `run()` resolved. */
export class BatchSlot<T> implements SlotRef {
  readonly owner: object;
  readonly index: number;
  private done = false;
  private result: T | undefined;
  constructor(owner: object, index: number) {
    this.owner = owner;
    this.index = index;
  }
  set(v: T): void { this.result = v; this.done = true; }
  get(): T {
    if (!this.done) throw new PlatformError("INTERNAL", "the batch has not run");
    return this.result as T;
  }
}

/** A remote D-Bus error name is a wire field, independent of the human-readable message. */
export class DBusRemoteError extends PlatformError {
  readonly remoteName: string;
  constructor(name: string, message: string) {
    super("INTERNAL", name + ": " + message);
    this.remoteName = name;
  }
}
