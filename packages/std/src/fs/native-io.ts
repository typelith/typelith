// StreamKernel owns the endpoint. Built-in runtime streams cross as an Opaque
// handle; external native-module streams (BESIDE_RUNTIME = false) cross as an
// operation function `(op, value?, callback?) => unknown` sharing ops 0..5.
import { is, str } from "lith:internal:core";
import {
  type Opaque,
  ioAbort,
  ioBridgeReadable,
  ioBridgeWritable,
  ioCancel,
  ioClose,
  ioPull,
  ioTakeHandoff,
  ioWrite,
} from "lith:internal:system";
import type { Bytes } from "lith:internal:runtime";
import { Uint8Array as RtUint8Array, __bufferFromBytes, __viewByteOffset } from "../binary/buffer.js";
import { Console$error } from "../text/console.js";
import { __rt_toString } from "../values/core.js";
import { TypeError } from "../values/errors.js";
import { Promise } from "../async/promise.js";
import { __sRejected, __sResolved, __sSetHandled } from "../streams/stream-util.js";
import {
  R_READABLE, ReadableByteStreamController, ReadableStream, ReadableStreamDefaultController, __isReadableStream,
  __Source, __rbsFinish, __rbsCreate, __rbsEnqueue, __rbsError, __rbsPullDone, __rbsRespondWithNewView,
  __rsControllerClose, __rsControllerEnqueue, __rsControllerError, __rsControllerPullDone, __rsCreate,
} from "../streams/readable.js";
import {
  WritableStream, WritableStreamDefaultController, __WritableSink, __isWritableStream, __wsCreate, __wsSinkCloseDone,
  __wsSinkCloseFailed, __wsSinkTaken, __wsSinkWriteDone, __wsSinkWriteFailed,
} from "../streams/writable.js";

// callback statuses (lith-io stream/outbound.rs)
const VALUE = 0;
const END = 1;
const ERROR = 2;
const ACK = 3;

// function-link operation codes (lith-io stream/outbound.rs)
const OP_PULL = 0;
const OP_WRITE = 1;
const OP_CLOSE = 2;
const OP_ABORT = 3;
const OP_CANCEL = 4;
const OP_TAKE_HANDOFF = 5;

type __LinkFn = (op: number, value?: unknown, callback?: unknown) => unknown;
type __NativeLink = Opaque | __LinkFn;
type __ErrorMap = (e: unknown) => unknown;

function __linkPull(link: __NativeLink, view: unknown, cb: unknown): void {
  if (is.function(link)) (link as __LinkFn)(OP_PULL, view, cb);
  else ioPull(link as Opaque, view, cb);
}

function __linkWrite(link: __NativeLink, chunk: unknown, cb: unknown): void {
  if (is.function(link)) (link as __LinkFn)(OP_WRITE, chunk, cb);
  else ioWrite(link as Opaque, chunk, cb);
}

function __linkClose(link: __NativeLink, cb: unknown): void {
  if (is.function(link)) (link as __LinkFn)(OP_CLOSE, undefined, cb);
  else ioClose(link as Opaque, cb);
}

function __linkAbort(link: __NativeLink, reason: unknown): boolean {
  if (is.function(link)) return (link as __LinkFn)(OP_ABORT, reason) as boolean;
  return ioAbort(link as Opaque, reason);
}

function __linkCancel(link: __NativeLink): void {
  if (is.function(link)) (link as __LinkFn)(OP_CANCEL, undefined);
  else ioCancel(link as Opaque);
}

function __linkTakeHandoff(link: __NativeLink): number {
  if (is.function(link)) return (link as __LinkFn)(OP_TAKE_HANDOFF) as number;
  return ioTakeHandoff(link as Opaque);
}

function __mapped(map: __ErrorMap | null, e: unknown): unknown {
  return map === null ? e : map(e);
}

// A reason that cannot reach Rust (a Rust producer takes none; a consumer without an abort hook) is logged, not dropped.
function __logReason(what: string, reason: unknown): void {
  if (is.undefined(reason)) return;
  Console$error(str.concat(str.concat(str.concat("lith: ", what), ": the reason does not reach Rust: "), __rt_toString(reason)));
}

function __bytesChunk(value: unknown): RtUint8Array {
  return new RtUint8Array(__bufferFromBytes(value as Bytes));
}

// ---- Stream<T> → an item ReadableStream (AsyncIterable<T>) ------------------------------------------------------

class __NativeItemSource extends __Source<ReadableStreamDefaultController<unknown>> {
  link: __NativeLink;
  map: __ErrorMap | null;
  controller: ReadableStreamDefaultController<unknown> | null;
  answer: (status: unknown, value: unknown, count: unknown) => void;
  constructor(link: __NativeLink) {
    super();
    this.link = link;
    this.map = null;
    this.controller = null;
    this.answer = (status: unknown, value: unknown, count: unknown): void => {
      const c = this.controller!;
      const s = status as number;
      if (s === VALUE) {
        __rsControllerEnqueue(c, value);
        __rsControllerPullDone(c);
      } else if (s === END) {
        __rsControllerClose(c);
      } else {
        __rsControllerError(c, __mapped(this.map, value));
      }
    };
  }
  start(c: ReadableStreamDefaultController<unknown>): unknown {
    this.controller = c;
    return undefined;
  }
  pull(c: ReadableStreamDefaultController<unknown>): Promise<unknown> | null {
    try {
      __linkPull(this.link, undefined, this.answer);
    } catch (e) {
      return __sRejected(e);
    }
    return null;
  }
  cancel(reason: unknown): Promise<unknown> {
    try {
      __linkCancel(this.link);
    } catch (e) {
      return __sRejected(e);
    }
    __logReason("a native stream was cancelled", reason);
    return __sResolved(undefined);
  }
}

// ---- Reader → a byte ReadableStream -------------------------------------------------------------------------

export class __NativeByteSource extends __Source<ReadableByteStreamController> {
  done: (() => void) | null = null;
  // Told once that the source has reached its end, or with what error it failed.
  ended: ((error: unknown) => void) | null = null;
  end(error: unknown): void {
    const ended = this.ended;
    this.ended = null;
    this.finish();
    if (ended !== null) ended(error);
  }
  finish(): void {
    const done = this.done;
    this.done = null;
    if (done !== null) done();
  }
  link: __NativeLink;
  map: __ErrorMap | null;
  controller: ReadableByteStreamController | null;
  // the BYOB request's offset of the read in flight (-1: default read)
  offset: number;
  answer: (status: unknown, value: unknown, count: unknown) => void;
  constructor(link: __NativeLink) {
    super();
    this.link = link;
    this.map = null;
    this.controller = null;
    this.offset = -1;
    this.answer = (status: unknown, value: unknown, count: unknown): void => {
      const c = this.controller!;
      const s = status as number;
      const offset = this.offset;
      this.offset = -1;
      if (s === ERROR) {
        const error = __mapped(this.map, value);
        this.end(error);
        __rbsError(c, error);
        return;
      }
      if (s === END) {
        this.end(undefined);
        __rbsFinish(c, undefined);
        return;
      }
      if (offset < 0) {
        // a default read: Rust's buffer, adopted
        __rbsEnqueue(c, __bytesChunk(value));
        __rbsPullDone(c);
        return;
      }
      // a BYOB read: the request's own buffer, back from Rust with `count` bytes filled (0: the end)
      const n = count as number;
      const filled = new RtUint8Array(__bufferFromBytes(value as Bytes), offset, n);
      if (n === 0) {
        this.end(undefined);
        __rbsFinish(c, filled);
        return;
      }
      __rbsRespondWithNewView(c, filled);
      __rbsPullDone(c);
    };
  }
  start(c: ReadableByteStreamController): unknown {
    this.controller = c;
    return undefined;
  }
  pull(c: ReadableByteStreamController): Promise<unknown> | null {
    const request = c.byobRequest;
    const view = request === null ? null : request.view;
    try {
      this.offset = view === null ? -1 : __viewByteOffset(view);
      // Rust takes the view's buffer (detached here) and fills it on its own thread
      __linkPull(this.link, view === null ? undefined : view, this.answer);
    } catch (e) {
      this.end(e);
      return __sRejected(e);
    }
    return null;
  }
  cancel(reason: unknown): Promise<unknown> {
    this.finish();
    try {
      __linkCancel(this.link);
    } catch (e) {
      return __sRejected(e);
    }
    __logReason("a native byte stream was cancelled", reason);
    return __sResolved(undefined);
  }
}

// ---- Sink<T> / Writer → a WritableStream ------------------------------------------------------------------------

export class __NativeSink extends __WritableSink {
  link: __NativeLink;
  bytes: boolean;
  map: __ErrorMap | null;
  controller: WritableStreamDefaultController<unknown> | null;
  written: (status: unknown, value: unknown, count: unknown) => void;
  closed: (status: unknown, value: unknown, count: unknown) => void;
  constructor(link: __NativeLink, bytes: boolean) {
    super();
    this.link = link;
    this.bytes = bytes;
    this.map = null;
    this.controller = null;
    this.written = (status: unknown, value: unknown, count: unknown): void => {
      const c = this.controller!;
      if ((status as number) === ACK) __wsSinkWriteDone(c);
      else __wsSinkWriteFailed(c, __mapped(this.map, value));
    };
    this.closed = (status: unknown, value: unknown, count: unknown): void => {
      const stream = this.controller!.__stream;
      if ((status as number) === ACK) __wsSinkCloseDone(stream);
      else __wsSinkCloseFailed(stream, __mapped(this.map, value));
    };
  }
  start(c: WritableStreamDefaultController<unknown>): unknown {
    this.controller = c;
    return undefined;
  }
  write(chunk: unknown, c: WritableStreamDefaultController<unknown>): Promise<unknown> | null {
    if (this.bytes && !(chunk instanceof RtUint8Array)) return __sRejected(new TypeError("This stream accepts only Uint8Array chunks"));
    try {
      // StreamKernel reserves the byte budget for each write window
      __linkWrite(this.link, chunk, this.written);
    } catch (e) {
      return __sRejected(__mapped(this.map, e));
    }
    return null;
  }
  close(): Promise<unknown> | null {
    try {
      __linkClose(this.link, this.closed);
    } catch (e) {
      return __sRejected(__mapped(this.map, e));
    }
    return null;
  }
  abort(reason: unknown): Promise<unknown> {
    let reached = false;
    try {
      reached = __linkAbort(this.link, reason);
    } catch (e) {
      return __sRejected(e);
    }
    if (!reached) __logReason("a native writable stream was aborted", reason);
    return __sResolved(undefined);
  }
}

export function __peekNativeReadHandoffable(stream: ReadableStream<unknown>): __NativeByteSource | null {
  if (stream.__reader !== null || stream.__state !== R_READABLE || stream.__disturbed) return null;
  const bc = stream.__byteController;
  if (bc === null || bc.__queueTotalSize !== 0 || bc.__pendingPullIntos.length !== 0 || bc.__closeRequested) return null;
  const source = bc.__source;
  if (!(source instanceof __NativeByteSource) || source.map !== null || source.offset >= 0) return null;
  return source;
}

export function __peekNativeWriteHandoffable(stream: WritableStream<unknown>): __NativeSink | null {
  if (
    stream.__writer !== null ||
    stream.__state !== 0 ||
    stream.__inFlightWriteRequest !== null ||
    stream.__closeRequest !== null ||
    stream.__inFlightCloseRequest !== null ||
    stream.__pendingAbortRequest !== null
  ) {
    return null;
  }
  const c = stream.__controller;
  if (c === null || c.__queue.head < c.__queue.values.length) return null;
  const sink = c.__sink;
  if (!(sink instanceof __NativeSink) || !sink.bytes || sink.map !== null) return null;
  return sink;
}

export function __takeSourceHandoff(source: __NativeByteSource): number {
  return __linkTakeHandoff(source.link);
}

export function __takeSinkHandoff(sink: __NativeSink): number {
  return __linkTakeHandoff(sink.link);
}

/**
 * Acquires `(readId, writeId)` handoff tickets for any `{ readable, writable }` pair:
 * extracts native `Reader` / `Writer` endpoints directly via op `5` when idle, and
 * falls back to a Tokio duplex bridge for custom JS streams (`TransformStream`, etc.).
 */
export function __acquireStreamPairHandoffs(
  readable: ReadableStream<unknown>,
  writable: WritableStream<unknown>,
): { readId: number; writeId: number } {
  if (!__isReadableStream(readable) || !__isWritableStream(writable)) {
    throw new TypeError("Expected a ReadableWritablePair of ReadableStream and WritableStream");
  }
  if (readable.locked) throw new TypeError("ReadableStream is already locked");
  if (writable.locked) throw new TypeError("WritableStream is already locked");

  let readId = 0;
  const nativeRead = __peekNativeReadHandoffable(readable);
  if (nativeRead !== null) {
    readId = __takeSourceHandoff(nativeRead);
    if (readId !== 0) {
      readable.__disturbed = true;
      __rbsFinish(readable.__byteController!, undefined);
    }
  }
  if (readId === 0) {
    const bridge = ioBridgeReadable();
    readId = bridge.id;
    const sink = bridge.writable()! as unknown as WritableStream<unknown>;
    __sSetHandled(readable.pipeTo(sink));
  }

  let writeId = 0;
  const nativeWrite = __peekNativeWriteHandoffable(writable);
  if (nativeWrite !== null) {
    writeId = __takeSinkHandoff(nativeWrite);
    if (writeId !== 0) {
      __wsSinkTaken(writable);
    }
  }
  if (writeId === 0) {
    const bridge = ioBridgeWritable();
    writeId = bridge.id;
    const src = bridge.readable()! as unknown as ReadableStream<unknown>;
    __sSetHandled(src.pipeTo(writable));
  }

  return { readId, writeId };
}

// Calls `ended` once the native byte source of `stream` reaches its end or fails.
export function __watchNativeEnd(stream: ReadableStream<unknown>, ended: (error: unknown) => void): void {
  const source = stream.__byteController?.__source;
  if (source instanceof __NativeByteSource) source.ended = ended;
}

// Error mapping for a stream made by a native export (HTTP bodies: "terminated").
export function __mapNativeErrors(stream: unknown, map: __ErrorMap, done: (() => void) | null = null): void {
  if (__isReadableStream(stream)) {
    const bc = stream.__byteController;
    const source = bc !== null ? bc.__source : null;
    if (source instanceof __NativeByteSource) { source.map = map; source.done = done; }
    const c = stream.__controller;
    const items = c !== null ? c.__source : null;
    if (items instanceof __NativeItemSource) items.map = map;
  } else if (__isWritableStream(stream)) {
    const c = stream.__controller;
    const sink = c !== null ? c.__sink : null;
    if (sink instanceof __NativeSink) sink.map = map;
  }
}

// Error a byte stream made by a native export now (fetch's abort signal): the Rust producer is dropped at once and a
// read in flight rejects with `e`, not with the producer's own error.
export function __errorNativeStream(stream: unknown, e: unknown): void {
  if (!__isReadableStream(stream)) return;
  const bc = stream.__byteController;
  if (bc === null) return;
  const source = bc.__source;
  if (source instanceof __NativeByteSource) {
    try {
      __linkCancel(source.link);
    } catch (error) {
      // already ended: nothing to drop
    }
    source.offset = -1;
  }
  __rbsError(bc, e);
}

// Option<T> encodes an absent endpoint as undefined.
export function __rt_nativeStream(link: unknown): unknown {
  return link === undefined ? undefined : __rsCreate(new __NativeItemSource(link as __NativeLink), 0, undefined);
}

export function __rt_nativeReader(link: unknown): unknown {
  return link === undefined ? undefined : __rbsCreate(new __NativeByteSource(link as __NativeLink), 0);
}

export function __rt_nativeSink(link: unknown): unknown {
  return link === undefined ? undefined : __wsCreate(new __NativeSink(link as __NativeLink, false), 1, undefined);
}

export function __rt_nativeWriter(link: unknown): unknown {
  return link === undefined ? undefined : __wsCreate(new __NativeSink(link as __NativeLink, true), 1, undefined);
}
