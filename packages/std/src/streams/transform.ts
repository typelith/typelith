import { is, internal } from "lith:internal:core";
// TransformStream (WHATWG Streams §6, platform plan S1).
// Spec snapshot: https://streams.spec.whatwg.org/commit-snapshots/312b67e396a8511a2a984eb90ce4b2e00283c366/

import { __PlatformObject } from "../values/platform.js";
import { RangeError, TypeError } from "../values/errors.js";
import { Promise } from "../async/promise.js";
import {
  __sCallbackMember, __sOptionalObject, __sHighWaterMark, __sInvoke1, __sInvokeRaw2, __sNewPromise, __sReject,
  __sRejected, __sResolve, __sResolved, __sStrategy, __sThen, __sUpon, type __Callback1,
} from "./stream-util.js";
import {
  ReadableStream, ReadableStreamDefaultController, __Source, __rsControllerCanCloseOrEnqueue, __rsControllerClose,
  __rsControllerEnqueue, __rsControllerError, __rsControllerGetDesiredSize, __rsControllerPullDone, __rsControllerHasBackpressure, __rsCreate, __rsIsErrored,
} from "./readable.js";
import { WritableStream, WritableStreamDefaultController, __WritableSink, __wsControllerErrorIfNeeded, __wsCreate, __wsIsErrored, __wsIsErroring, __wsSinkWriteDone, __wsSinkWriteFailed } from "./writable.js";

type __TransformerView = { cancel: unknown; flush: unknown; readableType: unknown; start: unknown; transform: unknown; writableType: unknown };

@internal
export class TransformStream<I, O> extends __PlatformObject {
  get "@@toStringTag"(): string { return "TransformStream"; }
  __readable: ReadableStream<unknown>;
  __writable: WritableStream<unknown>;
  __backpressure: boolean = false;
  __backpressureChangePromise: Promise<unknown> | null = null;
  // Node's continuation slots (lib/internal/webstreams/transformstream.js): a parked pull is completed by the next backpressure -> true
  // flip, a parked write by the next backpressure -> false flip, each one tick after the flip.
  __pullPending: boolean = false;
  __writeParked: boolean = false;
  __writeChunk: unknown = undefined;
  __controller: TransformStreamDefaultController<unknown>;

  constructor(transformer?: unknown, writableStrategy?: unknown, readableStrategy?: unknown) {
    super();
    // arguments: the strategies are converted first (Web IDL), then the Transformer dictionary
    // (members in order: cancel, flush, readableType, start, transform, writableType)
    const ws = __sStrategy(writableStrategy);
    const rs = __sStrategy(readableStrategy);
    let cancelFn: unknown = undefined;
    let flushFn: unknown = undefined;
    let readableType: unknown = undefined;
    let startFn: unknown = undefined;
    let transformFn: unknown = undefined;
    let writableType: unknown = undefined;
    if (__sOptionalObject(transformer, "The transformer")) {
      const v = transformer as __TransformerView;
      cancelFn = __sCallbackMember(v.cancel, "The transformer's cancel");
      flushFn = __sCallbackMember(v.flush, "The transformer's flush");
      readableType = v.readableType;
      startFn = __sCallbackMember(v.start, "The transformer's start");
      transformFn = __sCallbackMember(v.transform, "The transformer's transform");
      writableType = v.writableType;
    }
    if (!is.undefined(readableType)) throw new RangeError("TransformStream: readableType is not supported");
    if (!is.undefined(writableType)) throw new RangeError("TransformStream: writableType is not supported");
    const readableHWM = __sHighWaterMark(rs, 0);
    const writableHWM = __sHighWaterMark(ws, 1);
    const startPromise = __sNewPromise();
    // InitializeTransformStream
    this.__writable = __wsCreate(new __TransformSink(this as TransformStream<unknown, unknown>, startPromise), writableHWM, ws.size);
    this.__readable = __rsCreate(new __TransformSource(this as TransformStream<unknown, unknown>, startPromise), readableHWM, rs.size);
    __tsSetBackpressureInitial(this as TransformStream<unknown, unknown>);
    // SetUpTransformStreamDefaultControllerFromTransformer
    const c = new TransformStreamDefaultController<unknown>(this as TransformStream<unknown, unknown>, transformer, transformFn, flushFn, cancelFn);
    this.__controller = c;
    if (!is.undefined(startFn)) __sResolve(startPromise, (startFn as __Callback1).call(transformer, c));
    else __sResolve(startPromise, undefined);
  }

  get readable(): ReadableStream<O> {
    return this.__readable as ReadableStream<O>;
  }

  get writable(): WritableStream<I> {
    return this.__writable as WritableStream<I>;
  }
}

// ---- the readable / writable sides ---------------------------------------------------------------

class __TransformSink extends __WritableSink {
  ts: TransformStream<unknown, unknown>;
  constructor(ts: TransformStream<unknown, unknown>, public startPromise: Promise<unknown>) {
    super();
    this.ts = ts;
  }
  start(c: WritableStreamDefaultController<unknown>): unknown {
    return this.startPromise;
  }
  // TransformStreamDefaultSinkWriteAlgorithm
  write(chunk: unknown, wc: WritableStreamDefaultController<unknown>): Promise<unknown> | null {
    const ts = this.ts;
    const c = ts.__controller;
    if (ts.__backpressure) {
      // park the chunk: the backpressure -> false flip runs __tsWriteContinuation, which completes the write itself
      ts.__writeParked = true;
      ts.__writeChunk = chunk;
      return null;
    }
    return __tsControllerPerformTransform(c, chunk);
  }
  // TransformStreamDefaultSinkCloseAlgorithm
  close(): Promise<unknown> {
    const ts = this.ts;
    const c = ts.__controller;
    const fin = c.__finishPromise;
    if (fin !== null) return fin;
    const readable = ts.__readable;
    const finish = __sNewPromise();
    c.__finishPromise = finish;
    const flushPromise = c.__flush();
    __tsControllerClearAlgorithms(c);
    __sUpon(flushPromise, (v: unknown): unknown => {
      if (__rsIsErrored(readable)) {
        __sReject(finish, readable.__storedError);
      } else {
        __rsControllerClose(readable.__controller!);
        __sResolve(finish, undefined);
      }
      return undefined;
    }, (r: unknown): unknown => {
      __rsControllerError(readable.__controller!, r);
      __sReject(finish, r);
      return undefined;
    });
    return finish;
  }
  // TransformStreamDefaultSinkAbortAlgorithm
  abort(reason: unknown): Promise<unknown> {
    // Node's sink abort algorithm is an async function: its promise adopts the finish promise (one extra tick)
    return __sResolved(this.abortSteps(reason));
  }
  abortSteps(reason: unknown): Promise<unknown> {
    const ts = this.ts;
    const c = ts.__controller;
    const fin = c.__finishPromise;
    if (fin !== null) return fin;
    const readable = ts.__readable;
    const finish = __sNewPromise();
    c.__finishPromise = finish;
    const cancelPromise = c.__cancel(reason);
    __tsControllerClearAlgorithms(c);
    __sUpon(cancelPromise, (v: unknown): unknown => {
      if (__rsIsErrored(readable)) {
        __sReject(finish, readable.__storedError);
      } else {
        __rsControllerError(readable.__controller!, reason);
        __sResolve(finish, undefined);
      }
      return undefined;
    }, (r: unknown): unknown => {
      __rsControllerError(readable.__controller!, r);
      __sReject(finish, r);
      return undefined;
    });
    return finish;
  }
}

class __TransformSource extends __Source<ReadableStreamDefaultController<unknown>> {
  ts: TransformStream<unknown, unknown>;
  constructor(ts: TransformStream<unknown, unknown>, public startPromise: Promise<unknown>) {
    super();
    this.ts = ts;
  }
  start(c: ReadableStreamDefaultController<unknown>): unknown {
    return this.startPromise;
  }
  // TransformStreamDefaultSourcePullAlgorithm
  pull(c: ReadableStreamDefaultController<unknown>): Promise<unknown> | null {
    const ts = this.ts;
    __tsSetBackpressure(ts, false);
    // parked: the next backpressure -> true flip completes this pull
    ts.__pullPending = true;
    return null;
  }
  // TransformStreamDefaultSourceCancelAlgorithm
  cancel(reason: unknown): Promise<unknown> {
    const ts = this.ts;
    const c = ts.__controller;
    const fin = c.__finishPromise;
    if (fin !== null) return fin;
    const writable = ts.__writable;
    const finish = __sNewPromise();
    c.__finishPromise = finish;
    const cancelPromise = c.__cancel(reason);
    __tsControllerClearAlgorithms(c);
    __sUpon(cancelPromise, (v: unknown): unknown => {
      if (__wsIsErrored(writable)) {
        __sReject(finish, writable.__storedError);
      } else {
        __wsControllerErrorIfNeeded(writable.__controller!, reason);
        __tsUnblockWrite(ts);
        __sResolve(finish, undefined);
      }
      return undefined;
    }, (r: unknown): unknown => {
      __wsControllerErrorIfNeeded(writable.__controller!, r);
      __tsUnblockWrite(ts);
      __sReject(finish, r);
      return undefined;
    });
    return finish;
  }
}

// ---- stream operations (§6.4.1) ---------------------------------------------------------------

function __tsSetBackpressureInitial(ts: TransformStream<unknown, unknown>): void {
  ts.__backpressureChangePromise = __sNewPromise();
  ts.__backpressure = true;
}

// TransformStreamSetBackpressure
function __tsSetBackpressure(ts: TransformStream<unknown, unknown>, backpressure: boolean): void {
  const p = ts.__backpressureChangePromise;
  if (p !== null) __sResolve(p, undefined);
  ts.__backpressureChangePromise = __sNewPromise();
  ts.__backpressure = backpressure;
  if (backpressure) {
    if (ts.__pullPending) {
      ts.__pullPending = false;
      const rc = ts.__readable.__controller!;
      __sUpon(__sResolved(undefined), (v: unknown): unknown => {
        __rsControllerPullDone(rc);
        return undefined;
      }, null);
    }
  } else if (ts.__writeParked) {
    // The parked write waits on the one backpressureChangePromise it captured, so it continues exactly once: unpark it now, not in the
    // continuation, or a second release in the same synchronous stack (false -> true -> false) would queue a second continuation.
    const chunk = ts.__writeChunk;
    ts.__writeParked = false;
    ts.__writeChunk = undefined;
    __sUpon(__sResolved(undefined), (v: unknown): unknown => {
      __tsWriteContinuation(ts, chunk);
      return undefined;
    }, null);
  }
}

// The parked write of TransformStreamDefaultSinkWriteAlgorithm (see lib/internal/webstreams/transformstream.js writeContinuation): the
// perform-transform promise is wired straight to the writable controller's write reactions.
function __tsWriteContinuation(ts: TransformStream<unknown, unknown>, chunk: unknown): void {
  const writable = ts.__writable;
  const wc = writable.__controller!;
  if (__wsIsErroring(writable)) {
    const e = writable.__storedError;
    __sUpon(__sResolved(undefined), (v: unknown): unknown => {
      __wsSinkWriteFailed(wc, e);
      return undefined;
    }, null);
    return;
  }
  __sUpon(
    __tsControllerPerformTransform(ts.__controller, chunk),
    (v: unknown): unknown => {
      __wsSinkWriteDone(wc);
      return undefined;
    },
    (r: unknown): unknown => {
      __wsSinkWriteFailed(wc, r);
      return undefined;
    },
  );
}

// TransformStreamError
function __tsError(ts: TransformStream<unknown, unknown>, e: unknown): void {
  __rsControllerError(ts.__readable.__controller!, e);
  __tsErrorWritableAndUnblockWrite(ts, e);
}

// TransformStreamErrorWritableAndUnblockWrite
function __tsErrorWritableAndUnblockWrite(ts: TransformStream<unknown, unknown>, e: unknown): void {
  __tsControllerClearAlgorithms(ts.__controller);
  __wsControllerErrorIfNeeded(ts.__writable.__controller!, e);
  __tsUnblockWrite(ts);
}

// TransformStreamUnblockWrite
function __tsUnblockWrite(ts: TransformStream<unknown, unknown>): void {
  if (ts.__backpressure) __tsSetBackpressure(ts, false);
}

// ---- the controller (§6.3, §6.4.2) ------------------------------------------------------------

@internal
export class TransformStreamDefaultController<O> {
  __stream: TransformStream<unknown, unknown>;
  __transformer: unknown;
  // the algorithms (transformer members); __cleared once ClearAlgorithms ran
  __transformFn: unknown;
  __flushFn: unknown;
  __cancelFn: unknown;
  __cleared: boolean = false;
  __finishPromise: Promise<unknown> | null = null;

  constructor(ts: TransformStream<unknown, unknown>, transformer: unknown, transformFn: unknown, flushFn: unknown, cancelFn: unknown) {
    this.__stream = ts;
    this.__transformer = transformer;
    this.__transformFn = transformFn;
    this.__flushFn = flushFn;
    this.__cancelFn = cancelFn;
  }

  get desiredSize(): number | null {
    return __rsControllerGetDesiredSize(this.__stream.__readable.__controller!);
  }

  enqueue(chunk?: unknown): void {
    __tsControllerEnqueue(this as TransformStreamDefaultController<unknown>, chunk);
  }

  error(reason?: unknown): void {
    __tsError(this.__stream, reason);
  }

  terminate(): void {
    // TransformStreamDefaultControllerTerminate
    const ts = this.__stream;
    __rsControllerClose(ts.__readable.__controller!);
    __tsErrorWritableAndUnblockWrite(ts, new TypeError("TransformStream terminated"));
  }

  // the transform / flush / cancel algorithms
  @internal __transform(chunk: unknown): Promise<unknown> {
    const f = this.__transformFn;
    if (is.undefined(f)) {
      try {
        __tsControllerEnqueue(this as TransformStreamDefaultController<unknown>, chunk);
      } catch (e) {
        return __sRejected(e);
      }
      return __sResolved(undefined);
    }
    return __sInvokeRaw2(this.__transformer, f, chunk, this);
  }
  @internal __flush(): Promise<unknown> {
    const f = this.__flushFn;
    if (is.undefined(f)) return __sResolved(undefined);
    return __sInvoke1(this.__transformer, f, this);
  }
  @internal __cancel(reason: unknown): Promise<unknown> {
    const f = this.__cancelFn;
    if (is.undefined(f)) return __sResolved(undefined);
    return __sInvoke1(this.__transformer, f, reason);
  }
}

// TransformStreamDefaultControllerClearAlgorithms
function __tsControllerClearAlgorithms(c: TransformStreamDefaultController<unknown>): void {
  c.__transformFn = undefined;
  c.__flushFn = undefined;
  c.__cancelFn = undefined;
  c.__transformer = undefined;
  c.__cleared = true;
}

// TransformStreamDefaultControllerEnqueue
function __tsControllerEnqueue(c: TransformStreamDefaultController<unknown>, chunk: unknown): void {
  const ts = c.__stream;
  const rc = ts.__readable.__controller!;
  if (!__rsControllerCanCloseOrEnqueue(rc)) throw new TypeError("The readable side of the TransformStream cannot accept chunks");
  try {
    __rsControllerEnqueue(rc, chunk);
  } catch (e) {
    __tsErrorWritableAndUnblockWrite(ts, e);
    throw ts.__readable.__storedError;
  }
  const backpressure = __rsControllerHasBackpressure(rc);
  if (backpressure !== ts.__backpressure) __tsSetBackpressure(ts, true);
}

// TransformStreamDefaultControllerPerformTransform
function __tsControllerPerformTransform(c: TransformStreamDefaultController<unknown>, chunk: unknown): Promise<unknown> {
  const p = c.__cleared ? __sResolved(undefined) : c.__transform(chunk);
  return __sThen(p, null, (r: unknown): unknown => {
    __tsError(c.__stream, r);
    throw r;
  });
}

export {
  TransformStream as __lib_TransformStream,
  TransformStreamDefaultController as __lib_TransformStreamDefaultController,
};
