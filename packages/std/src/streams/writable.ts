import { RingQueue } from "./queue.js";
import { __PlatformObject } from "../values/platform.js";
import { is, internal } from "lith:internal:core";
// WritableStream (WHATWG Streams §5, platform plan S1).
// Spec snapshot: https://streams.spec.whatwg.org/commit-snapshots/312b67e396a8511a2a984eb90ce4b2e00283c366/
//
// As for readable streams, the underlying sink is an internal interface (__WritableSink: start /
// write / close / abort); the user's UnderlyingSink dictionary is one implementation, the writable
// side of a TransformStream another, native sinks will be more.

import { RangeError, TypeError } from "../values/errors.js";
import { Promise } from "../async/promise.js";
import {
  __SizedQueue, __sOptionalObject, __sCallbackMember, __sChunkSize, __sDequeue, __sDictionary, __sEnqueue, __sHighWaterMark, __sInvoke0,
  __sInvoke1, __sInvokeRaw2, __sIsPending, __sNewPromise, __sPeek, __sReject, __sRejected, __sResetQueue, __sResolve, __sResolved,
  __sSetHandled, __sStrategy, __sUpon, type __Callback1,
} from "./stream-util.js";
import { AbortController, AbortSignal, __abortSignalAbort } from "./abort.js";

const W_WRITABLE = 0;
const W_CLOSED = 1;
const W_ERRORING = 2;
const W_ERRORED = 3;

export abstract class __WritableSink {
  // may throw; the result is wrapped with "a promise resolved with"
  abstract start(c: WritableStreamDefaultController<unknown>): unknown;
  // null: a native sink (native-io.ts) that calls __wsSinkWriteDone / __wsSinkWriteFailed itself when the write has
  // settled, so that a write to Rust makes no promise besides the writer's (as __Source.pull)
  abstract write(chunk: unknown, c: WritableStreamDefaultController<unknown>): Promise<unknown> | null;
  // null: a native sink that calls __wsSinkCloseDone / __wsSinkCloseFailed itself
  abstract close(): Promise<unknown> | null;
  abstract abort(reason: unknown): Promise<unknown>;
}

type __SinkView = { abort: unknown; close: unknown; start: unknown; type: unknown; write: unknown };

class __UserSink extends __WritableSink {
  constructor(public sink: unknown, public abortFn: unknown, public closeFn: unknown, public startFn: unknown, public writeFn: unknown) {
    super();
  }
  start(c: WritableStreamDefaultController<unknown>): unknown {
    const f = this.startFn;
    if (is.undefined(f)) return undefined;
    return (f as __Callback1).call(this.sink, c);
  }
  write(chunk: unknown, c: WritableStreamDefaultController<unknown>): Promise<unknown> {
    const f = this.writeFn;
    if (is.undefined(f)) return __sResolved(undefined);
    return __sInvokeRaw2(this.sink, f, chunk, c);
  }
  close(): Promise<unknown> {
    const f = this.closeFn;
    if (is.undefined(f)) return __sResolved(undefined);
    return __sInvoke0(this.sink, f);
  }
  abort(reason: unknown): Promise<unknown> {
    const f = this.abortFn;
    if (is.undefined(f)) return __sResolved(undefined);
    return __sInvoke1(this.sink, f, reason);
  }
}

class __Internal {}
const __kInternal = new __Internal();

// the close sentinel of the controller's queue
class __CloseSentinel {}
const __kCloseSentinel = new __CloseSentinel();

class __PendingAbortRequest {
  constructor(public promise: Promise<unknown>, public reason: unknown, public wasAlreadyErroring: boolean) {}
}

// `x instanceof WritableStream` as a guard to `WritableStream<unknown>` (instanceof narrowing gives `any` type
// arguments, TSS1001).
export function __isWritableStream(x: unknown): x is WritableStream<unknown> {
  return x instanceof WritableStream;
}

@internal
export class WritableStream<W> extends __PlatformObject {
  get "@@toStringTag"(): string { return "WritableStream"; }
  __state: number = W_WRITABLE;
  __storedError: unknown = undefined;
  __writer: WritableStreamDefaultWriter<unknown> | null = null;
  __controller: WritableStreamDefaultController<unknown> | null = null;
  __inFlightWriteRequest: __WriteRequest | null = null;
  __closeRequest: Promise<unknown> | null = null;
  __inFlightCloseRequest: Promise<unknown> | null = null;
  __pendingAbortRequest: __PendingAbortRequest | null = null;
  __writeRequests: RingQueue<__WriteRequest>;
  __backpressure: boolean = false;

  constructor(underlyingSink?: unknown, strategy?: unknown) {
    super();
    // InitializeWritableStream
    this.__writeRequests = new RingQueue<__WriteRequest>();
    if (underlyingSink === __kInternal) return;
    const s = __sStrategy(strategy);
    // the UnderlyingSink dictionary, members in order (abort, close, start, type, write)
    let abortFn: unknown = undefined;
    let closeFn: unknown = undefined;
    let startFn: unknown = undefined;
    let type: unknown = undefined;
    let writeFn: unknown = undefined;
    if (__sOptionalObject(underlyingSink, "The underlying sink")) {
      const v = underlyingSink as __SinkView;
      abortFn = __sCallbackMember(v.abort, "The underlying sink's abort");
      closeFn = __sCallbackMember(v.close, "The underlying sink's close");
      startFn = __sCallbackMember(v.start, "The underlying sink's start");
      type = v.type;
      writeFn = __sCallbackMember(v.write, "The underlying sink's write");
    }
    if (!is.undefined(type)) throw new RangeError("WritableStream: invalid type");
    const hwm = __sHighWaterMark(s, 1);
    __wsSetUpDefaultController(this as WritableStream<unknown>, new __UserSink(underlyingSink, abortFn, closeFn, startFn, writeFn), hwm, s.size);
  }

  get locked(): boolean {
    return this.__writer !== null;
  }

  abort(reason?: unknown): Promise<unknown> {
    if (this.__writer !== null) return __sRejected(new TypeError("Cannot abort a locked WritableStream"));
    return __wsAbort(this as WritableStream<unknown>, reason);
  }

  close(): Promise<unknown> {
    if (this.__writer !== null) return __sRejected(new TypeError("Cannot close a locked WritableStream"));
    if (__wsCloseQueuedOrInFlight(this as WritableStream<unknown>)) return __sRejected(new TypeError("Cannot close a WritableStream that is closing or closed"));
    return __wsClose(this as WritableStream<unknown>);
  }

  getWriter(): WritableStreamDefaultWriter<W> {
    return new WritableStreamDefaultWriter<W>(this);
  }
}

// CreateWritableStream
export function __wsCreate(sink: __WritableSink, hwm: number, size: unknown): WritableStream<unknown> {
  const stream = new WritableStream<unknown>(__kInternal);
  __wsSetUpDefaultController(stream, sink, hwm, size);
  return stream;
}

// ---- writers ---------------------------------------------------------------------------------

@internal
export class WritableStreamDefaultWriter<W> extends __PlatformObject {
  get "@@toStringTag"(): string { return "WritableStreamDefaultWriter"; }
  __stream: WritableStream<unknown> | null;
  __readyPromise: Promise<unknown>;
  __closedPromise: Promise<unknown>;
  // pipeTo parks its pump on the destination's backpressure: the hook is called (once) in place of resolving the ready promise
  __readyHook: (() => void) | null;

  constructor(stream: unknown) {
    super();
    if (!__isWritableStream(stream)) throw new TypeError("WritableStreamDefaultWriter: the argument must be a WritableStream");
    // SetUpWritableStreamDefaultWriter
    if (stream.__writer !== null) throw new TypeError("WritableStreamDefaultWriter: the stream is locked");
    const st = stream as WritableStream<unknown>;
    this.__stream = st;
    this.__readyHook = null;
    st.__writer = this as WritableStreamDefaultWriter<unknown>;
    const state = st.__state;
    if (state === W_WRITABLE) {
      this.__readyPromise = !__wsCloseQueuedOrInFlight(st) && st.__backpressure ? __sNewPromise() : __sResolved(undefined);
      this.__closedPromise = __sNewPromise();
    } else if (state === W_ERRORING) {
      this.__readyPromise = __sRejected(st.__storedError);
      __sSetHandled(this.__readyPromise);
      this.__closedPromise = __sNewPromise();
    } else if (state === W_CLOSED) {
      this.__readyPromise = __sResolved(undefined);
      this.__closedPromise = __sResolved(undefined);
    } else {
      this.__readyPromise = __sRejected(st.__storedError);
      __sSetHandled(this.__readyPromise);
      this.__closedPromise = __sRejected(st.__storedError);
      __sSetHandled(this.__closedPromise);
    }
  }

  get closed(): Promise<unknown> {
    return this.__closedPromise;
  }

  get desiredSize(): number | null {
    const s = this.__stream;
    if (s === null) throw new TypeError("The writer is not attached to a stream");
    return __wsWriterGetDesiredSize(this as WritableStreamDefaultWriter<unknown>);
  }

  get ready(): Promise<unknown> {
    return this.__readyPromise;
  }

  abort(reason?: unknown): Promise<unknown> {
    const s = this.__stream;
    if (s === null) return __sRejected(new TypeError("The writer is not attached to a stream"));
    return __wsAbort(s, reason);
  }

  close(): Promise<unknown> {
    const s = this.__stream;
    if (s === null) return __sRejected(new TypeError("The writer is not attached to a stream"));
    if (__wsCloseQueuedOrInFlight(s)) return __sRejected(new TypeError("Cannot close a WritableStream that is closing or closed"));
    return __wsClose(s);
  }

  releaseLock(): void {
    if (this.__stream === null) return;
    __wsWriterRelease(this as WritableStreamDefaultWriter<unknown>);
  }

  write(chunk?: unknown): Promise<unknown> {
    if (this.__stream === null) return __sRejected(new TypeError("The writer is not attached to a stream"));
    return __wsWriterWrite(this as WritableStreamDefaultWriter<unknown>, chunk);
  }
}

// WritableStreamDefaultWriterCloseWithErrorPropagation
export function __wsWriterCloseWithErrorPropagation(w: WritableStreamDefaultWriter<unknown>): Promise<unknown> {
  const stream = w.__stream!;
  const state = stream.__state;
  if (__wsCloseQueuedOrInFlight(stream) || state === W_CLOSED) return __sResolved(undefined);
  if (state === W_ERRORED) return __sRejected(stream.__storedError);
  return __wsClose(stream);
}

function __wsWriterEnsureClosedPromiseRejected(w: WritableStreamDefaultWriter<unknown>, e: unknown): void {
  if (__sIsPending(w.__closedPromise)) __sReject(w.__closedPromise, e);
  else w.__closedPromise = __sRejected(e);
  __sSetHandled(w.__closedPromise);
}

function __wsWriterEnsureReadyPromiseRejected(w: WritableStreamDefaultWriter<unknown>, e: unknown): void {
  if (__sIsPending(w.__readyPromise)) __sReject(w.__readyPromise, e);
  else w.__readyPromise = __sRejected(e);
  __sSetHandled(w.__readyPromise);
}

// WritableStreamDefaultWriterGetDesiredSize
export function __wsWriterGetDesiredSize(w: WritableStreamDefaultWriter<unknown>): number | null {
  const stream = w.__stream!;
  const state = stream.__state;
  if (state === W_ERRORED || state === W_ERRORING) return null;
  if (state === W_CLOSED) return 0;
  const c = stream.__controller!;
  return c.__hwm - c.__queue.totalSize;
}

// WritableStreamDefaultWriterRelease
export function __wsWriterRelease(w: WritableStreamDefaultWriter<unknown>): void {
  const stream = w.__stream!;
  const released = new TypeError("Writer was released");
  __wsWriterEnsureReadyPromiseRejected(w, released);
  __wsWriterEnsureClosedPromiseRejected(w, released);
  stream.__writer = null;
  w.__stream = null;
}

// WritableStreamDefaultWriterWrite
export function __wsWriterWrite(w: WritableStreamDefaultWriter<unknown>, chunk: unknown): Promise<unknown> {
  const p = __sNewPromise();
  __wsWriterWriteWithRequest(w, chunk, p);
  return p;
}

// pipeTo's write bookkeeping (Node's writeTracker): one shared request counts the chunks handed to the destination instead of a promise
// per write; a failure is latched, and a shutdown waits on `stall` until the pending writes are acknowledged.
export class __WriteTracker {
  pending: number = 0;
  failed: boolean = false;
  failure: unknown = undefined;
  stall: Promise<unknown> | null = null;

  settleOne(): void {
    this.pending--;
    if (this.pending === 0 && this.stall !== null) {
      const stall = this.stall;
      this.stall = null;
      if (this.failed) __sReject(stall, this.failure);
      else __sResolve(stall, undefined);
    }
  }
  failOne(error: unknown): void {
    this.pending--;
    this.failed = true;
    this.failure = error;
    if (this.stall !== null) {
      const stall = this.stall;
      this.stall = null;
      __sReject(stall, error);
    }
  }
}

type __WriteRequest = Promise<unknown> | __WriteTracker;

function __wrResolve(r: __WriteRequest): void {
  if (r instanceof __WriteTracker) r.settleOne();
  else __sResolve(r, undefined);
}

function __wrReject(r: __WriteRequest, e: unknown): void {
  if (r instanceof __WriteTracker) r.failOne(e);
  else __sReject(r, e);
}

// Both writer.write and pipeTo use the same checks after the user size callback.
// A pipe shares one tracker across writes and must stop pumping on a failed check.
export function __wsWriterWriteWithRequest(w: WritableStreamDefaultWriter<unknown>, chunk: unknown, req: __WriteRequest): boolean {
  const stream = w.__stream!;
  const c = stream.__controller!;
  const chunkSize = __wsControllerGetChunkSize(c, chunk);
  if (stream !== w.__stream) return __wrFail(req, new TypeError("The writer was released while computing the chunk size"));
  const state = stream.__state;
  if (state === W_ERRORED) return __wrFail(req, stream.__storedError);
  if (__wsCloseQueuedOrInFlight(stream) || state === W_CLOSED) return __wrFail(req, new TypeError("The stream is closing or closed"));
  if (state === W_ERRORING) return __wrFail(req, stream.__storedError);
  stream.__writeRequests.enqueue(req);
  if (req instanceof __WriteTracker) req.pending++;
  __wsControllerWrite(c, chunk, chunkSize);
  return true;
}

function __wrFail(req: __WriteRequest, e: unknown): boolean {
  if (req instanceof __WriteTracker) {
    req.failed = true;
    req.failure = e;
  } else {
    __sReject(req, e);
  }
  return false;
}

// ---- stream operations (§5.5.1, §5.5.2) ---------------------------------------------------------

// WritableStreamAbort
export function __wsAbort(stream: WritableStream<unknown>, reason: unknown): Promise<unknown> {
  if (stream.__state === W_CLOSED || stream.__state === W_ERRORED) return __sResolved(undefined);
  __abortSignalAbort(stream.__controller!.__abortController.signal, reason);
  const state = stream.__state;
  if (state === W_CLOSED || state === W_ERRORED) return __sResolved(undefined);
  const pending = stream.__pendingAbortRequest;
  if (pending !== null) return pending.promise;
  let wasAlreadyErroring = false;
  let r = reason;
  if (state === W_ERRORING) {
    wasAlreadyErroring = true;
    r = undefined;
  }
  const p = __sNewPromise();
  stream.__pendingAbortRequest = new __PendingAbortRequest(p, r, wasAlreadyErroring);
  if (!wasAlreadyErroring) __wsStartErroring(stream, r);
  return p;
}

// WritableStreamClose
export function __wsClose(stream: WritableStream<unknown>): Promise<unknown> {
  const state = stream.__state;
  if (state === W_CLOSED || state === W_ERRORED) return __sRejected(new TypeError("The stream is closed or errored"));
  const p = __sNewPromise();
  stream.__closeRequest = p;
  const w = stream.__writer;
  if (w !== null && stream.__backpressure && state === W_WRITABLE) __sResolve(w.__readyPromise, undefined);
  // WritableStreamDefaultControllerClose
  const c = stream.__controller!;
  __sEnqueue(c.__queue, __kCloseSentinel, 0);
  __wsControllerAdvanceQueueIfNeeded(c);
  return p;
}

// WritableStreamCloseQueuedOrInFlight
export function __wsCloseQueuedOrInFlight(stream: WritableStream<unknown>): boolean {
  return stream.__closeRequest !== null || stream.__inFlightCloseRequest !== null;
}

// WritableStreamDealWithRejection
function __wsDealWithRejection(stream: WritableStream<unknown>, error: unknown): void {
  if (stream.__state === W_WRITABLE) {
    __wsStartErroring(stream, error);
    return;
  }
  __wsFinishErroring(stream);
}

// WritableStreamFinishErroring
function __wsFinishErroring(stream: WritableStream<unknown>): void {
  stream.__state = W_ERRORED;
  // [[ErrorSteps]]
  __sResetQueue(stream.__controller!.__queue);
  const storedError = stream.__storedError;
  const wrs = stream.__writeRequests;
  stream.__writeRequests = new RingQueue<__WriteRequest>();
  while (wrs.length > 0) __wrReject(wrs.dequeue()!, storedError);
  const abortRequest = stream.__pendingAbortRequest;
  if (abortRequest === null) {
    __wsRejectCloseAndClosedPromiseIfNeeded(stream);
    return;
  }
  stream.__pendingAbortRequest = null;
  if (abortRequest.wasAlreadyErroring) {
    __sReject(abortRequest.promise, storedError);
    __wsRejectCloseAndClosedPromiseIfNeeded(stream);
    return;
  }
  const p = __wsControllerAbortSteps(stream.__controller!, abortRequest.reason);
  __sUpon(
    p,
    (v: unknown): unknown => {
      __sResolve(abortRequest.promise, undefined);
      __wsRejectCloseAndClosedPromiseIfNeeded(stream);
      return undefined;
    },
    (reason: unknown): unknown => {
      __sReject(abortRequest.promise, reason);
      __wsRejectCloseAndClosedPromiseIfNeeded(stream);
      return undefined;
    },
  );
}

// WritableStreamFinishInFlightClose
function __wsFinishInFlightClose(stream: WritableStream<unknown>): void {
  __sResolve(stream.__inFlightCloseRequest!, undefined);
  stream.__inFlightCloseRequest = null;
  if (stream.__state === W_ERRORING) {
    stream.__storedError = undefined;
    const pending = stream.__pendingAbortRequest;
    if (pending !== null) {
      __sResolve(pending.promise, undefined);
      stream.__pendingAbortRequest = null;
    }
  }
  stream.__state = W_CLOSED;
  const w = stream.__writer;
  if (w !== null) __sResolve(w.__closedPromise, undefined);
}

// WritableStreamFinishInFlightCloseWithError
function __wsFinishInFlightCloseWithError(stream: WritableStream<unknown>, error: unknown): void {
  __sReject(stream.__inFlightCloseRequest!, error);
  stream.__inFlightCloseRequest = null;
  const pending = stream.__pendingAbortRequest;
  if (pending !== null) {
    __sReject(pending.promise, error);
    stream.__pendingAbortRequest = null;
  }
  __wsDealWithRejection(stream, error);
}

// WritableStreamFinishInFlightWrite
function __wsFinishInFlightWrite(stream: WritableStream<unknown>): void {
  __wrResolve(stream.__inFlightWriteRequest!);
  stream.__inFlightWriteRequest = null;
}

// WritableStreamFinishInFlightWriteWithError
function __wsFinishInFlightWriteWithError(stream: WritableStream<unknown>, error: unknown): void {
  __wrReject(stream.__inFlightWriteRequest!, error);
  stream.__inFlightWriteRequest = null;
  __wsDealWithRejection(stream, error);
}

function __wsHasOperationMarkedInFlight(stream: WritableStream<unknown>): boolean {
  return stream.__inFlightWriteRequest !== null || stream.__inFlightCloseRequest !== null;
}

// WritableStreamRejectCloseAndClosedPromiseIfNeeded
function __wsRejectCloseAndClosedPromiseIfNeeded(stream: WritableStream<unknown>): void {
  const cr = stream.__closeRequest;
  if (cr !== null) {
    __sReject(cr, stream.__storedError);
    stream.__closeRequest = null;
  }
  const w = stream.__writer;
  if (w !== null) {
    __sReject(w.__closedPromise, stream.__storedError);
    __sSetHandled(w.__closedPromise);
  }
}

// WritableStreamStartErroring
function __wsStartErroring(stream: WritableStream<unknown>, reason: unknown): void {
  const c = stream.__controller!;
  stream.__state = W_ERRORING;
  stream.__storedError = reason;
  const w = stream.__writer;
  if (w !== null) __wsWriterEnsureReadyPromiseRejected(w, reason);
  if (!__wsHasOperationMarkedInFlight(stream) && c.__started) __wsFinishErroring(stream);
}

// WritableStreamUpdateBackpressure
function __wsUpdateBackpressure(stream: WritableStream<unknown>, backpressure: boolean): void {
  const w = stream.__writer;
  if (w !== null && backpressure !== stream.__backpressure) {
    // the flag is published before the ready promise settles or a pipe's hook runs (the hook reads it)
    stream.__backpressure = backpressure;
    if (backpressure) {
      w.__readyPromise = __sNewPromise();
    } else {
      const hook = w.__readyHook;
      if (hook !== null) {
        w.__readyHook = null;
        hook();
      } else {
        __sResolve(w.__readyPromise, undefined);
      }
    }
    return;
  }
  stream.__backpressure = backpressure;
}

export function __wsIsWritable(stream: WritableStream<unknown>): boolean {
  return stream.__state === W_WRITABLE;
}
export function __wsIsErroring(stream: WritableStream<unknown>): boolean {
  return stream.__state === W_ERRORING;
}
export function __wsIsErrored(stream: WritableStream<unknown>): boolean {
  return stream.__state === W_ERRORED;
}
export function __wsIsClosed(stream: WritableStream<unknown>): boolean {
  return stream.__state === W_CLOSED;
}

// ---- the default controller (§5.4, §5.5.4) -----------------------------------------------------

@internal
export class WritableStreamDefaultController<W> {
  __stream: WritableStream<unknown>;
  __queue: __SizedQueue = new __SizedQueue();
  __abortController: AbortController;
  __started: boolean = false;
  __size: unknown;
  __hwm: number;
  // the algorithms; null once cleared
  __sink: __WritableSink | null;

  constructor(stream: WritableStream<unknown>, sink: __WritableSink, hwm: number, size: unknown) {
    this.__stream = stream;
    this.__abortController = new AbortController();
    this.__size = size;
    this.__hwm = hwm;
    this.__sink = sink;
  }

  get signal(): AbortSignal {
    return this.__abortController.signal;
  }

  error(e?: unknown): void {
    if (this.__stream.__state !== W_WRITABLE) return;
    __wsControllerError(this as WritableStreamDefaultController<unknown>, e);
  }
}

// SetUpWritableStreamDefaultController
function __wsSetUpDefaultController(stream: WritableStream<unknown>, sink: __WritableSink, hwm: number, size: unknown): void {
  const c = new WritableStreamDefaultController<unknown>(stream, sink, hwm, size);
  stream.__controller = c;
  __wsUpdateBackpressure(stream, __wsControllerGetBackpressure(c));
  const startResult = sink.start(c);
  __sUpon(
    __sResolved(startResult),
    (v: unknown): unknown => {
      c.__started = true;
      __wsControllerAdvanceQueueIfNeeded(c);
      return undefined;
    },
    (r: unknown): unknown => {
      c.__started = true;
      __wsDealWithRejection(stream, r);
      return undefined;
    },
  );
}

// [[AbortSteps]]
function __wsControllerAbortSteps(c: WritableStreamDefaultController<unknown>, reason: unknown): Promise<unknown> {
  const sink = c.__sink;
  const result = sink === null ? __sResolved(undefined) : sink.abort(reason);
  __wsControllerClearAlgorithms(c);
  return result;
}

// WritableStreamDefaultControllerAdvanceQueueIfNeeded
function __wsControllerAdvanceQueueIfNeeded(c: WritableStreamDefaultController<unknown>): void {
  const stream = c.__stream;
  if (!c.__started) return;
  if (stream.__inFlightWriteRequest !== null) return;
  const state = stream.__state;
  if (state === W_ERRORING) {
    __wsFinishErroring(stream);
    return;
  }
  if (c.__queue.length === 0) return;
  const value = __sPeek(c.__queue);
  if (value === __kCloseSentinel) __wsControllerProcessClose(c);
  else __wsControllerProcessWrite(c, value);
}

function __wsControllerClearAlgorithms(c: WritableStreamDefaultController<unknown>): void {
  c.__sink = null;
  c.__size = __kCleared;
}

class __Cleared {}
const __kCleared = new __Cleared();

// WritableStreamDefaultControllerError
function __wsControllerError(c: WritableStreamDefaultController<unknown>, error: unknown): void {
  __wsControllerClearAlgorithms(c);
  __wsStartErroring(c.__stream, error);
}

// WritableStreamDefaultControllerErrorIfNeeded
export function __wsControllerErrorIfNeeded(c: WritableStreamDefaultController<unknown>, error: unknown): void {
  if (c.__stream.__state === W_WRITABLE) __wsControllerError(c, error);
}

function __wsControllerGetBackpressure(c: WritableStreamDefaultController<unknown>): boolean {
  return c.__hwm - c.__queue.totalSize <= 0;
}

// WritableStreamDefaultControllerGetChunkSize
function __wsControllerGetChunkSize(c: WritableStreamDefaultController<unknown>, chunk: unknown): number {
  const size = c.__size;
  if (size === __kCleared) return 1;
  try {
    return __sChunkSize(size, chunk);
  } catch (e) {
    __wsControllerErrorIfNeeded(c, e);
    return 1;
  }
}

// WritableStreamDefaultControllerProcessClose
function __wsControllerProcessClose(c: WritableStreamDefaultController<unknown>): void {
  const stream = c.__stream;
  // WritableStreamMarkCloseRequestInFlight
  stream.__inFlightCloseRequest = stream.__closeRequest;
  stream.__closeRequest = null;
  __sDequeue(c.__queue);
  const sink = c.__sink;
  const p = sink === null ? __sResolved(undefined) : sink.close();
  __wsControllerClearAlgorithms(c);
  if (p === null) return;
  __sUpon(
    p,
    (v: unknown): unknown => {
      __wsFinishInFlightClose(stream);
      return undefined;
    },
    (reason: unknown): unknown => {
      __wsFinishInFlightCloseWithError(stream, reason);
      return undefined;
    },
  );
}

// The fulfilment / rejection steps of the sink's close promise; a native sink calls these directly.
export function __wsSinkCloseDone(stream: WritableStream<unknown>): void {
  __wsFinishInFlightClose(stream);
}
export function __wsSinkCloseFailed(stream: WritableStream<unknown>, reason: unknown): void {
  __wsFinishInFlightCloseWithError(stream, reason);
}

// Native code has taken the sink over: the stream is closed without a close request.
export function __wsSinkTaken(stream: WritableStream<unknown>): void {
  __wsControllerClearAlgorithms(stream.__controller!);
  stream.__state = W_CLOSED;
  const w = stream.__writer;
  if (w !== null) __sResolve(w.__closedPromise, undefined);
}

// WritableStreamDefaultControllerProcessWrite
function __wsControllerProcessWrite(c: WritableStreamDefaultController<unknown>, chunk: unknown): void {
  const stream = c.__stream;
  // WritableStreamMarkFirstWriteRequestInFlight
  stream.__inFlightWriteRequest = stream.__writeRequests.dequeue()!;
  const sink = c.__sink;
  const p = sink === null ? __sResolved(undefined) : sink.write(chunk, c);
  if (p === null) return;
  __sUpon(
    p,
    (v: unknown): unknown => {
      __wsSinkWriteDone(c);
      return undefined;
    },
    (reason: unknown): unknown => {
      __wsSinkWriteFailed(c, reason);
      return undefined;
    },
  );
}

// The fulfilment / rejection steps of the sink's write promise; a native sink calls these directly.
export function __wsSinkWriteDone(c: WritableStreamDefaultController<unknown>): void {
  const stream = c.__stream;
  __wsFinishInFlightWrite(stream);
  const state = stream.__state;
  __sDequeue(c.__queue);
  if (!__wsCloseQueuedOrInFlight(stream) && state === W_WRITABLE) {
    __wsUpdateBackpressure(stream, __wsControllerGetBackpressure(c));
  }
  __wsControllerAdvanceQueueIfNeeded(c);
}
export function __wsSinkWriteFailed(c: WritableStreamDefaultController<unknown>, reason: unknown): void {
  const stream = c.__stream;
  if (stream.__state === W_WRITABLE) __wsControllerClearAlgorithms(c);
  __wsFinishInFlightWriteWithError(stream, reason);
}

// WritableStreamDefaultControllerWrite
function __wsControllerWrite(c: WritableStreamDefaultController<unknown>, chunk: unknown, chunkSize: number): void {
  try {
    __sEnqueue(c.__queue, chunk, chunkSize);
  } catch (e) {
    __wsControllerErrorIfNeeded(c, e);
    return;
  }
  const stream = c.__stream;
  if (!__wsCloseQueuedOrInFlight(stream) && stream.__state === W_WRITABLE) {
    __wsUpdateBackpressure(stream, __wsControllerGetBackpressure(c));
  }
  __wsControllerAdvanceQueueIfNeeded(c);
}

export {
  WritableStream as __lib_WritableStream,
  WritableStreamDefaultController as __lib_WritableStreamDefaultController,
  WritableStreamDefaultWriter as __lib_WritableStreamDefaultWriter,
};
