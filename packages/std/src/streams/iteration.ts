import { internal } from "lith:internal:core";
import type { ReadableStreamBYOBReader } from "./byob.js";
import { RingQueue } from "./queue.js";
import { TypeError } from "../values/errors.js";
import { __isPrimitive } from "../values/core.js";
import { Promise, resolvePromiseValue } from "../async/promise.js";
import { __AsyncIter, __asyncIterCloseWithReason, __asyncIterNext, __rt_asyncIterOpen } from "../async/async-iter.js";
import { __iterNextFull } from "../collections/iter.js";
import { __ReadRequest, __sNewPromise, __sReject, __sRejected, __sResolve, __sResolved, __sSetHandled, __sThen, __sUpon } from "./stream-util.js";
import {
  R_READABLE, R_CLOSED, __Source, ReadableStream, ReadableStreamDefaultReader, __rsDefaultReaderRead, __rsCancel,
  ReadableStreamDefaultController, __rsCreate, __rsControllerClose, __rsControllerEnqueue, __rsControllerError, __rsControllerPullDone,
} from "./readable.js";
import { __rbsReleaseSteps } from "./byte-controller.js";

// A read request (§4.9: chunk steps, close steps, error steps): __ReadRequest in streams/stream-util.ts
// (outside the readable ↔ pipe import cycle, so that subclasses can be defined in either module).

// reader.read(): settles a promise with a ReadableStreamReadResult ({ done, value }: Web IDL
// dictionaries are converted in member order)
export class __DefaultReadRequest extends __ReadRequest {
  promise: Promise<unknown> = __sNewPromise();
  chunk(chunk: unknown): void {
    __sResolve(this.promise, { done: false, value: chunk });
  }
  close(): void {
    __sResolve(this.promise, { done: true, value: undefined });
  }
  error(e: unknown): void {
    __sReject(this.promise, e);
  }
}

type ReaderState = ReadableStreamDefaultReader<unknown> | ReadableStreamBYOBReader;

// ReadableStreamReaderGenericInitialize
export function __rsReaderGenericInitialize(reader: ReaderState, stream: ReadableStream<unknown>): void {
  reader.__stream = stream;
  stream.__reader = reader;
  if (stream.__state === R_READABLE) {
    reader.__closedPromise = __sNewPromise();
  } else if (stream.__state === R_CLOSED) {
    reader.__closedPromise = __sResolved(undefined);
  } else {
    reader.__closedPromise = __sRejected(stream.__storedError);
    __sSetHandled(reader.__closedPromise);
  }
}

// ReadableStreamReaderGenericRelease
export function __rsReaderGenericRelease(reader: ReaderState): void {
  const stream = reader.__stream;
  if (stream === null) return;
  const e = new TypeError("Reader was released");
  if (stream.__state === R_READABLE) __sReject(reader.__closedPromise, e);
  else reader.__closedPromise = __sRejected(e);
  __sSetHandled(reader.__closedPromise);
  // [[ReleaseSteps]] (the default controller's: nothing)
  const bc = stream.__byteController;
  if (bc !== null) __rbsReleaseSteps(bc);
  stream.__reader = null;
  reader.__stream = null;
}

export function __rsDefaultReaderErrorReadRequests(reader: ReadableStreamDefaultReader<unknown>, e: unknown): void {
  const rrs = reader.__readRequests;
  reader.__readRequests = new RingQueue<__ReadRequest>();
  while (rrs.length > 0) rrs.dequeue()!.error(e);
}

// ---- ReadableStream.from (§4.9.1 ReadableStreamFromIterable) -----------------------------------

type __ResultView = { done: unknown; value: unknown };

class __IterableSource extends __Source<ReadableStreamDefaultController<unknown>> {
  stream: ReadableStream<unknown> | null = null;
  constructor(public it: __AsyncIter) {
    super();
  }
  start(c: ReadableStreamDefaultController<unknown>): unknown {
    return undefined;
  }
  // Node 26's readableStreamFromIterable pull: a callback-style pull that parks the operation and calls the controller's pull-fulfilled steps
  // itself; the next() result is awaited with PromiseResolve (one tick), an object value with one more. A sync iterable is iterated directly
  // (no Async-from-Sync wrapper).
  pull(c: ReadableStreamDefaultController<unknown>): Promise<unknown> | null {
    const sync = this.it.sync;
    if (sync !== null) {
      let more = false;
      try {
        more = __iterNextFull(sync, false, undefined);
      } catch (e) {
        return __sRejected(e);
      }
      const value = sync.value;
      __sUpon(__sResolved(undefined), (v: unknown): unknown => {
        this.processResult(c, more, value);
        return undefined;
      }, null);
      return null;
    }
    let r: unknown = undefined;
    try {
      r = __asyncIterNext(this.it);
    } catch (e) {
      return __sRejected(e);
    }
    __sUpon(
      resolvePromiseValue(r),
      (res: unknown): unknown => {
        if (__isPrimitive(res)) {
          __rsControllerError(c, new TypeError("The iterator's next() result is not an object"));
          return undefined;
        }
        let done = false;
        let value: unknown = undefined;
        try {
          done = (res as __ResultView).done ? true : false;
          if (!done) value = (res as __ResultView).value;
        } catch (e) {
          __rsControllerError(c, e);
          return undefined;
        }
        this.processResult(c, !done, value);
        return undefined;
      },
      (e: unknown): unknown => {
        __rsControllerError(c, e);
        return undefined;
      },
    );
    return null;
  }
  processResult(c: ReadableStreamDefaultController<unknown>, more: boolean, value: unknown): void {
    try {
      if (!more) {
        __rsControllerClose(c);
      } else if (!__isPrimitive(value)) {
        // an object value is adopted like `await value`
        __sUpon(
          resolvePromiseValue(value),
          (v: unknown): unknown => {
            try {
              __rsControllerEnqueue(c, v);
            } catch (e) {
              __rsControllerError(c, e);
              return undefined;
            }
            __rsControllerPullDone(c);
            return undefined;
          },
          (e: unknown): unknown => {
            __rsControllerError(c, e);
            return undefined;
          },
        );
        return;
      } else {
        __rsControllerEnqueue(c, value);
      }
    } catch (e) {
      __rsControllerError(c, e);
      return;
    }
    __rsControllerPullDone(c);
  }
  cancel(reason: unknown): Promise<unknown> {
    return __asyncIterCloseWithReason(this.it, reason);
  }
}

export function __rsFromIterable(x: unknown): ReadableStream<unknown> {
  const it = __rt_asyncIterOpen(x);
  return __rsCreate(new __IterableSource(it), 0, undefined);
}

// ---- async iteration (§4.2.5; scheduling as in Node 26) ---------------

class __AsyncIterReadRequest extends __ReadRequest {
  promise: Promise<unknown> = __sNewPromise();
  constructor(public iter: __ReadableStreamAsyncIterator) {
    super();
  }
  chunk(chunk: unknown): void {
    this.iter.__current = null;
    __sResolve(this.promise, { done: false, value: chunk });
  }
  close(): void {
    const it = this.iter;
    it.__current = null;
    it.__done = true;
    __rsReaderGenericRelease(it.__reader);
    __sResolve(this.promise, { done: true, value: undefined });
  }
  error(e: unknown): void {
    const it = this.iter;
    it.__current = null;
    it.__done = true;
    __rsReaderGenericRelease(it.__reader);
    __sReject(this.promise, e);
  }
}

@internal
export class __ReadableStreamAsyncIterator {
  __reader: ReadableStreamDefaultReader<unknown>;
  __preventCancel: boolean;
  __done: boolean = false;
  __started: boolean = false;
  // the ongoing promise
  __current: Promise<unknown> | null = null;

  constructor(reader: ReadableStreamDefaultReader<unknown>, preventCancel: boolean) {
    this.__reader = reader;
    this.__preventCancel = preventCancel;
  }

  next(): Promise<unknown> {
    if (!this.__started) {
      this.__current = __sResolved(undefined);
      this.__started = true;
    }
    const cur = this.__current;
    if (cur !== null) {
      const p = __sThen(cur, (v: unknown): unknown => __asyncIterNextSteps(this), (e: unknown): unknown => __asyncIterNextSteps(this));
      this.__current = p;
      return p;
    }
    // a chunk already in the queue settles the read at once: no ongoing promise to wait for
    const stream = this.__reader.__stream;
    if (!this.__done && stream !== null && stream.__state === R_READABLE && __rsHasQueuedChunks(stream)) {
      return __asyncIterNextSteps(this);
    }
    const p = __asyncIterNextSteps(this);
    this.__current = p;
    return p;
  }

  return(value?: unknown): Promise<unknown> {
    this.__started = true;
    const cur = this.__current;
    const p = cur !== null
      ? __sThen(cur, (v: unknown): unknown => __asyncIterReturnSteps(this, value), (e: unknown): unknown => __asyncIterReturnSteps(this, value))
      : __asyncIterReturnSteps(this, value);
    this.__current = p;
    return p;
  }

  "@@asyncIterator"(): __ReadableStreamAsyncIterator {
    return this;
  }
}

function __asyncIterNextSteps(it: __ReadableStreamAsyncIterator): Promise<unknown> {
  if (it.__done) return __sResolved({ done: true, value: undefined });
  if (it.__reader.__stream === null) return __sRejected(new TypeError("The reader is not attached to a stream"));
  const rr = new __AsyncIterReadRequest(it);
  __rsDefaultReaderRead(it.__reader, rr);
  return rr.promise;
}

function __asyncIterReturnSteps(it: __ReadableStreamAsyncIterator, value: unknown): Promise<unknown> {
  const result = { done: true, value: value };
  if (it.__done) return __sResolved(result);
  it.__done = true;
  const reader = it.__reader;
  if (reader.__stream === null) return __sRejected(new TypeError("The reader is not attached to a stream"));
  if (!it.__preventCancel) {
    const r = __rsCancel(reader.__stream, value);
    __rsReaderGenericRelease(reader);
    return __sThen(r, (v: unknown): unknown => result, null);
  }
  __rsReaderGenericRelease(reader);
  return __sResolved(result);
}

// Whether a read would be answered from the controller's queue at once.
function __rsHasQueuedChunks(stream: ReadableStream<unknown>): boolean {
  const bc = stream.__byteController;
  if (bc !== null) return bc.__queueTotalSize > 0;
  return stream.__controller!.__queue.length > 0;
}
