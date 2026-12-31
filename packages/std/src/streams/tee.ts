import { Uint8Array as __RtUint8Array, __viewByteOffset } from "../binary/buffer.js";
import { __cloneBuffer } from "../collections/dataview.js";
import { __viewBuffer, __viewByteLength } from "../binary/buffer-codec.js";
import { Promise, __queueMicrotask } from "../async/promise.js";
import { __ReadRequest, __sNewPromise, __sResolve, __sResolved, __sUpon } from "./stream-util.js";
import {
  __Source, ReadableStream, ReadableStreamDefaultReader, __rsDefaultReaderRelease, __rsDefaultReaderRead,
  __rsCancel, ReadableStreamDefaultController, __rsCreate, __rsControllerClose, __rsControllerEnqueue, __rsControllerError,
  ReadableByteStreamController, __rbsCreate, __rbsFinish, __rbsEnqueue, __rbsError, __rbsRespondWithNewView,
} from "./readable.js";
import { __ReadIntoRequest, ReadableStreamBYOBReader, __rsBYOBReaderRead, __rsBYOBReaderRelease } from "./byob.js";
import { __rbsGetBYOBRequest } from "./byte-controller.js";

// ---- tee (§4.9.1 ReadableStreamDefaultTee) ------------------------------------------------------

class __TeeBranches {
  reading = false;
  canceled1 = false;
  canceled2 = false;
  reason1: unknown = undefined;
  reason2: unknown = undefined;
  branch1: ReadableStream<unknown> | null = null;
  branch2: ReadableStream<unknown> | null = null;
  cancelPromise: Promise<unknown> = __sNewPromise();
  constructor(public stream: ReadableStream<unknown>) {}

  cancel(second: boolean, reason: unknown): Promise<unknown> {
    if (second) {
      this.canceled2 = true;
      this.reason2 = reason;
    } else {
      this.canceled1 = true;
      this.reason1 = reason;
    }
    if (this.canceled1 && this.canceled2) __sResolve(this.cancelPromise, __rsCancel(this.stream, [this.reason1, this.reason2]));
    return this.cancelPromise;
  }
}

class __TeeState extends __TeeBranches {
  readAgain = false;
  request: __TeeReadRequest | null = null;
  constructor(stream: ReadableStream<unknown>, public reader: ReadableStreamDefaultReader<unknown>) {
    super(stream);
  }
}

function __teePull(t: __TeeState): Promise<unknown> {
  if (t.reading) {
    t.readAgain = true;
    return __sResolved(undefined);
  }
  t.reading = true;
  let rr = t.request;
  if (rr === null) {
    rr = new __TeeReadRequest(t);
    t.request = rr;
  }
  __rsDefaultReaderRead(t.reader, rr);
  return __sResolved(undefined);
}

class __TeeReadRequest extends __ReadRequest {
  constructor(public t: __TeeState) {
    super();
  }
  chunk(chunk: unknown): void {
    const t = this.t;
    // a microtask, so that errors detected through reader.[[closedPromise]] win over chunks
    __queueMicrotask((): void => {
      t.readAgain = false;
      if (!t.canceled1) __rsControllerEnqueue(t.branch1!.__controller!, chunk);
      if (!t.canceled2) __rsControllerEnqueue(t.branch2!.__controller!, chunk);
      t.reading = false;
      if (t.readAgain) __teePull(t);
    });
  }
  // WHATWG Streams: the close steps run in the read request itself (a microtask-level reaction); Node defers them with the non-standard
  // process.nextTick (nodejs/node#39758), see tests/wpt/streams/README.md
  close(): void {
    const t = this.t;
    t.reading = false;
    if (!t.canceled1) __rsControllerClose(t.branch1!.__controller!);
    if (!t.canceled2) __rsControllerClose(t.branch2!.__controller!);
    if (!t.canceled1 || !t.canceled2) __sResolve(t.cancelPromise, undefined);
  }
  error(e: unknown): void {
    this.t.reading = false;
  }
}

class __TeeSource extends __Source<ReadableStreamDefaultController<unknown>> {
  constructor(public t: __TeeState, public second: boolean) {
    super();
  }
  start(c: ReadableStreamDefaultController<unknown>): unknown {
    return undefined;
  }
  pull(c: ReadableStreamDefaultController<unknown>): Promise<unknown> {
    return __teePull(this.t);
  }
  cancel(reason: unknown): Promise<unknown> {
    return this.t.cancel(this.second, reason);
  }
}

export function __rsDefaultTee(stream: ReadableStream<unknown>): ReadableStream<unknown>[] {
  const reader = new ReadableStreamDefaultReader<unknown>(stream);
  const t = new __TeeState(stream, reader);
  const b1 = __rsCreate(new __TeeSource(t, false), 1, undefined);
  const b2 = __rsCreate(new __TeeSource(t, true), 1, undefined);
  t.branch1 = b1;
  t.branch2 = b2;
  __sUpon(reader.__closedPromise, null, (r: unknown): unknown => {
    __rsControllerError(b1.__controller!, r);
    __rsControllerError(b2.__controller!, r);
    if (!t.canceled1 || !t.canceled2) __sResolve(t.cancelPromise, undefined);
    return undefined;
  });
  return [b1, b2];
}

// ---- ReadableByteStreamTee (§4.9.1) ------------------------------------------------------------------

class __ByteTeeState extends __TeeBranches {
  byobReader: ReadableStreamBYOBReader | null = null;
  readAgainForBranch1 = false;
  readAgainForBranch2 = false;
  constructor(stream: ReadableStream<unknown>, public reader: ReadableStreamDefaultReader<unknown> | null) {
    super(stream);
  }
}

// forwardReaderError(thisReader): the closed promise of the reader in use when it was set up
function __byteTeeForwardReaderError(t: __ByteTeeState, closed: Promise<unknown>, byob: boolean, current: unknown): void {
  __sUpon(closed, null, (r: unknown): unknown => {
    if ((byob ? t.byobReader : t.reader) !== current) return undefined;
    __rbsError(t.branch1!.__byteController!, r);
    __rbsError(t.branch2!.__byteController!, r);
    if (!t.canceled1 || !t.canceled2) __sResolve(t.cancelPromise, undefined);
    return undefined;
  });
}

// CloneAsUint8Array
function __cloneAsUint8Array(view: unknown): __RtUint8Array {
  const buffer = __cloneBuffer(__viewBuffer(view), __viewByteOffset(view), __viewByteLength(view));
  return new __RtUint8Array(buffer);
}

class __ByteTeeReadRequest extends __ReadRequest {
  constructor(public t: __ByteTeeState) {
    super();
  }
  chunk(chunk: unknown): void {
    const t = this.t;
    __queueMicrotask((): void => {
      t.readAgainForBranch1 = false;
      t.readAgainForBranch2 = false;
      const chunk1 = chunk;
      let chunk2 = chunk;
      if (!t.canceled1 && !t.canceled2) {
        try {
          chunk2 = __cloneAsUint8Array(chunk);
        } catch (e) {
          __rbsError(t.branch1!.__byteController!, e);
          __rbsError(t.branch2!.__byteController!, e);
          __sResolve(t.cancelPromise, __rsCancel(t.stream, e));
          return;
        }
      }
      if (!t.canceled1) __rbsEnqueue(t.branch1!.__byteController!, chunk1);
      if (!t.canceled2) __rbsEnqueue(t.branch2!.__byteController!, chunk2);
      t.reading = false;
      if (t.readAgainForBranch1) __byteTeePull(t, false);
      else if (t.readAgainForBranch2) __byteTeePull(t, true);
    });
  }
  close(): void {
    const t = this.t;
    t.reading = false;
    const c1 = t.branch1!.__byteController!;
    const c2 = t.branch2!.__byteController!;
    if (!t.canceled1) __rbsFinish(c1, undefined);
    if (!t.canceled2) __rbsFinish(c2, undefined);
    if (!t.canceled1 || !t.canceled2) __sResolve(t.cancelPromise, undefined);
  }
  error(e: unknown): void {
    this.t.reading = false;
  }
}

class __ByteTeeReadIntoRequest extends __ReadIntoRequest {
  constructor(public t: __ByteTeeState, public forBranch2: boolean) {
    super();
  }
  chunk(chunk: unknown): void {
    const t = this.t;
    const forBranch2 = this.forBranch2;
    __queueMicrotask((): void => {
      t.readAgainForBranch1 = false;
      t.readAgainForBranch2 = false;
      const byobCanceled = forBranch2 ? t.canceled2 : t.canceled1;
      const otherCanceled = forBranch2 ? t.canceled1 : t.canceled2;
      const byobBranch = forBranch2 ? t.branch2! : t.branch1!;
      const otherBranch = forBranch2 ? t.branch1! : t.branch2!;
      if (!otherCanceled) {
        let cloned: __RtUint8Array;
        try {
          cloned = __cloneAsUint8Array(chunk);
        } catch (e) {
          __rbsError(byobBranch.__byteController!, e);
          __rbsError(otherBranch.__byteController!, e);
          __sResolve(t.cancelPromise, __rsCancel(t.stream, e));
          return;
        }
        if (!byobCanceled) __rbsRespondWithNewView(byobBranch.__byteController!, chunk);
        __rbsEnqueue(otherBranch.__byteController!, cloned);
      } else if (!byobCanceled) {
        __rbsRespondWithNewView(byobBranch.__byteController!, chunk);
      }
      t.reading = false;
      if (t.readAgainForBranch1) __byteTeePull(t, false);
      else if (t.readAgainForBranch2) __byteTeePull(t, true);
    });
  }
  close(chunk: unknown): void {
    const t = this.t;
    const forBranch2 = this.forBranch2;
    t.reading = false;
    const byobCanceled = forBranch2 ? t.canceled2 : t.canceled1;
    const otherCanceled = forBranch2 ? t.canceled1 : t.canceled2;
    const byobBranch = forBranch2 ? t.branch2! : t.branch1!;
    const otherBranch = forBranch2 ? t.branch1! : t.branch2!;
    if (!byobCanceled) __rbsFinish(byobBranch.__byteController!, chunk);
    if (!otherCanceled) __rbsFinish(otherBranch.__byteController!, undefined);
    if (!byobCanceled || !otherCanceled) __sResolve(t.cancelPromise, undefined);
  }
  error(e: unknown): void {
    this.t.reading = false;
  }
}

function __byteTeePullWithDefaultReader(t: __ByteTeeState): void {
  const br = t.byobReader;
  if (br !== null) {
    __rsBYOBReaderRelease(br);
    t.byobReader = null;
    const reader = new ReadableStreamDefaultReader<unknown>(t.stream);
    t.reader = reader;
    __byteTeeForwardReaderError(t, reader.__closedPromise, false, reader);
  }
  __rsDefaultReaderRead(t.reader!, new __ByteTeeReadRequest(t));
}

function __byteTeePullWithBYOBReader(t: __ByteTeeState, view: unknown, forBranch2: boolean): void {
  const r = t.reader;
  if (r !== null) {
    __rsDefaultReaderRelease(r);
    t.reader = null;
    const br = new ReadableStreamBYOBReader(t.stream);
    t.byobReader = br;
    __byteTeeForwardReaderError(t, br.__closedPromise, true, br);
  }
  __rsBYOBReaderRead(t.byobReader!, view, 1, new __ByteTeeReadIntoRequest(t, forBranch2));
}

function __byteTeePull(t: __ByteTeeState, forBranch2: boolean): Promise<unknown> {
  if (t.reading) {
    if (forBranch2) t.readAgainForBranch2 = true;
    else t.readAgainForBranch1 = true;
    return __sResolved(undefined);
  }
  t.reading = true;
  const branch = forBranch2 ? t.branch2! : t.branch1!;
  const byobRequest = __rbsGetBYOBRequest(branch.__byteController!);
  if (byobRequest === null) __byteTeePullWithDefaultReader(t);
  else __byteTeePullWithBYOBReader(t, byobRequest.__view, forBranch2);
  return __sResolved(undefined);
}

class __ByteTeeSource extends __Source<ReadableByteStreamController> {
  constructor(public t: __ByteTeeState, public second: boolean) {
    super();
  }
  start(c: ReadableByteStreamController): unknown {
    return undefined;
  }
  pull(c: ReadableByteStreamController): Promise<unknown> {
    return __byteTeePull(this.t, this.second);
  }
  cancel(reason: unknown): Promise<unknown> {
    return this.t.cancel(this.second, reason);
  }
}

export function __rbsTee(stream: ReadableStream<unknown>): ReadableStream<unknown>[] {
  const reader = new ReadableStreamDefaultReader<unknown>(stream);
  const t = new __ByteTeeState(stream, reader);
  t.branch1 = __rbsCreate(new __ByteTeeSource(t, false), 0);
  t.branch2 = __rbsCreate(new __ByteTeeSource(t, true), 0);
  __byteTeeForwardReaderError(t, reader.__closedPromise, false, reader);
  return [t.branch1!, t.branch2!];
}
