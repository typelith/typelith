// ReadableStreamPipeTo (WHATWG Streams §4.9.1, platform plan S1), structured like the reference
// implementation (whatwg/streams reference-implementation, lib/abstract-ops/readable-streams.js).
//
// Reads go straight to ReadableStreamDefaultReaderRead with an internal read request and writes to
// WritableStreamDefaultWriterWrite: no public reader / writer promise per chunk.
// The loop reads only while the destination has no backpressure (writer.[[readyPromise]]).

import { ioPipeHandoff, ioRevokeHandoff } from "lith:internal:system";
import { TypeError } from "../values/errors.js";
import { Promise } from "../async/promise.js";
import {
  __peekNativeReadHandoffable,
  __peekNativeWriteHandoffable,
  __takeSinkHandoff,
  __takeSourceHandoff,
} from "../fs/native-io.js";
import { AbortSignal, __abortSignalAdd, __abortSignalRemove } from "./abort.js";
import { __ReadRequest, __sDequeue, __sNewPromise, __sReject, __sRejected, __sResolve, __sResolved, __sUpon } from "./stream-util.js";
import { __rsClose, __rsControllerCallPullIfNeeded, __rsControllerClearAlgorithms,
  R_READABLE, ReadableStream, ReadableStreamDefaultReader, __rbsError, __rbsFinish, __rsCancel, __rsDefaultReaderRead, __rsDefaultReaderRelease,
  __rsIsClosed, __rsIsErrored, __rsIsReadable,
} from "./readable.js";
import {
  WritableStream, WritableStreamDefaultWriter, __wsAbort, __wsCloseQueuedOrInFlight, __wsControllerErrorIfNeeded, __wsIsClosed, __wsIsErrored, __wsIsWritable,
  __wsSinkTaken, __WriteTracker, __wsWriterCloseWithErrorPropagation, __wsWriterRelease, __wsWriterWriteWithRequest,
} from "./writable.js";

class __Pipe {
  // Reuse one fulfilled promise per pipe, after the Promise module has initialized.
  readonly resolved: Promise<unknown> = __sResolved(undefined);
  reader: ReadableStreamDefaultReader<unknown>;
  writer: WritableStreamDefaultWriter<unknown>;
  abortAlgorithm: (() => void) | null = null;
  shuttingDown: boolean = false;
  // every chunk handed to the destination is counted here (Node's writeTracker)
  tracker: __WriteTracker;
  promise: Promise<unknown>;
  request: __PipeReadRequest | null = null;
  // the chunk the pending forward step will write (one read is outstanding at a time)
  chunk: unknown = undefined;
  // a chunk has been read and its forward step has not run yet
  forwarding: boolean = false;
  // a shutdown without an action waiting for that forward step
  afterForward: (() => void) | null = null;
  // the pump, as a closure that lives as long as the pipe (installed as the writer's ready hook)
  pumpFn: () => void;
  forwardFn: (v: unknown) => unknown;

  constructor(
    public source: ReadableStream<unknown>, public dest: WritableStream<unknown>,
    public preventClose: boolean, public preventAbort: boolean, public preventCancel: boolean, public signal: AbortSignal | null,
  ) {
    this.reader = new ReadableStreamDefaultReader<unknown>(source);
    this.writer = new WritableStreamDefaultWriter<unknown>(dest);
    this.tracker = new __WriteTracker();
    this.promise = __sNewPromise();
    this.pumpFn = (): void => pump(this);
    this.forwardFn = (v: unknown): unknown => forwardChunk(this);
  }
}

class __PipeReadRequest extends __ReadRequest {
  constructor(public pipe: __Pipe) {
    super();
  }
  // the write happens in a microtask: chunk steps can run synchronously inside controller.enqueue(),
  // which must not call the sink's write() (WPT piping/general-addition)
  chunk(chunk: unknown): void {
    const p = this.pipe;
    p.chunk = chunk;
    p.forwarding = true;
    __sUpon(p.resolved, p.forwardFn, null);
  }
  // the loop ends: nothing observes it (shutdown / finalize are driven by the closed promises)
  close(): void {}
  error(e: unknown): void {}
}

function forwardChunk(p: __Pipe): void {
  p.forwarding = false;
  // the pipe may have been finalized meanwhile (both locks released)
  if (p.writer.__stream === null) return;
  const chunk = p.chunk;
  p.chunk = undefined;
  const written = __wsWriterWriteWithRequest(p.writer, chunk, p.tracker);
  const after = p.afterForward;
  if (after !== null) {
    p.afterForward = null;
    after();
  }
  if (!written) {
    onDestErrored(p, p.tracker.failure);
    return;
  }
  pump(p);
}

// Node's pump (lib/internal/webstreams/readablestream.js readableStreamPipeTo): reads while the destination has no backpressure; chunks
// buffered in a default controller are moved in one synchronous batch, otherwise one read request is parked at a time.
function pump(p: __Pipe): void {
  if (p.shuttingDown) return;
  const dest = p.dest;
  const source = p.source;
  if (dest.__backpressure) {
    p.writer.__readyHook = p.pumpFn;
    return;
  }
  const c = source.__controller;
  if (source.__state === R_READABLE && source.__byteController === null && c !== null && c.__queue.length > 0) {
    while (c.__queue.length > 0) {
      if (p.shuttingDown) return;
      const chunk = __sDequeue(c.__queue);
      if (c.__closeRequested && c.__queue.length === 0) {
        __rsControllerClearAlgorithms(c);
        __rsClose(source);
      }
      if (!__wsWriterWriteWithRequest(p.writer, chunk, p.tracker)) {
        onDestErrored(p, p.tracker.failure);
        return;
      }
      if (dest.__backpressure) break;
      if (!__wsIsWritable(dest) || __wsCloseQueuedOrInFlight(dest)) break;
    }
    __rsControllerCallPullIfNeeded(c);
    if (__rsIsClosed(source)) return;
    if (dest.__backpressure) {
      p.writer.__readyHook = p.pumpFn;
      return;
    }
    // yield between batches so completed-write reactions and signals fire
    __sUpon(p.resolved, (v: unknown): unknown => pump(p), null);
    return;
  }
  let rr = p.request;
  if (rr === null) {
    rr = new __PipeReadRequest(p);
    p.request = rr;
  }
  __rsDefaultReaderRead(p.reader, rr);
}

function waitForPendingWrites(p: __Pipe): Promise<unknown> {
  const t = p.tracker;
  if (t.pending === 0) return t.failed ? __sRejected(t.failure) : __sResolved(undefined);
  const stall = __sNewPromise();
  t.stall = stall;
  return stall;
}

function finalize(p: __Pipe, isError: boolean, error: unknown): unknown {
  // the pipe is the only observer of the writer's ready / closed promises from here on
  p.writer.__readyHook = null;
  __wsWriterRelease(p.writer);
  __rsDefaultReaderRelease(p.reader);
  const s = p.signal;
  const a = p.abortAlgorithm;
  if (s !== null && a !== null) __abortSignalRemove(s, a);
  if (isError) __sReject(p.promise, error);
  else __sResolve(p.promise, undefined);
  return undefined;
}

// "shutdown with an action"
function shutdownWithAnAction(p: __Pipe, action: () => Promise<unknown>, originalIsError: boolean, originalError: unknown): void {
  if (p.shuttingDown) return;
  p.shuttingDown = true;
  const doTheRest = (v: unknown): unknown => {
    __sUpon(action(), (x: unknown): unknown => finalize(p, originalIsError, originalError), (newError: unknown): unknown => finalize(p, true, newError));
    return undefined;
  };
  if (__wsIsWritable(p.dest) && !__wsCloseQueuedOrInFlight(p.dest)) {
    // A pending abort, cancel or close must still run even if a write failed.
    __sUpon(waitForPendingWrites(p), doTheRest, doTheRest);
  } else {
    doTheRest(undefined);
  }
}

// "shutdown"
function shutdown(p: __Pipe, isError: boolean, error: unknown): void {
  if (p.shuttingDown) return;
  p.shuttingDown = true;
  if (!isError || (__wsIsWritable(p.dest) && !__wsCloseQueuedOrInFlight(p.dest))) {
    const wait = (): void => {
      __sUpon(waitForPendingWrites(p), (v: unknown): unknown => finalize(p, isError, error), (e: unknown): unknown => finalize(p, true, isError ? error : e));
    };
    // "wait until every chunk that has been read has been written": a byte controller closes the source before it runs the read request's
    // chunk steps (FillReadRequestFromQueue), so the last chunk may still be on its way to the writer. A shutdown with an action needs no
    // extra wait (the action is queued on the destination behind that write); this one has nothing to queue behind it.
    if (p.forwarding) p.afterForward = wait;
    else wait();
  } else {
    finalize(p, isError, error);
  }
}

function settledAll(ps: Promise<unknown>[]): Promise<unknown> {
  // Node's SafePromiseAll: every action is wrapped in a new promise resolved with it (adoption), Promise.all of those, and one more
  // promise resolved from the result ("getting a promise to wait for all": fulfills when all fulfill, rejects with the first rejection)
  const all = __sNewPromise();
  let remaining = ps.length;
  if (remaining === 0) {
    __sResolve(all, undefined);
  }
  for (let i = 0; i < ps.length; i++) {
    __sUpon(__sResolved(ps[i]!), (v: unknown): unknown => {
      remaining--;
      if (remaining === 0) __sResolve(all, undefined);
      return undefined;
    }, (e: unknown): unknown => {
      __sReject(all, e);
      return undefined;
    });
  }
  const outer = __sNewPromise();
  __sUpon(all, (v: unknown): unknown => {
    __sResolve(outer, undefined);
    return undefined;
  }, (e: unknown): unknown => {
    __sReject(outer, e);
    return undefined;
  });
  return outer;
}

export function __rsPipeTo(
  source: ReadableStream<unknown>,
  dest: WritableStream<unknown>,
  preventClose: boolean,
  preventAbort: boolean,
  preventCancel: boolean,
  signal: AbortSignal | null,
): Promise<unknown> {
  // Native code consumes both ends, so only a pipe that may close both goes to it.
  if (!preventClose && !preventAbort && !preventCancel && (signal === null || !signal.__aborted)) {
    const nativeSource = __peekNativeReadHandoffable(source);
    const nativeSink = nativeSource === null ? null : __peekNativeWriteHandoffable(dest);
    if (nativeSource !== null && nativeSink !== null) {
      const readId = __takeSourceHandoff(nativeSource);
      if (readId !== 0) {
        const writeId = __takeSinkHandoff(nativeSink);
        if (writeId !== 0) {
          const reader = new ReadableStreamDefaultReader<unknown>(source);
          const writer = new WritableStreamDefaultWriter<unknown>(dest);
          source.__disturbed = true;
          const promise = __sNewPromise();
          const pipeJob = ioPipeHandoff(readId, writeId, true);
          let onAbort: (() => void) | null = null;
          if (signal !== null) {
            onAbort = (): void => {
              pipeJob.cancel();
            };
            __abortSignalAdd(signal, onAbort);
          }
          __sUpon(
            pipeJob.wait() as Promise<unknown>,
            (): unknown => {
              if (signal !== null && onAbort !== null) __abortSignalRemove(signal, onAbort);
              if (source.__byteController !== null) __rbsFinish(source.__byteController, undefined);
              __wsSinkTaken(dest);
              // after the sink is taken: who listens may close it
              nativeSource.end(undefined);
              __wsWriterRelease(writer);
              __rsDefaultReaderRelease(reader);
              __sResolve(promise, undefined);
              return undefined;
            },
            (e: unknown): unknown => {
              if (signal !== null && onAbort !== null) __abortSignalRemove(signal, onAbort);
              const reason = signal !== null && signal.__aborted ? signal.__reason : e;
              nativeSource.end(reason);
              if (source.__byteController !== null) __rbsError(source.__byteController, reason);
              __wsControllerErrorIfNeeded(dest.__controller!, reason);
              __wsWriterRelease(writer);
              __rsDefaultReaderRelease(reader);
              __sReject(promise, reason);
              return undefined;
            },
          );
          return promise;
        }
        ioRevokeHandoff(readId);
      }
    }
  }

  const p = new __Pipe(source, dest, preventClose, preventAbort, preventCancel, signal);
  source.__disturbed = true;

  if (signal !== null) {
    const abortAlgorithm = (): void => {
      const error = signal.__reason;
      const actions: (() => Promise<unknown>)[] = [];
      if (!preventAbort) {
        actions.push((): Promise<unknown> => (__wsIsWritable(dest) ? __wsAbort(dest, error) : __sResolved(undefined)));
      }
      if (!preventCancel) {
        actions.push((): Promise<unknown> => (__rsIsReadable(source) ? __rsCancel(source, error) : __sResolved(undefined)));
      }
      shutdownWithAnAction(p, (): Promise<unknown> => {
        const ps: Promise<unknown>[] = [];
        for (let i = 0; i < actions.length; i++) ps.push(actions[i]!());
        return settledAll(ps);
      }, true, error);
    };
    p.abortAlgorithm = abortAlgorithm;
    if (signal.__aborted) {
      abortAlgorithm();
      return p.promise;
    }
    __abortSignalAdd(signal, abortAlgorithm);
  }

  // errors must be propagated forward
  if (__rsIsErrored(source)) {
    onSourceErrored(p, source.__storedError);
  } else {
    __sUpon(p.reader.__closedPromise, null, (e: unknown): unknown => {
      onSourceErrored(p, e);
      return undefined;
    });
  }
  // errors must be propagated backward
  if (__wsIsErrored(dest)) {
    onDestErrored(p, dest.__storedError);
  } else {
    __sUpon(p.writer.__closedPromise, null, (e: unknown): unknown => {
      onDestErrored(p, e);
      return undefined;
    });
  }
  // closing must be propagated forward
  if (__rsIsClosed(source)) {
    onSourceClosed(p);
  } else {
    __sUpon(p.reader.__closedPromise, (v: unknown): unknown => {
      onSourceClosed(p);
      return undefined;
    }, null);
  }
  // closing must be propagated backward
  if (__wsCloseQueuedOrInFlight(dest) || __wsIsClosed(dest)) {
    onDestErrored(p, new TypeError("the destination writable stream closed before all data could be piped to it"));
  }

  pump(p);
  return p.promise;
}

function onSourceErrored(p: __Pipe, e: unknown): void {
  if (!p.preventAbort) shutdownWithAnAction(p, (): Promise<unknown> => __wsAbort(p.dest, e), true, e);
  else shutdown(p, true, e);
}

function onDestErrored(p: __Pipe, e: unknown): void {
  if (!p.preventCancel) shutdownWithAnAction(p, (): Promise<unknown> => __rsCancel(p.source, e), true, e);
  else shutdown(p, true, e);
}

function onSourceClosed(p: __Pipe): void {
  if (!p.preventClose) shutdownWithAnAction(p, (): Promise<unknown> => __wsWriterCloseWithErrorPropagation(p.writer), false, undefined);
  else shutdown(p, false, undefined);
}
