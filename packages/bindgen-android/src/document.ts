// What LapisDocument reads. Apart from resources.ts, which also runs in Node (the maps of the packages are tested there).
import * as fs from "lith:fs";
import { PlatformError, type Lease } from "@typelith/bindgen-runtime/transport";
import { ownBytes, type Bytes } from "@typelith/bindgen-runtime/bytes";
import type { OwnedSource } from "@typelith/bindgen-runtime/source";

type DocumentResult = (chunk: Uint8Array | undefined, code: string | undefined, message: string | undefined) => void;

/** lith.lapis.LapisDocument, as each package's bindings declare it. */
export interface DocumentReader {
  open(done: DocumentResult): void;
  read(max: number, done: DocumentResult): void;
  stat(done: DocumentResult): void;
  readAt(offset: bigint, max: number, done: DocumentResult): void;
  release(): void;
  close(): void | Promise<void>;
}

type CallbackHandle<C> = C & { ref(): CallbackHandle<C>; close(): void };

/** A generated `LapisDocument` class over `jni` of `lith:ffi`. */
export interface FfiDocument<C> {
  open(done: C | null): void;
  read(max: number, done: C | null): void;
  stat(done: C | null): void;
  readAt(offset: bigint, max: number, done: C | null): void;
  release(): void;
  close(): void;
}

type FfiCallbackFactory<C> = (onResult: (chunk: Uint8Array | null, code: string | null, message: string | null) => void) => CallbackHandle<C>;

/** Adapts a generated `LapisDocument` to `DocumentReader`, releasing each one-shot callback handle when Java answers. */
export function ffiDocument<C>(doc: FfiDocument<C>, makeCallback: FfiCallbackFactory<C>): DocumentReader {
  const invoke = (start: (cb: C) => void, done: DocumentResult): void => {
    const cb = makeCallback((chunk, code, message) => {
      cb.close();
      done(chunk ?? undefined, code ?? undefined, message ?? undefined);
    }).ref();
    try { start(cb); } catch (error) { cb.close(); throw error; }
  };
  return {
    open: done => invoke(cb => doc.open(cb), done),
    read: (max, done) => invoke(cb => doc.read(max, cb), done),
    stat: done => invoke(cb => doc.stat(cb), done),
    readAt: (offset, max, done) => invoke(cb => doc.readAt(offset, max, cb), done),
    release: () => doc.release(),
    close: () => doc.close(),
  };
}

/** Waits for one `LapisDocument` callback operation (such as `commit`), closing the callback handle once answered. */
export function ffiDocumentCall<C>(makeCallback: FfiCallbackFactory<C>, start: (done: C) => void): Promise<Uint8Array | undefined> {
  return documentCall(done => {
    const cb = makeCallback((chunk, code, message) => {
      cb.close();
      done(chunk ?? undefined, code ?? undefined, message ?? undefined);
    }).ref();
    try { start(cb); } catch (error) { cb.close(); throw error; }
  });
}

/** Waits for one LapisDocument operation, which runs on a thread of its own. */
function documentCall(start: (done: DocumentResult) => void): Promise<Uint8Array | undefined> {
  return new Promise((resolve, reject) => start((chunk, code, message) => {
    if (code === undefined) resolve(chunk);
    else reject(new PlatformError(code === "PERMISSION_DENIED" || code === "USER_CANCELLED" ? code : "INTERNAL", message));
  }));
}

async function openContentStream(document: DocumentReader, caller?: AbortSignal): Promise<ReadableStream<Bytes>> {
  // An earlier listener can stop propagation on the caller's signal.
  const signal = caller === undefined ? undefined : AbortSignal.any([caller]);
  let open = true;
  let controller: ReadableStreamDefaultController<Bytes> | undefined;
  const aborted = Promise.withResolvers<never>();
  aborted.promise.catch(() => {});
  // The provider's answer may take long, or never come: neither the reader nor the open document waits for it.
  const abort = (): void => {
    controller?.error(signal?.reason);
    aborted.reject(signal?.reason);
    finish();
  };
  const finish = (): void => {
    if (!open) return;
    open = false;
    signal?.removeEventListener("abort", abort);
    try { document.release(); } finally { void document.close(); }
  };
  try {
    signal?.addEventListener("abort", abort, { once: true });
    await Promise.race([documentCall(done => document.open(done)), aborted.promise]);
    signal?.throwIfAborted();
  } catch (error) {
    finish();
    throw error;
  }
  return new ReadableStream<Bytes>({
    start(c) { controller = c; },
    async pull(controller) {
      try {
        const chunk = await documentCall(done => document.read(65536, done));
        if (!open) return;
        if (chunk === undefined || chunk.byteLength === 0) {
          finish();
          controller.close();
        } else controller.enqueue(ownBytes(chunk));
      } catch (error) {
        if (!open) return; // aborted or cancelled: the stream has ended
        finish();
        throw error;
      }
    },
    cancel() { finish(); },
  });
}

export class ContentUriSource<U extends { close(): void | Promise<void> }> implements OwnedSource, Lease {
  readonly name: string;
  readonly mimeType: string;
  size: number | null;
  readonly replay = "reopen" as const;
  readonly #document: (uri: U) => DocumentReader | undefined;
  readonly #closedMessage: string;
  #uri: U | undefined;
  #file: DocumentReader | undefined;

  constructor(document: (uri: U) => DocumentReader | undefined, uri: U, name: string, mimeType: string, size: number | null, closedMessage = "lease is closed") {
    this.#document = document;
    this.#uri = uri;
    this.#closedMessage = closedMessage;
    this.name = name;
    this.mimeType = mimeType;
    this.size = size;
  }

  protected get isClosed(): boolean {
    return this.#uri === undefined;
  }

  /** Throws when the lease is closed. */
  protected get uri(): U {
    if (this.#uri === undefined) throw new PlatformError("INTERNAL", this.#closedMessage);
    return this.#uri;
  }

  /** A provider backed by a pipe still supports openStream, but cannot serve ranges. */
  async asFile(): Promise<File | null> {
    const uri = this.uri;
    const doc = this.#file ??= this.#document(uri);
    if (doc === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
    const bytes = await documentCall(done => doc.stat(done));
    if (this.isClosed) throw new PlatformError("INTERNAL", this.#closedMessage);
    if (bytes?.byteLength !== 16) throw new PlatformError("INTERNAL", "invalid document stat");
    const stat = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const size = Number(stat.getBigInt64(0));
    if (size < 0) return null;
    return fs.fileFrom({
      name: this.name, type: this.mimeType, size, lastModified: Number(stat.getBigInt64(8)),
      read: async (offset, length) => {
        if (this.isClosed) throw new PlatformError("INTERNAL", this.#closedMessage);
        return (await documentCall(done => doc.readAt(BigInt(offset), length, done))) ?? new Uint8Array(0);
      },
    });
  }

  async openStream(opts?: { signal?: AbortSignal }): Promise<ReadableStream<Bytes>> {
    opts?.signal?.throwIfAborted();
    const document = this.#document(this.uri);
    if (document === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
    return openContentStream(document, opts?.signal);
  }

  close(): Promise<void> {
    const uri = this.#uri;
    this.#uri = undefined;
    if (uri !== undefined) void uri.close();
    const doc = this.#file;
    this.#file = undefined;
    if (doc !== undefined) {
      try { doc.release(); } finally { void doc.close(); }
    }
    return Promise.resolve();
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}
