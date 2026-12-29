import { __rsReaderGenericInitialize, __rsReaderGenericRelease } from "./iteration.js";
import { RingQueue } from "./queue.js";
import { is, str, internalFields } from "lith:internal:core";
import { RangeError, TypeError } from "../values/errors.js";
import { __toNumber } from "../values/core.js";
import { ArrayBuffer as __RtArrayBuffer, __isDetachedBuffer, __viewByteOffset } from "../binary/buffer.js";
import { VIEW_NONE, __makeView, __viewBuffer, __viewByteLength, __viewElementSize, __viewKind, __viewLength } from "../binary/buffer-codec.js";
import { __transferBuffer } from "./byte-controller.js";
import { Promise } from "../async/promise.js";
import { __sDictionary, __sNewPromise, __sReject, __sRejected, __sResolve } from "./stream-util.js";
import { __kInternal, __rsIsLocked,
  ReadableStreamDefaultReader, R_CLOSED, R_ERRORED, __isReadableStream, ReadableStream, __rsCancel, ReadableByteStreamController,
  __rbsError, __rbsRespondWithNewView,
} from "./readable.js";
import {
  RT_BYOB, RT_NONE, __PullIntoDescriptor, __rbsCallPullIfNeeded, __rbsCommitPullIntoDescriptor,
  __rbsConvertPullIntoDescriptor, __rbsEnqueueClonedChunkToQueue, __rbsEnqueueDetachedPullIntoToQueue,
  __rbsFillHeadPullIntoDescriptor, __rbsFillPullIntoDescriptorFromQueue, __rbsHandleQueueDrain, __rbsInvalidateBYOBRequest,
  __rbsProcessPullIntoDescriptorsUsingQueue, __rbsProcessReadRequestsUsingQueue, __rbsShiftPendingPullInto,
} from "./byte-controller.js";

// Web IDL [EnforceRange] unsigned long long
export function __sEnforceRangeULL(v: unknown, what: string): number {
  const x = __toNumber(v);
  if (x !== x || x === Infinity || x === -Infinity) throw new TypeError(str.concat(what, " is not a finite number"));
  const n = x < 0 ? -Math.floor(-x) : Math.floor(x);
  if (n < 0 || n > 9007199254740991) throw new TypeError(str.concat(what, " is outside the accepted range"));
  return n + 0;
}

// A read-into request (§4.9: chunk steps, close steps, error steps)
export abstract class __ReadIntoRequest {
  abstract chunk(view: unknown): void;
  abstract close(view: unknown): void;
  abstract error(e: unknown): void;
}

class __BYOBReadIntoRequest extends __ReadIntoRequest {
  promise: Promise<unknown> = __sNewPromise();
  chunk(view: unknown): void {
    __sResolve(this.promise, { done: false, value: view });
  }
  close(view: unknown): void {
    __sResolve(this.promise, { done: true, value: view });
  }
  error(e: unknown): void {
    __sReject(this.promise, e);
  }
}

// ReadableByteStreamControllerPullInto
function __rbsPullInto(c: ReadableByteStreamController, view: unknown, min: number, rir: __ReadIntoRequest): void {
  const stream = c.__stream;
  const kind = __viewKind(view);
  const elementSize = __viewElementSize(kind);
  const minimumFill = min * elementSize;
  const byteOffset = __viewByteOffset(view);
  const byteLength = __viewByteLength(view);
  let buffer: __RtArrayBuffer;
  try {
    buffer = __transferBuffer(__viewBuffer(view));
  } catch (e) {
    rir.error(e);
    return;
  }
  const d = new __PullIntoDescriptor(buffer, byteOffset, byteLength, minimumFill, elementSize, kind, RT_BYOB);
  if (c.__pendingPullIntos.length > 0) {
    c.__pendingPullIntos.enqueue(d);
    (stream.__reader as ReadableStreamBYOBReader).__readIntoRequests.enqueue(rir);
    return;
  }
  if (stream.__state === R_CLOSED) {
    rir.close(__makeView(kind, buffer, byteOffset, 0));
    return;
  }
  if (c.__queueTotalSize > 0) {
    if (__rbsFillPullIntoDescriptorFromQueue(c, d)) {
      const filledView = __rbsConvertPullIntoDescriptor(d);
      __rbsHandleQueueDrain(c);
      rir.chunk(filledView);
      return;
    }
    if (c.__closeRequested) {
      const e = new TypeError("Insufficient bytes to fill elements in the given buffer");
      __rbsError(c, e);
      rir.error(e);
      return;
    }
  }
  c.__pendingPullIntos.enqueue(d);
  (stream.__reader as ReadableStreamBYOBReader).__readIntoRequests.enqueue(rir);
  __rbsCallPullIfNeeded(c);
}

// ReadableByteStreamControllerRespond
export function __rbsRespond(c: ReadableByteStreamController, bytesWritten: number): void {
  const first = c.__pendingPullIntos.peek()!;
  const state = c.__stream.__state;
  if (state === R_CLOSED) {
    if (bytesWritten !== 0) throw new TypeError("bytesWritten must be 0 when calling respond() on a closed stream");
  } else {
    if (bytesWritten === 0) throw new TypeError("bytesWritten must be greater than 0 when calling respond() on a readable stream");
    if (first.bytesFilled + bytesWritten > first.byteLength) throw new RangeError("bytesWritten out of range");
  }
  first.buffer = __transferBuffer(first.buffer);
  __rbsRespondInternal(c, bytesWritten);
}

// ReadableByteStreamControllerRespondInClosedState
function __rbsRespondInClosedState(c: ReadableByteStreamController, first: __PullIntoDescriptor): void {
  if (first.readerType === RT_NONE) __rbsShiftPendingPullInto(c);
  const stream = c.__stream;
  const br = stream.__reader;
  if (br instanceof ReadableStreamBYOBReader) {
    const filled: __PullIntoDescriptor[] = [];
    while (filled.length < br.__readIntoRequests.length) filled.push(__rbsShiftPendingPullInto(c));
    for (let i = 0; i < filled.length; i++) __rbsCommitPullIntoDescriptor(stream, filled[i]!);
  }
}

// ReadableByteStreamControllerRespondInReadableState
function __rbsRespondInReadableState(c: ReadableByteStreamController, bytesWritten: number, d: __PullIntoDescriptor): void {
  __rbsFillHeadPullIntoDescriptor(c, bytesWritten, d);
  const stream = c.__stream;
  if (d.readerType === RT_NONE) {
    __rbsEnqueueDetachedPullIntoToQueue(c, d);
    if (stream.__reader instanceof ReadableStreamDefaultReader) {
      __rbsProcessReadRequestsUsingQueue(c);
      return;
    }
    const filled = __rbsProcessPullIntoDescriptorsUsingQueue(c);
    for (let i = 0; i < filled.length; i++) __rbsCommitPullIntoDescriptor(stream, filled[i]!);
    return;
  }
  if (d.bytesFilled < d.minimumFill) return;
  __rbsShiftPendingPullInto(c);
  const remainderSize = d.bytesFilled % d.elementSize;
  if (remainderSize > 0) {
    const end = d.byteOffset + d.bytesFilled;
    __rbsEnqueueClonedChunkToQueue(c, d.buffer, end - remainderSize, remainderSize);
  }
  d.bytesFilled -= remainderSize;
  const filled = __rbsProcessPullIntoDescriptorsUsingQueue(c);
  __rbsCommitPullIntoDescriptor(stream, d);
  for (let i = 0; i < filled.length; i++) __rbsCommitPullIntoDescriptor(stream, filled[i]!);
}

// ReadableByteStreamControllerRespondInternal
export function __rbsRespondInternal(c: ReadableByteStreamController, bytesWritten: number): void {
  const first = c.__pendingPullIntos.peek()!;
  __rbsInvalidateBYOBRequest(c);
  if (c.__stream.__state === R_CLOSED) __rbsRespondInClosedState(c, first);
  else __rbsRespondInReadableState(c, bytesWritten, first);
  __rbsCallPullIfNeeded(c);
}

// ---- ReadableStreamBYOBRequest (§4.8) -------------------------------------------------------------

@internalFields
export class ReadableStreamBYOBRequest {
  __controller: ReadableByteStreamController | null;
  __view: unknown;
  constructor(token: unknown, controller: ReadableByteStreamController, view: unknown) {
    if (token !== __kInternal) throw new TypeError("Illegal constructor");
    this.__controller = controller;
    this.__view = view;
  }

  get view(): unknown {
    return this.__view;
  }

  respond(bytesWritten: unknown): void {
    const n = __sEnforceRangeULL(bytesWritten, "bytesWritten");
    const c = this.__controller;
    if (c === null) throw new TypeError("This BYOB request has been invalidated");
    if (__isDetachedBuffer(__viewBuffer(this.__view))) throw new TypeError("The BYOB request's buffer has been detached and so cannot be used as a response");
    __rbsRespond(c, n);
  }

  respondWithNewView(view: unknown): void {
    if (__viewKind(view) === VIEW_NONE) throw new TypeError("The view must be an ArrayBufferView");
    const c = this.__controller;
    if (c === null) throw new TypeError("This BYOB request has been invalidated");
    if (__isDetachedBuffer(__viewBuffer(view))) throw new TypeError("The given view's buffer has been detached and so cannot be used as a response");
    __rbsRespondWithNewView(c, view);
  }
}

// ---- ReadableStreamBYOBReader (§4.5) --------------------------------------------------------------

@internalFields
export class ReadableStreamBYOBReader {
  __stream: ReadableStream<unknown> | null = null;
  __closedPromise: Promise<unknown>;
  __readIntoRequests: RingQueue<__ReadIntoRequest>;

  constructor(stream: unknown) {
    if (!__isReadableStream(stream)) throw new TypeError("ReadableStreamBYOBReader: the argument must be a ReadableStream");
    this.__closedPromise = __sNewPromise();
    this.__readIntoRequests = new RingQueue<__ReadIntoRequest>();
    // SetUpReadableStreamBYOBReader
    const s = stream as ReadableStream<unknown>;
    if (__rsIsLocked(s)) throw new TypeError("ReadableStreamBYOBReader: the stream is locked");
    if (s.__byteController === null) throw new TypeError("ReadableStreamBYOBReader: the stream is not a byte stream");
    __rsReaderGenericInitialize(this, s);
  }

  get closed(): Promise<unknown> {
    return this.__closedPromise;
  }

  cancel(reason?: unknown): Promise<unknown> {
    const s = this.__stream;
    if (s === null) return __sRejected(new TypeError("The reader is not attached to a stream"));
    return __rsCancel(s, reason);
  }

  read(view: unknown, options?: unknown): Promise<unknown> {
    if (__viewKind(view) === VIEW_NONE) return __sRejected(new TypeError("read() requires an ArrayBufferView"));
    let min = 1;
    try {
      if (__sDictionary(options, "The options")) {
        const m = (options as { min: unknown }).min;
        if (!is.undefined(m)) min = __sEnforceRangeULL(m, "min");
      }
    } catch (e) {
      return __sRejected(e);
    }
    if (__viewByteLength(view) === 0) return __sRejected(new TypeError("view must have non-zero byteLength"));
    let buffer: __RtArrayBuffer;
    try {
      buffer = __viewBuffer(view);
    } catch (e) {
      return __sRejected(e);
    }
    if (buffer.byteLength === 0) return __sRejected(new TypeError("view's buffer must have non-zero byteLength"));
    if (__isDetachedBuffer(buffer)) return __sRejected(new TypeError("view's buffer has been detached"));
    if (min === 0) return __sRejected(new TypeError("options.min must be greater than 0"));
    if (min > __viewLength(view)) return __sRejected(new RangeError("options.min must be less than or equal to view's length"));
    if (this.__stream === null) return __sRejected(new TypeError("The reader is not attached to a stream"));
    const rir = new __BYOBReadIntoRequest();
    __rsBYOBReaderRead(this, view, min, rir);
    return rir.promise;
  }

  releaseLock(): void {
    if (this.__stream === null) return;
    __rsBYOBReaderRelease(this);
  }
}

// ReadableStreamBYOBReaderRead
export function __rsBYOBReaderRead(reader: ReadableStreamBYOBReader, view: unknown, min: number, rir: __ReadIntoRequest): void {
  const stream = reader.__stream!;
  stream.__disturbed = true;
  if (stream.__state === R_ERRORED) rir.error(stream.__storedError);
  else __rbsPullInto(stream.__byteController!, view, min, rir);
}

// ReadableStreamBYOBReaderRelease
export function __rsBYOBReaderRelease(reader: ReadableStreamBYOBReader): void {
  if (reader.__stream === null) return;
  __rsReaderGenericRelease(reader);
  __rsBYOBReaderErrorReadIntoRequests(reader, new TypeError("Reader was released"));
}

// ReadableStreamBYOBReaderErrorReadIntoRequests
export function __rsBYOBReaderErrorReadIntoRequests(reader: ReadableStreamBYOBReader, e: unknown): void {
  const rirs = reader.__readIntoRequests;
  reader.__readIntoRequests = new RingQueue<__ReadIntoRequest>();
  while (rirs.length > 0) rirs.dequeue()!.error(e);
}

export {
  ReadableStreamBYOBReader as __lib_ReadableStreamBYOBReader,
  ReadableStreamBYOBRequest as __lib_ReadableStreamBYOBRequest,
};
