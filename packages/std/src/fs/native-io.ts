// StreamKernel owns the endpoint. The native result stub wraps its opaque
// handle once. Each operation settles through its ONCE callback.
import { is, str } from "lith:internal:core";
import { type Opaque, ioAbort, ioCancel, ioClose, ioPull, ioWrite } from "lith:internal:system";
import type { Bytes } from "lith:internal:runtime";
import { Uint8Array as RtUint8Array, __bufferFromBytes, __viewByteOffset } from "../binary/buffer.js";
import { Console$error } from "../text/console.js";
import { __rt_toString } from "../values/core.js";
import { TypeError } from "../values/errors.js";
import { Promise } from "../async/promise.js";
import { __sRejected, __sResolved } from "../streams/stream-util.js";
import {
  ReadableByteStreamController, ReadableStreamDefaultController, __isReadableStream,
  __Source, __rbsFinish, __rbsCreate, __rbsEnqueue, __rbsError, __rbsPullDone, __rbsRespondWithNewView,
  __rsControllerClose, __rsControllerEnqueue, __rsControllerError, __rsControllerPullDone, __rsCreate,
} from "../streams/readable.js";
import {
  WritableStreamDefaultController, __WritableSink, __isWritableStream, __wsCreate, __wsSinkCloseDone,
  __wsSinkCloseFailed, __wsSinkWriteDone, __wsSinkWriteFailed,
} from "../streams/writable.js";

// callback statuses (lith-io stream/outbound.rs)
const VALUE = 0;
const END = 1;
const ERROR = 2;
const ACK = 3;
type __ErrorMap = (e: unknown) => unknown;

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
  link: Opaque;
  map: __ErrorMap | null;
  controller: ReadableStreamDefaultController<unknown> | null;
  answer: (status: unknown, value: unknown, count: unknown) => void;
  constructor(link: Opaque) {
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
      ioPull(this.link, undefined, this.answer);
    } catch (e) {
      return __sRejected(e);
    }
    return null;
  }
  cancel(reason: unknown): Promise<unknown> {
    try {
      ioCancel(this.link);
    } catch (e) {
      return __sRejected(e);
    }
    __logReason("a native stream was cancelled", reason);
    return __sResolved(undefined);
  }
}

// ---- Reader → a byte ReadableStream -------------------------------------------------------------------------

class __NativeByteSource extends __Source<ReadableByteStreamController> {
  done: (() => void) | null = null;
  finish(): void {
    const done = this.done;
    this.done = null;
    if (done !== null) done();
  }
  link: Opaque;
  map: __ErrorMap | null;
  controller: ReadableByteStreamController | null;
  // the BYOB request's offset of the read in flight (-1: default read)
  offset: number;
  answer: (status: unknown, value: unknown, count: unknown) => void;
  constructor(link: Opaque) {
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
        this.finish();
        __rbsError(c, __mapped(this.map, value));
        return;
      }
      if (s === END) {
        this.finish();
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
        this.finish();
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
      ioPull(this.link, view === null ? undefined : view, this.answer);
    } catch (e) {
      this.finish();
      return __sRejected(e);
    }
    return null;
  }
  cancel(reason: unknown): Promise<unknown> {
    this.finish();
    try {
      ioCancel(this.link);
    } catch (e) {
      return __sRejected(e);
    }
    __logReason("a native byte stream was cancelled", reason);
    return __sResolved(undefined);
  }
}

// ---- Sink<T> / Writer → a WritableStream ------------------------------------------------------------------------

class __NativeSink extends __WritableSink {
  link: Opaque;
  bytes: boolean;
  map: __ErrorMap | null;
  controller: WritableStreamDefaultController<unknown> | null;
  written: (status: unknown, value: unknown, count: unknown) => void;
  closed: (status: unknown, value: unknown, count: unknown) => void;
  constructor(link: Opaque, bytes: boolean) {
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
      ioWrite(this.link, chunk, this.written);
    } catch (e) {
      return __sRejected(__mapped(this.map, e));
    }
    return null;
  }
  close(): Promise<unknown> | null {
    try {
      ioClose(this.link, this.closed);
    } catch (e) {
      return __sRejected(__mapped(this.map, e));
    }
    return null;
  }
  abort(reason: unknown): Promise<unknown> {
    let reached = false;
    try {
      reached = ioAbort(this.link, reason);
    } catch (e) {
      return __sRejected(e);
    }
    if (!reached) __logReason("a native writable stream was aborted", reason);
    return __sResolved(undefined);
  }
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
      ioCancel(source.link);
    } catch (error) {
      // already ended: nothing to drop
    }
    source.offset = -1;
  }
  __rbsError(bc, e);
}

// Option<T> encodes an absent endpoint as undefined.
export function __rt_nativeStream(link: unknown): unknown {
  return link === undefined ? undefined : __rsCreate(new __NativeItemSource(link as Opaque), 0, undefined);
}

export function __rt_nativeReader(link: unknown): unknown {
  return link === undefined ? undefined : __rbsCreate(new __NativeByteSource(link as Opaque), 0);
}

export function __rt_nativeSink(link: unknown): unknown {
  return link === undefined ? undefined : __wsCreate(new __NativeSink(link as Opaque, false), 1, undefined);
}

export function __rt_nativeWriter(link: unknown): unknown {
  return link === undefined ? undefined : __wsCreate(new __NativeSink(link as Opaque, true), 1, undefined);
}
