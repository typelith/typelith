import { RingQueue } from "./queue.js";
import { __PlatformObject } from "../values/platform.js";
import { is, str, internal } from "lith:internal:core";
import { RangeError, TypeError } from "../values/errors.js";
import { __isPrimitive, __rt_toString } from "../values/core.js";
import { Uint8Array as __RtUint8Array, __isDetachedBuffer, __viewByteOffset } from "../binary/buffer.js";
import { VIEW_NONE, __viewBuffer, __viewByteLength, __viewKind } from "../binary/buffer-codec.js";
import { __transferBuffer } from "./byte-controller.js";
import { Promise } from "../async/promise.js";
import {
  __sDequeue, __sInvoke1, __sInvokeRaw1, __sReject, __sResolve, __sUpon, type __Callback1,
  __ReadRequest, __SizedQueue, __sOptionalObject, __sCallbackMember, __sChunkSize, __sDictionary, __sEnqueue,
  __sHighWaterMark, __sNewPromise, __sRejected, __sResetQueue, __sResolved, __sSetHandled, __sStrategy, __sThen,
} from "./stream-util.js";
import { WritableStream, __isWritableStream } from "./writable.js";
import { __rsPipeTo } from "./pipe.js";
import {
  __DefaultReadRequest, __rsReaderGenericInitialize, __rsReaderGenericRelease, __rsDefaultReaderErrorReadRequests,
  __rsFromIterable, __ReadableStreamAsyncIterator,
} from "./iteration.js";
import { AbortSignal } from "./abort.js";
import { __rsDefaultTee, __rbsTee } from "./tee.js";
import { __rsBYOBReaderErrorReadIntoRequests, __ReadIntoRequest, __sEnforceRangeULL, __rbsRespond, __rbsRespondInternal, ReadableStreamBYOBRequest, ReadableStreamBYOBReader } from "./byob.js";
import {
  __ByteQueueEntry, RT_NONE, __PullIntoDescriptor, __rbsSetUp, __rbsCallPullIfNeeded, __rbsClearAlgorithms,
  __rbsClearPendingPullIntos, __rbsCommitPullIntoDescriptor, __rbsEnqueueChunkToQueue, __rbsEnqueueDetachedPullIntoToQueue,
  __rbsGetBYOBRequest, __rbsGetDesiredSize, __rbsInvalidateBYOBRequest, __rbsProcessPullIntoDescriptorsUsingQueue,
  __rbsProcessReadRequestsUsingQueue, __rbsShiftPendingPullInto, __rbsCancelSteps, __rbsPullSteps,
} from "./byte-controller.js";

// ReadableStream with the default controller (WHATWG Streams §4, platform plan S1).
// Spec snapshot: https://streams.spec.whatwg.org/commit-snapshots/312b67e396a8511a2a984eb90ce4b2e00283c366/
//
// The abstract operations keep their specification names (lowerCamel, `__rs*`). The underlying
// source is an internal interface (__ReadableSource: start / pull / cancel); a user's
// UnderlyingSource dictionary is one implementation (__UserSource), tee branches, ReadableStream.from
// and the readable side of a TransformStream are others, and the native sources
// (HTTP bodies, files) will be more. Read requests are objects too (__ReadRequest), so internal
// consumers (pipeTo, tee, async iteration) take chunks straight from the controller's queue without
// going through the public reader's promises.
//
// Byte streams: ReadableByteStreamController, ReadableStreamBYOBReader and
// ReadableStreamBYOBRequest (§4.4–§4.7, §4.9.3, §4.9.5) after the default controller. A byte stream's
// controller is __byteController. Both reader modes own the same lock.

export const R_READABLE = 0;
export const R_CLOSED = 1;
export const R_ERRORED = 2;

// ---- internal interfaces ----------------------------------------------------------------------

// The underlying source algorithms of a default controller (startAlgorithm / pullAlgorithm /
// cancelAlgorithm of SetUpReadableStreamDefaultController).
export abstract class __ReadableSource {
  // may throw; the result is wrapped with "a promise resolved with"
  abstract start(c: ReadableStreamDefaultController<unknown>): unknown;
  // null: a native source (streams-native.ts) that calls __rsControllerPullDone itself when the pull has finished, so
  // that bridging a channel does not make a promise per chunk
  abstract pull(c: ReadableStreamDefaultController<unknown>): Promise<unknown> | null;
  abstract cancel(reason: unknown): Promise<unknown>;
}

// ---- ReadableStream ------------------------------------------------------------------------

// `x instanceof ReadableStream` as a guard to `ReadableStream<unknown>` (instanceof narrowing gives `any` type
// arguments, TSS1001).
export function __isReadableStream(x: unknown): x is ReadableStream<unknown> {
  return x instanceof ReadableStream;
}

@internal
export class ReadableStream<R> extends __PlatformObject {
  get "@@toStringTag"(): string { return "ReadableStream"; }
  __state: number = R_READABLE;
  __reader: ReadableStreamDefaultReader<unknown> | ReadableStreamBYOBReader | null = null;
  __storedError: unknown = undefined;
  __disturbed: boolean = false;
  __controller: ReadableStreamDefaultController<unknown> | null = null;
  // a byte stream's controller (then __controller is null)
  __byteController: ReadableByteStreamController | null = null;

  constructor(underlyingSource?: unknown, strategy?: unknown) {
    super();
    // InitializeReadableStream
    if (underlyingSource === __kInternal) return;
    // the strategy argument (QueuingStrategy), then the UnderlyingSource dictionary, members in order
    // (autoAllocateChunkSize, cancel, pull, start, type)
    const s = __sStrategy(strategy);
    let autoAllocate: unknown = undefined;
    let cancelFn: unknown = undefined;
    let pullFn: unknown = undefined;
    let startFn: unknown = undefined;
    let type: unknown = undefined;
    if (__sOptionalObject(underlyingSource, "The underlying source")) {
      const v = underlyingSource as __SourceView;
      const a = v.autoAllocateChunkSize;
      if (!is.undefined(a)) autoAllocate = __sEnforceRangeULL(a, "autoAllocateChunkSize");
      cancelFn = __sCallbackMember(v.cancel, "The underlying source's cancel");
      pullFn = __sCallbackMember(v.pull, "The underlying source's pull");
      startFn = __sCallbackMember(v.start, "The underlying source's start");
      type = v.type;
      if (!is.undefined(type)) {
        const t = __rt_toString(type);
        if (t !== "bytes") throw new TypeError(str.concat(str.concat("ReadableStream: invalid type '", t), "'"));
      }
    }
    if (!is.undefined(type)) {
      if (!is.undefined(s.size)) throw new RangeError("The strategy for a byte stream cannot have a size function");
      const hwm = __sHighWaterMark(s, 0);
      if (autoAllocate === 0) throw new TypeError("autoAllocateChunkSize must be greater than 0");
      __rbsSetUp(this as ReadableStream<unknown>, new __UserByteSource(underlyingSource, startFn, pullFn, cancelFn), hwm, autoAllocate);
      return;
    }
    const hwm = __sHighWaterMark(s, 1);
    __rsSetUpDefaultController(this as ReadableStream<unknown>, new __UserSource(underlyingSource, startFn, pullFn, cancelFn), hwm, s.size);
  }

  static from<T>(asyncIterable: unknown): ReadableStream<T> {
    return __rsFromIterable(asyncIterable) as ReadableStream<T>;
  }

  get locked(): boolean {
    return __rsIsLocked(this as ReadableStream<unknown>);
  }

  cancel(reason?: unknown): Promise<unknown> {
    if (__rsIsLocked(this as ReadableStream<unknown>)) return __sRejected(new TypeError("Cannot cancel a locked ReadableStream"));
    return __rsCancel(this as ReadableStream<unknown>, reason);
  }

  getReader(options?: unknown): ReadableStreamDefaultReader<R> | ReadableStreamBYOBReader {
    if (__sDictionary(options, "The options")) {
      const mode = (options as { mode: unknown }).mode;
      if (!is.undefined(mode)) {
        const m = __rt_toString(mode);
        if (m === "byob") return new ReadableStreamBYOBReader(this);
        throw new TypeError(str.concat(str.concat("ReadableStream: invalid reader mode '", m), "'"));
      }
    }
    return new ReadableStreamDefaultReader<R>(this);
  }

  pipeThrough<T>(transform: unknown, options?: unknown): ReadableStream<T> {
    // the ReadableWritablePair dictionary (readable, writable), then StreamPipeOptions
    if (__isPrimitive(transform)) throw new TypeError("pipeThrough: the transform must be an object");
    const readable = (transform as { readable: unknown }).readable;
    if (!__isReadableStream(readable)) throw new TypeError("pipeThrough: transform.readable must be a ReadableStream");
    const writable = (transform as { writable: unknown }).writable;
    if (!__isWritableStream(writable)) throw new TypeError("pipeThrough: transform.writable must be a WritableStream");
    const o = __pipeOptions(options);
    if (__rsIsLocked(this as ReadableStream<unknown>)) throw new TypeError("pipeThrough: the ReadableStream is locked");
    if (writable.__writer !== null) throw new TypeError("pipeThrough: the WritableStream is locked");
    const p = __rsPipeTo(this as ReadableStream<unknown>, writable as WritableStream<unknown>, o.preventClose, o.preventAbort, o.preventCancel, o.signal);
    __sSetHandled(p);
    return readable as ReadableStream<T>;
  }

  pipeTo(destination: unknown, options?: unknown): Promise<unknown> {
    if (!__isWritableStream(destination)) return __sRejected(new TypeError("pipeTo: the destination must be a WritableStream"));
    let o: __PipeOptions;
    try {
      o = __pipeOptions(options);
    } catch (e) {
      return __sRejected(e);
    }
    if (__rsIsLocked(this as ReadableStream<unknown>)) return __sRejected(new TypeError("pipeTo: the ReadableStream is locked"));
    if (destination.__writer !== null) return __sRejected(new TypeError("pipeTo: the WritableStream is locked"));
    return __rsPipeTo(this as ReadableStream<unknown>, destination as WritableStream<unknown>, o.preventClose, o.preventAbort, o.preventCancel, o.signal);
  }

  tee(): ReadableStream<R>[] {
    if (this.__byteController !== null) return __rbsTee(this as ReadableStream<unknown>) as ReadableStream<R>[];
    return __rsDefaultTee(this as ReadableStream<unknown>) as ReadableStream<R>[];
  }

  values(options?: unknown): __ReadableStreamAsyncIterator {
    let preventCancel = false;
    if (__sDictionary(options, "The options")) preventCancel = (options as { preventCancel: unknown }).preventCancel ? true : false;
    const reader = new ReadableStreamDefaultReader<unknown>(this);
    return new __ReadableStreamAsyncIterator(reader, preventCancel);
  }

  "@@asyncIterator"(options?: unknown): __ReadableStreamAsyncIterator {
    return this.values(options);
  }
}

// ---- readers ---------------------------------------------------------------------------------

@internal
export class ReadableStreamDefaultReader<R> extends __PlatformObject {
  get "@@toStringTag"(): string { return "ReadableStreamDefaultReader"; }
  __stream: ReadableStream<unknown> | null = null;
  __closedPromise: Promise<unknown>;
  __readRequests: RingQueue<__ReadRequest>;

  constructor(stream: unknown) {
    super();
    if (!__isReadableStream(stream)) throw new TypeError("ReadableStreamDefaultReader: the argument must be a ReadableStream");
    this.__closedPromise = __sNewPromise();
    this.__readRequests = new RingQueue<__ReadRequest>();
    // SetUpReadableStreamDefaultReader
    if (__rsIsLocked(stream as ReadableStream<unknown>)) throw new TypeError("ReadableStreamDefaultReader: the stream is locked");
    __rsReaderGenericInitialize(this as ReadableStreamDefaultReader<unknown>, stream as ReadableStream<unknown>);
  }

  get closed(): Promise<unknown> {
    return this.__closedPromise;
  }

  cancel(reason?: unknown): Promise<unknown> {
    const s = this.__stream;
    if (s === null) return __sRejected(new TypeError("The reader is not attached to a stream"));
    return __rsCancel(s, reason);
  }

  read(): Promise<unknown> {
    if (this.__stream === null) return __sRejected(new TypeError("The reader is not attached to a stream"));
    const rr = new __DefaultReadRequest();
    __rsDefaultReaderRead(this as ReadableStreamDefaultReader<unknown>, rr);
    return rr.promise;
  }

  releaseLock(): void {
    if (this.__stream === null) return;
    __rsDefaultReaderRelease(this as ReadableStreamDefaultReader<unknown>);
  }
}

// ReadableStreamDefaultReaderRelease
export function __rsDefaultReaderRelease(reader: ReadableStreamDefaultReader<unknown>): void {
  __rsReaderGenericRelease(reader);
  __rsDefaultReaderErrorReadRequests(reader, new TypeError("Reader was released"));
}

// ReadableStreamDefaultReaderRead
export function __rsDefaultReaderRead(reader: ReadableStreamDefaultReader<unknown>, rr: __ReadRequest): void {
  const stream = reader.__stream;
  if (stream === null) {
    rr.error(new TypeError("The reader is not attached to a stream"));
    return;
  }
  stream.__disturbed = true;
  if (stream.__state === R_CLOSED) rr.close();
  else if (stream.__state === R_ERRORED) rr.error(stream.__storedError);
  else if (stream.__byteController !== null) __rbsPullSteps(stream.__byteController!, rr);
  else __rsControllerPullSteps(stream.__controller!, rr);
}

// ---- stream operations (§4.9.1, §4.9.2) ---------------------------------------------------------

// ReadableStreamCancel
export function __rsCancel(stream: ReadableStream<unknown>, reason: unknown): Promise<unknown> {
  stream.__disturbed = true;
  if (stream.__state === R_CLOSED) return __sResolved(undefined);
  if (stream.__state === R_ERRORED) return __sRejected(stream.__storedError);
  __rsClose(stream);
  const br = stream.__reader;
  if (br instanceof ReadableStreamBYOBReader) {
    const rirs = br.__readIntoRequests;
    br.__readIntoRequests = new RingQueue<__ReadIntoRequest>();
    while (rirs.length > 0) rirs.dequeue()!.close(undefined);
  }
  const bc = stream.__byteController;
  const p = bc !== null ? __rbsCancelSteps(bc, reason) : __rsControllerCancelSteps(stream.__controller!, reason);
  return __sThen(p, (v: unknown): unknown => undefined, null);
}

export function __rsIsReadable(stream: ReadableStream<unknown>): boolean {
  return stream.__state === R_READABLE;
}
export function __rsIsClosed(stream: ReadableStream<unknown>): boolean {
  return stream.__state === R_CLOSED;
}
export function __rsIsErrored(stream: ReadableStream<unknown>): boolean {
  return stream.__state === R_ERRORED;
}

// ---- the default controller (§4.6, §4.9.4) -----------------------------------------------------

@internal
export class ReadableStreamDefaultController<R> {
  __stream: ReadableStream<unknown>;
  __queue: __SizedQueue = new __SizedQueue();
  __started: boolean = false;
  __closeRequested: boolean = false;
  __pullAgain: boolean = false;
  __pulling: boolean = false;
  __size: unknown;
  __hwm: number;
  // the algorithms; null once cleared (ReadableStreamDefaultControllerClearAlgorithms)
  __source: __ReadableSource | null;

  constructor(stream: ReadableStream<unknown>, source: __ReadableSource, hwm: number, size: unknown) {
    this.__stream = stream;
    this.__size = size;
    this.__hwm = hwm;
    this.__source = source;
  }

  get desiredSize(): number | null {
    return __rsControllerGetDesiredSize(this as ReadableStreamDefaultController<unknown>);
  }

  close(): void {
    if (!__rsControllerCanCloseOrEnqueue(this as ReadableStreamDefaultController<unknown>)) throw new TypeError("The stream is not in a state that permits close");
    __rsControllerClose(this as ReadableStreamDefaultController<unknown>);
  }

  enqueue(chunk?: unknown): void {
    if (!__rsControllerCanCloseOrEnqueue(this as ReadableStreamDefaultController<unknown>)) throw new TypeError("The stream is not in a state that permits enqueue");
    __rsControllerEnqueue(this as ReadableStreamDefaultController<unknown>, chunk);
  }

  error(e?: unknown): void {
    __rsControllerError(this as ReadableStreamDefaultController<unknown>, e);
  }
}

// CreateReadableStream
export function __rsCreate(source: __ReadableSource, hwm: number, size: unknown): ReadableStream<unknown> {
  const stream = new ReadableStream<unknown>(__kInternal);
  __rsSetUpDefaultController(stream, source, hwm, size);
  return stream;
}

// The fulfilment steps of the pull promise in CallPullIfNeeded; a native source calls this directly.
export function __rsControllerPullDone(c: ReadableStreamDefaultController<unknown>): void {
  c.__pulling = false;
  if (c.__pullAgain) {
    c.__pullAgain = false;
    __rsControllerCallPullIfNeeded(c);
  }
}

// ReadableStreamDefaultControllerClose
export function __rsControllerClose(c: ReadableStreamDefaultController<unknown>): void {
  if (!__rsControllerCanCloseOrEnqueue(c)) return;
  c.__closeRequested = true;
  if (c.__queue.length === 0) {
    __rsControllerClearAlgorithms(c);
    __rsClose(c.__stream);
  }
}

// ReadableStreamDefaultControllerEnqueue (throws the size algorithm's / EnqueueValueWithSize's error)
export function __rsControllerEnqueue(c: ReadableStreamDefaultController<unknown>, chunk: unknown): void {
  if (!__rsControllerCanCloseOrEnqueue(c)) return;
  const stream = c.__stream;
  if (stream.__reader !== null && __rsNumReadRequests(stream) > 0) {
    __rsFulfillReadRequest(stream, chunk, false);
  } else {
    let size = 0;
    try {
      size = __sChunkSize(c.__size, chunk);
    } catch (e) {
      __rsControllerError(c, e);
      throw e;
    }
    try {
      __sEnqueue(c.__queue, chunk, size);
    } catch (e) {
      __rsControllerError(c, e);
      throw e;
    }
  }
  __rsControllerCallPullIfNeeded(c);
}

// ReadableStreamDefaultControllerError
export function __rsControllerError(c: ReadableStreamDefaultController<unknown>, e: unknown): void {
  const stream = c.__stream;
  if (stream.__state !== R_READABLE) return;
  __sResetQueue(c.__queue);
  __rsControllerClearAlgorithms(c);
  __rsError(stream, e);
}

// ReadableStreamDefaultControllerGetDesiredSize
export function __rsControllerGetDesiredSize(c: ReadableStreamDefaultController<unknown>): number | null {
  const state = c.__stream.__state;
  if (state === R_ERRORED) return null;
  if (state === R_CLOSED) return 0;
  return c.__hwm - c.__queue.totalSize;
}

// ReadableStreamDefaultControllerHasBackpressure
export function __rsControllerHasBackpressure(c: ReadableStreamDefaultController<unknown>): boolean {
  return !__rsControllerShouldCallPull(c);
}

// ReadableStreamDefaultControllerCanCloseOrEnqueue
export function __rsControllerCanCloseOrEnqueue(c: ReadableStreamDefaultController<unknown>): boolean {
  return !c.__closeRequested && c.__stream.__state === R_READABLE;
}

// ==== byte streams ====================================================================

// The underlying byte source algorithms (SetUpReadableByteStreamController's start / pull / cancel).
export abstract class __ByteSource {
  abstract start(c: ReadableByteStreamController): unknown;
  // null: a native source (native-io.ts) that calls __rbsPullDone / __rbsPullFailed itself
  abstract pull(c: ReadableByteStreamController): Promise<unknown> | null;
  abstract cancel(reason: unknown): Promise<unknown>;
}

// ---- ReadableByteStreamController (§4.7) -----------------------------------------------------------

@internal
export class ReadableByteStreamController {
  __stream: ReadableStream<unknown>;
  __autoAllocateChunkSize: unknown;
  __byobRequest: ReadableStreamBYOBRequest | null = null;
  __closeRequested: boolean = false;
  __pullAgain: boolean = false;
  __pulling: boolean = false;
  __started: boolean = false;
  __pendingPullIntos: RingQueue<__PullIntoDescriptor>;
  __queue: RingQueue<__ByteQueueEntry>;
  __queueTotalSize: number = 0;
  __hwm: number;
  // the algorithms; null once cleared
  __source: __ByteSource | null;

  constructor(token: unknown, stream: ReadableStream<unknown>, source: __ByteSource, hwm: number, autoAllocateChunkSize: unknown) {
    if (token !== __kInternal) throw new TypeError("Illegal constructor");
    this.__stream = stream;
    this.__autoAllocateChunkSize = autoAllocateChunkSize;
    this.__pendingPullIntos = new RingQueue<__PullIntoDescriptor>();
    this.__queue = new RingQueue<__ByteQueueEntry>();
    this.__hwm = hwm;
    this.__source = source;
  }

  get byobRequest(): ReadableStreamBYOBRequest | null {
    return __rbsGetBYOBRequest(this);
  }

  get desiredSize(): number | null {
    return __rbsGetDesiredSize(this);
  }

  close(): void {
    if (this.__closeRequested) throw new TypeError("The stream is already closing");
    if (this.__stream.__state !== R_READABLE) throw new TypeError("The stream is not in a state that permits close");
    __rbsClose(this);
  }

  enqueue(chunk: unknown): void {
    const kind = __viewKind(chunk);
    if (kind === VIEW_NONE) throw new TypeError("The chunk must be an ArrayBufferView");
    if (__viewByteLength(chunk) === 0) throw new TypeError("The chunk must have a non-zero byteLength");
    if (__viewBuffer(chunk).byteLength === 0) throw new TypeError("The chunk's buffer must have a non-zero byteLength");
    if (this.__closeRequested) throw new TypeError("The stream is closing");
    if (this.__stream.__state !== R_READABLE) throw new TypeError("The stream is not in a state that permits enqueue");
    __rbsEnqueue(this, chunk);
  }

  error(e?: unknown): void {
    __rbsError(this, e);
  }
}

// CreateReadableByteStream
export function __rbsCreate(source: __ByteSource, hwm: number): ReadableStream<unknown> {
  const stream = new ReadableStream<unknown>(__kInternal);
  __rbsSetUp(stream, source, hwm, undefined);
  return stream;
}

// The fulfilment steps of the pull promise; a native source calls this directly (the rejection steps: __rbsError).
export function __rbsPullDone(c: ReadableByteStreamController): void {
  c.__pulling = false;
  if (c.__pullAgain) {
    c.__pullAgain = false;
    __rbsCallPullIfNeeded(c);
  }
}

// ReadableByteStreamControllerClose
export function __rbsClose(c: ReadableByteStreamController): void {
  const stream = c.__stream;
  if (c.__closeRequested || stream.__state !== R_READABLE) return;
  if (c.__queueTotalSize > 0) {
    c.__closeRequested = true;
    return;
  }
  if (c.__pendingPullIntos.length > 0) {
    const first = c.__pendingPullIntos.peek()!;
    if (first.bytesFilled % first.elementSize !== 0) {
      const e = new TypeError("Insufficient bytes to fill elements in the given buffer");
      __rbsError(c, e);
      throw e;
    }
  }
  __rbsClearAlgorithms(c);
  __rsClose(stream);
}

// Internal EOF (native completion or tee). A partial element errors the
// reader via Close, but must never throw into a port or the sibling branch.
export function __rbsFinish(c: ReadableByteStreamController, view: unknown): void {
  try {
    __rbsClose(c);
    if (c.__stream.__state !== R_CLOSED || c.__pendingPullIntos.length === 0) return;
    if (is.undefined(view)) __rbsRespond(c, 0);
    else __rbsRespondWithNewView(c, view);
  } catch (e) {
    __rbsError(c, e);
  }
}

// ReadableByteStreamControllerEnqueue
export function __rbsEnqueue(c: ReadableByteStreamController, chunk: unknown): void {
  const stream = c.__stream;
  if (c.__closeRequested || stream.__state !== R_READABLE) return;
  const buffer = __viewBuffer(chunk);
  const byteOffset = __viewByteOffset(chunk);
  const byteLength = __viewByteLength(chunk);
  if (__isDetachedBuffer(buffer)) throw new TypeError("The chunk's buffer is detached");
  const transferredBuffer = __transferBuffer(buffer);
  if (c.__pendingPullIntos.length > 0) {
    const first = c.__pendingPullIntos.peek()!;
    if (__isDetachedBuffer(first.buffer)) throw new TypeError("The BYOB request's buffer has been detached");
    __rbsInvalidateBYOBRequest(c);
    first.buffer = __transferBuffer(first.buffer);
    if (first.readerType === RT_NONE) __rbsEnqueueDetachedPullIntoToQueue(c, first);
  }
  const reader = stream.__reader;
  if (reader instanceof ReadableStreamDefaultReader) {
    __rbsProcessReadRequestsUsingQueue(c);
    if (reader.__readRequests.length === 0) {
      __rbsEnqueueChunkToQueue(c, transferredBuffer, byteOffset, byteLength);
    } else {
      if (c.__pendingPullIntos.length > 0) __rbsShiftPendingPullInto(c);
      const transferredView = new __RtUint8Array(transferredBuffer, byteOffset, byteLength);
      __rsFulfillReadRequest(stream, transferredView, false);
    }
  } else if (reader !== null) {
    __rbsEnqueueChunkToQueue(c, transferredBuffer, byteOffset, byteLength);
    const filled = __rbsProcessPullIntoDescriptorsUsingQueue(c);
    for (let i = 0; i < filled.length; i++) __rbsCommitPullIntoDescriptor(stream, filled[i]!);
  } else {
    __rbsEnqueueChunkToQueue(c, transferredBuffer, byteOffset, byteLength);
  }
  __rbsCallPullIfNeeded(c);
}

// ReadableByteStreamControllerError
export function __rbsError(c: ReadableByteStreamController, e: unknown): void {
  const stream = c.__stream;
  if (stream.__state !== R_READABLE) return;
  __rbsClearPendingPullIntos(c);
  c.__queue = new RingQueue<__ByteQueueEntry>();
  c.__queueTotalSize = 0;
  __rbsClearAlgorithms(c);
  __rsError(stream, e);
}

// ReadableByteStreamControllerRespondWithNewView
export function __rbsRespondWithNewView(c: ReadableByteStreamController, view: unknown): void {
  const first = c.__pendingPullIntos.peek()!;
  const byteLength = __viewByteLength(view);
  if (c.__stream.__state === R_CLOSED) {
    if (byteLength !== 0) throw new TypeError("The view's length must be 0 when calling respondWithNewView() on a closed stream");
  } else {
    if (byteLength === 0) throw new TypeError("The view's length must be greater than 0 when calling respondWithNewView() on a readable stream");
  }
  if (first.byteOffset + first.bytesFilled !== __viewByteOffset(view)) throw new RangeError("The region specified by view does not match byobRequest");
  const buffer = __viewBuffer(view);
  if (first.bufferByteLength !== buffer.byteLength) throw new RangeError("The buffer of view has different capacity than byobRequest");
  if (first.bytesFilled + byteLength > first.byteLength) throw new RangeError("The region specified by view is larger than byobRequest");
  first.buffer = __transferBuffer(buffer);
  __rbsRespondInternal(c, byteLength);
}

export {
  ReadableByteStreamController as __lib_ReadableByteStreamController,
  ReadableStream as __lib_ReadableStream,
  ReadableStreamDefaultController as __lib_ReadableStreamDefaultController,
  ReadableStreamDefaultReader as __lib_ReadableStreamDefaultReader,
};

// a sentinel for internal construction (CreateReadableStream)
class __Internal {}
export const __kInternal = new __Internal();

// ---- the user's UnderlyingSource dictionary -------------------------------------------------------

type __SourceView = { autoAllocateChunkSize: unknown; cancel: unknown; pull: unknown; start: unknown; type: unknown };

class __UserSource extends __ReadableSource {
  constructor(public source: unknown, public startFn: unknown, public pullFn: unknown, public cancelFn: unknown) {
    super();
  }
  start(c: ReadableStreamDefaultController<unknown>): unknown {
    const f = this.startFn;
    if (is.undefined(f)) return undefined;
    return (f as __Callback1).call(this.source, c);
  }
  pull(c: ReadableStreamDefaultController<unknown>): Promise<unknown> {
    const f = this.pullFn;
    if (is.undefined(f)) return __sResolved(undefined);
    return __sInvokeRaw1(this.source, f, c);
  }
  cancel(reason: unknown): Promise<unknown> {
    const f = this.cancelFn;
    if (is.undefined(f)) return __sResolved(undefined);
    return __sInvoke1(this.source, f, reason);
  }
}

class __PipeOptions {
  preventAbort: boolean = false;
  preventCancel: boolean = false;
  preventClose: boolean = false;
  signal: AbortSignal | null = null;
}

type __PipeOptionsView = { preventAbort: unknown; preventCancel: unknown; preventClose: unknown; signal: unknown };

// StreamPipeOptions, members in order
function __pipeOptions(options: unknown): __PipeOptions {
  const o = new __PipeOptions();
  if (!__sDictionary(options, "The options")) return o;
  const v = options as __PipeOptionsView;
  o.preventAbort = v.preventAbort ? true : false;
  o.preventCancel = v.preventCancel ? true : false;
  o.preventClose = v.preventClose ? true : false;
  const signal = v.signal;
  if (!is.undefined(signal)) {
    if (!(signal instanceof AbortSignal)) throw new TypeError("The options' signal must be an AbortSignal");
    o.signal = signal;
  }
  return o;
}

// ReadableStreamClose
export function __rsClose(stream: ReadableStream<unknown>): void {
  stream.__state = R_CLOSED;
  const reader = stream.__reader;
  if (reader instanceof ReadableStreamBYOBReader) {
    __sResolve(reader.__closedPromise, undefined);
    return;
  }
  if (reader === null) return;
  __sResolve(reader.__closedPromise, undefined);
  const rrs = reader.__readRequests;
  reader.__readRequests = new RingQueue<__ReadRequest>();
  while (rrs.length > 0) rrs.dequeue()!.close();
}

// ReadableStreamError
function __rsError(stream: ReadableStream<unknown>, e: unknown): void {
  stream.__state = R_ERRORED;
  stream.__storedError = e;
  const reader = stream.__reader;
  if (reader instanceof ReadableStreamBYOBReader) {
    __sReject(reader.__closedPromise, e);
    __sSetHandled(reader.__closedPromise);
    __rsBYOBReaderErrorReadIntoRequests(reader, e);
    return;
  }
  if (reader === null) return;
  __sReject(reader.__closedPromise, e);
  __sSetHandled(reader.__closedPromise);
  __rsDefaultReaderErrorReadRequests(reader, e);
}

export function __rsIsLocked(stream: ReadableStream<unknown>): boolean {
  return stream.__reader !== null;
}

// ReadableStreamFulfillReadRequest
export function __rsFulfillReadRequest(stream: ReadableStream<unknown>, chunk: unknown, done: boolean): void {
  const reader = (stream.__reader as ReadableStreamDefaultReader<unknown>);
  const rr = reader.__readRequests.dequeue()!;
  if (done) rr.close();
  else rr.chunk(chunk);
}

function __rsNumReadRequests(stream: ReadableStream<unknown>): number {
  const r = stream.__reader;
  return r instanceof ReadableStreamDefaultReader ? r.__readRequests.length : 0;
}

// SetUpReadableStreamDefaultController
function __rsSetUpDefaultController(stream: ReadableStream<unknown>, source: __ReadableSource, hwm: number, size: unknown): void {
  const c = new ReadableStreamDefaultController<unknown>(stream, source, hwm, size);
  stream.__controller = c;
  const startResult = source.start(c);
  __sUpon(
    __sResolved(startResult),
    (v: unknown): unknown => {
      c.__started = true;
      __rsControllerCallPullIfNeeded(c);
      return undefined;
    },
    (r: unknown): unknown => {
      __rsControllerError(c, r);
      return undefined;
    },
  );
}

// ReadableStreamDefaultControllerCallPullIfNeeded
export function __rsControllerCallPullIfNeeded(c: ReadableStreamDefaultController<unknown>): void {
  if (!__rsControllerShouldCallPull(c)) return;
  if (c.__pulling) {
    c.__pullAgain = true;
    return;
  }
  c.__pulling = true;
  const p = c.__source!.pull(c);
  if (p === null) return;
  __sUpon(
    p,
    (v: unknown): unknown => {
      __rsControllerPullDone(c);
      return undefined;
    },
    (e: unknown): unknown => {
      __rsControllerError(c, e);
      return undefined;
    },
  );
}

// ReadableStreamDefaultControllerShouldCallPull
function __rsControllerShouldCallPull(c: ReadableStreamDefaultController<unknown>): boolean {
  if (!__rsControllerCanCloseOrEnqueue(c)) return false;
  if (!c.__started) return false;
  const stream = c.__stream;
  if (stream.__reader !== null && __rsNumReadRequests(stream) > 0) return true;
  return c.__hwm - c.__queue.totalSize > 0;
}

// ReadableStreamDefaultControllerClearAlgorithms
export function __rsControllerClearAlgorithms(c: ReadableStreamDefaultController<unknown>): void {
  c.__source = null;
  c.__size = undefined;
}

// [[CancelSteps]]
function __rsControllerCancelSteps(c: ReadableStreamDefaultController<unknown>, reason: unknown): Promise<unknown> {
  __sResetQueue(c.__queue);
  const src = c.__source;
  const result = src === null ? __sResolved(undefined) : src.cancel(reason);
  __rsControllerClearAlgorithms(c);
  return result;
}

// [[PullSteps]]
function __rsControllerPullSteps(c: ReadableStreamDefaultController<unknown>, rr: __ReadRequest): void {
  const stream = c.__stream;
  if (c.__queue.length > 0) {
    const chunk = __sDequeue(c.__queue);
    if (c.__closeRequested && c.__queue.length === 0) {
      __rsControllerClearAlgorithms(c);
      __rsClose(stream);
    } else {
      __rsControllerCallPullIfNeeded(c);
    }
    rr.chunk(chunk);
    return;
  }
  (stream.__reader as ReadableStreamDefaultReader<unknown>).__readRequests.enqueue(rr);
  __rsControllerCallPullIfNeeded(c);
}

class __UserByteSource extends __ByteSource {
  constructor(public source: unknown, public startFn: unknown, public pullFn: unknown, public cancelFn: unknown) {
    super();
  }
  start(c: ReadableByteStreamController): unknown {
    const f = this.startFn;
    if (is.undefined(f)) return undefined;
    return (f as __Callback1).call(this.source, c);
  }
  pull(c: ReadableByteStreamController): Promise<unknown> {
    const f = this.pullFn;
    if (is.undefined(f)) return __sResolved(undefined);
    return __sInvokeRaw1(this.source, f, c);
  }
  cancel(reason: unknown): Promise<unknown> {
    const f = this.cancelFn;
    if (is.undefined(f)) return __sResolved(undefined);
    return __sInvoke1(this.source, f, reason);
  }
}
