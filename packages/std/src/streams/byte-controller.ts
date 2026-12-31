import { RingQueue } from "./queue.js";
import { is } from "lith:internal:core";
import { ArrayBuffer as __RtArrayBuffer, Uint8Array as __RtUint8Array } from "../binary/buffer.js";
import { VIEW_U8, __makeView } from "../binary/buffer-codec.js";
import { __cloneBuffer, __copyBufferBytes } from "../collections/dataview.js";
import { bytesTransfer } from "lith:internal:system";
import { __isDetachedBuffer } from "../binary/buffer.js";
import { TypeError } from "../values/errors.js";
import { Promise } from "../async/promise.js";
import { __ReadRequest, __sResolved, __sUpon } from "./stream-util.js";
import { __kInternal, __rsClose, __rsFulfillReadRequest, R_READABLE, R_CLOSED, R_ERRORED, ReadableStream, ReadableStreamDefaultReader, __Source, ReadableByteStreamController, __rbsPullDone, __rbsError } from "./readable.js";
import { ReadableStreamBYOBReader, ReadableStreamBYOBRequest } from "./byob.js";

export function __transferBuffer(buffer: __RtArrayBuffer): __RtArrayBuffer {
  if (__isDetachedBuffer(buffer)) throw new TypeError("Cannot transfer a detached ArrayBuffer");
  return bytesTransfer(buffer).buffer as __RtArrayBuffer;
}

// A queue entry: a window of a transferred buffer
export class __ByteQueueEntry {
  constructor(public buffer: __RtArrayBuffer, public byteOffset: number, public byteLength: number) {}
}

const RT_DEFAULT = 0;
export const RT_BYOB = 1;
export const RT_NONE = 2;

// A pull-into descriptor; `kind` is the view constructor (an element kind of binary/buffer-codec.ts, or VIEW_DATA)
export class __PullIntoDescriptor {
  bufferByteLength: number;
  bytesFilled: number = 0;
  constructor(
    public buffer: __RtArrayBuffer,
    public byteOffset: number,
    public byteLength: number,
    public minimumFill: number,
    public elementSize: number,
    public kind: number,
    public readerType: number,
  ) {
    this.bufferByteLength = buffer.byteLength;
  }
}

// SetUpReadableByteStreamController
export function __rbsSetUp(stream: ReadableStream<unknown>, source: __Source<ReadableByteStreamController>, hwm: number, autoAllocateChunkSize: unknown): void {
  const c = new ReadableByteStreamController(__kInternal, stream, source, hwm, autoAllocateChunkSize);
  stream.__byteController = c;
  const startResult = source.start(c);
  __sUpon(
    __sResolved(startResult),
    (v: unknown): unknown => {
      c.__started = true;
      __rbsCallPullIfNeeded(c);
      return undefined;
    },
    (r: unknown): unknown => {
      __rbsError(c, r);
      return undefined;
    },
  );
}

// ReadableByteStreamControllerCallPullIfNeeded
export function __rbsCallPullIfNeeded(c: ReadableByteStreamController): void {
  if (!__rbsShouldCallPull(c)) return;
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
      __rbsPullDone(c);
      return undefined;
    },
    (e: unknown): unknown => {
      __rbsError(c, e);
      return undefined;
    },
  );
}

// ReadableByteStreamControllerShouldCallPull
function __rbsShouldCallPull(c: ReadableByteStreamController): boolean {
  const stream = c.__stream;
  if (stream.__state !== R_READABLE) return false;
  if (c.__closeRequested) return false;
  if (!c.__started) return false;
  const r = stream.__reader;
  if (r instanceof ReadableStreamDefaultReader && r.__readRequests.length > 0) return true;
  if (r instanceof ReadableStreamBYOBReader && r.__readIntoRequests.length > 0) return true;
  return c.__hwm - c.__queueTotalSize > 0;
}

// ReadableByteStreamControllerClearAlgorithms
export function __rbsClearAlgorithms(c: ReadableByteStreamController): void {
  c.__source = null;
}

// ReadableByteStreamControllerClearPendingPullIntos
export function __rbsClearPendingPullIntos(c: ReadableByteStreamController): void {
  __rbsInvalidateBYOBRequest(c);
  c.__pendingPullIntos = new RingQueue<__PullIntoDescriptor>();
}

// ReadableByteStreamControllerCommitPullIntoDescriptor
export function __rbsCommitPullIntoDescriptor(stream: ReadableStream<unknown>, d: __PullIntoDescriptor): void {
  let done = false;
  if (stream.__state === R_CLOSED) done = true;
  const filledView = __rbsConvertPullIntoDescriptor(d);
  if (d.readerType === RT_DEFAULT) {
    __rsFulfillReadRequest(stream, filledView, done);
  } else {
    // ReadableStreamFulfillReadIntoRequest
    const rir = (stream.__reader as ReadableStreamBYOBReader).__readIntoRequests.dequeue()!;
    if (done) rir.close(filledView);
    else rir.chunk(filledView);
  }
}

// ReadableByteStreamControllerConvertPullIntoDescriptor
export function __rbsConvertPullIntoDescriptor(d: __PullIntoDescriptor): unknown {
  const buffer = __transferBuffer(d.buffer);
  return __makeView(d.kind, buffer, d.byteOffset, d.bytesFilled / d.elementSize);
}

// ReadableByteStreamControllerEnqueueChunkToQueue
export function __rbsEnqueueChunkToQueue(c: ReadableByteStreamController, buffer: __RtArrayBuffer, byteOffset: number, byteLength: number): void {
  c.__queue.enqueue(new __ByteQueueEntry(buffer, byteOffset, byteLength));
  c.__queueTotalSize += byteLength;
}

// ReadableByteStreamControllerEnqueueClonedChunkToQueue
export function __rbsEnqueueClonedChunkToQueue(c: ReadableByteStreamController, buffer: __RtArrayBuffer, byteOffset: number, byteLength: number): void {
  let clone: __RtArrayBuffer;
  try {
    clone = __cloneBuffer(buffer, byteOffset, byteLength);
  } catch (e) {
    __rbsError(c, e);
    throw e;
  }
  __rbsEnqueueChunkToQueue(c, clone, 0, byteLength);
}

// ReadableByteStreamControllerEnqueueDetachedPullIntoToQueue
export function __rbsEnqueueDetachedPullIntoToQueue(c: ReadableByteStreamController, d: __PullIntoDescriptor): void {
  if (d.bytesFilled > 0) __rbsEnqueueClonedChunkToQueue(c, d.buffer, d.byteOffset, d.bytesFilled);
  __rbsShiftPendingPullInto(c);
}

// ReadableByteStreamControllerFillHeadPullIntoDescriptor
export function __rbsFillHeadPullIntoDescriptor(c: ReadableByteStreamController, size: number, d: __PullIntoDescriptor): void {
  d.bytesFilled += size;
}

// ReadableByteStreamControllerFillPullIntoDescriptorFromQueue
export function __rbsFillPullIntoDescriptorFromQueue(c: ReadableByteStreamController, d: __PullIntoDescriptor): boolean {
  const maxBytesToCopy = Math.min(c.__queueTotalSize, d.byteLength - d.bytesFilled);
  const maxBytesFilled = d.bytesFilled + maxBytesToCopy;
  let totalBytesToCopyRemaining = maxBytesToCopy;
  let ready = false;
  const remainderBytes = maxBytesFilled % d.elementSize;
  const maxAlignedBytes = maxBytesFilled - remainderBytes;
  if (maxAlignedBytes >= d.minimumFill) {
    totalBytesToCopyRemaining = maxAlignedBytes - d.bytesFilled;
    ready = true;
  }
  const queue = c.__queue;
  while (totalBytesToCopyRemaining > 0) {
    const head = queue.peek()!;
    const bytesToCopy = Math.min(totalBytesToCopyRemaining, head.byteLength);
    const destStart = d.byteOffset + d.bytesFilled;
    __copyBufferBytes(d.buffer, destStart, head.buffer, head.byteOffset, bytesToCopy);
    if (head.byteLength === bytesToCopy) {
      queue.dequeue();
    } else {
      head.byteOffset += bytesToCopy;
      head.byteLength -= bytesToCopy;
    }
    c.__queueTotalSize -= bytesToCopy;
    __rbsFillHeadPullIntoDescriptor(c, bytesToCopy, d);
    totalBytesToCopyRemaining -= bytesToCopy;
  }
  return ready;
}

// ReadableByteStreamControllerFillReadRequestFromQueue
function __rbsFillReadRequestFromQueue(c: ReadableByteStreamController, rr: __ReadRequest): void {
  const entry = c.__queue.dequeue()!;
  c.__queueTotalSize -= entry.byteLength;
  __rbsHandleQueueDrain(c);
  const view = new __RtUint8Array(entry.buffer, entry.byteOffset, entry.byteLength);
  rr.chunk(view);
}

// ReadableByteStreamControllerGetBYOBRequest
export function __rbsGetBYOBRequest(c: ReadableByteStreamController): ReadableStreamBYOBRequest | null {
  if (c.__byobRequest === null && c.__pendingPullIntos.length > 0) {
    const first = c.__pendingPullIntos.peek()!;
    const view = new __RtUint8Array(first.buffer, first.byteOffset + first.bytesFilled, first.byteLength - first.bytesFilled);
    c.__byobRequest = new ReadableStreamBYOBRequest(__kInternal, c, view);
  }
  return c.__byobRequest;
}

// ReadableByteStreamControllerGetDesiredSize
export function __rbsGetDesiredSize(c: ReadableByteStreamController): number | null {
  const state = c.__stream.__state;
  if (state === R_ERRORED) return null;
  if (state === R_CLOSED) return 0;
  return c.__hwm - c.__queueTotalSize;
}

// ReadableByteStreamControllerHandleQueueDrain
export function __rbsHandleQueueDrain(c: ReadableByteStreamController): void {
  if (c.__queueTotalSize === 0 && c.__closeRequested) {
    __rbsClearAlgorithms(c);
    __rsClose(c.__stream);
  } else {
    __rbsCallPullIfNeeded(c);
  }
}

// ReadableByteStreamControllerInvalidateBYOBRequest
export function __rbsInvalidateBYOBRequest(c: ReadableByteStreamController): void {
  const r = c.__byobRequest;
  if (r === null) return;
  r.__controller = null;
  r.__view = null;
  c.__byobRequest = null;
}

// ReadableByteStreamControllerProcessPullIntoDescriptorsUsingQueue
export function __rbsProcessPullIntoDescriptorsUsingQueue(c: ReadableByteStreamController): __PullIntoDescriptor[] {
  const filled: __PullIntoDescriptor[] = [];
  while (c.__pendingPullIntos.length > 0) {
    if (c.__queueTotalSize === 0) break;
    const d = c.__pendingPullIntos.peek()!;
    if (__rbsFillPullIntoDescriptorFromQueue(c, d)) {
      __rbsShiftPendingPullInto(c);
      filled.push(d);
    }
  }
  return filled;
}

// ReadableByteStreamControllerProcessReadRequestsUsingQueue
export function __rbsProcessReadRequestsUsingQueue(c: ReadableByteStreamController): void {
  const reader = c.__stream.__reader as ReadableStreamDefaultReader<unknown>;
  while (reader.__readRequests.length > 0) {
    if (c.__queueTotalSize === 0) return;
    const rr = reader.__readRequests.dequeue()!;
    if (c.__pendingPullIntos.length > 0) __rbsShiftPendingPullInto(c);
    __rbsFillReadRequestFromQueue(c, rr);
  }
}

// ReadableByteStreamControllerShiftPendingPullInto
export function __rbsShiftPendingPullInto(c: ReadableByteStreamController): __PullIntoDescriptor {
  return c.__pendingPullIntos.dequeue()!;
}

// [[CancelSteps]]
export function __rbsCancelSteps(c: ReadableByteStreamController, reason: unknown): Promise<unknown> {
  __rbsClearPendingPullIntos(c);
  c.__queue = new RingQueue<__ByteQueueEntry>();
  c.__queueTotalSize = 0;
  const src = c.__source;
  const result = src === null ? __sResolved(undefined) : src.cancel(reason);
  __rbsClearAlgorithms(c);
  return result;
}

// [[PullSteps]]
export function __rbsPullSteps(c: ReadableByteStreamController, rr: __ReadRequest): void {
  const stream = c.__stream;
  if (c.__queueTotalSize > 0) {
    __rbsFillReadRequestFromQueue(c, rr);
    return;
  }
  const auto = c.__autoAllocateChunkSize;
  if (!is.undefined(auto)) {
    let buffer: __RtArrayBuffer;
    try {
      buffer = new __RtArrayBuffer(auto);
    } catch (e) {
      rr.error(e);
      return;
    }
    c.__pendingPullIntos.enqueue(new __PullIntoDescriptor(buffer, 0, auto as number, 1, 1, VIEW_U8, RT_DEFAULT));
  }
  (stream.__reader as ReadableStreamDefaultReader<unknown>).__readRequests.enqueue(rr);
  __rbsCallPullIfNeeded(c);
}

// [[ReleaseSteps]]
export function __rbsReleaseSteps(c: ReadableByteStreamController): void {
  if (c.__pendingPullIntos.length > 0) {
    const first = c.__pendingPullIntos.peek()!;
    first.readerType = RT_NONE;
    c.__pendingPullIntos = new RingQueue<__PullIntoDescriptor>();
    c.__pendingPullIntos.enqueue(first);
  }
}
