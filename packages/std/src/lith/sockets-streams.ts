// The two streams of a socket: of a connection that is open, or of one still being made.
import type { SocketConnection } from "lith:internal:system";
import { __watchNativeEnd } from "../fs/native-io.js";
import { WritableStream as __WritableStream, __wsClose, __wsCloseQueuedOrInFlight } from "../streams/writable.js";
import { formatEndpoint } from "./sockets-address.js";
import type { SocketInfo, SocketPeerIdentity } from "./sockets.js";

export function toBytes(source: BufferSource): Uint8Array {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  if (ArrayBuffer.isView(source)) {
    const view = source as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  throw new TypeError("Expected a BufferSource");
}

export function infoFromConnection(conn: SocketConnection): SocketInfo {
  const uid = conn.peerUid();
  const pid = conn.peerPid();
  const sid = conn.peerSid();
  const peer: SocketPeerIdentity | undefined =
    uid !== undefined || pid !== undefined || sid !== undefined
      ? {
          ...(uid !== undefined ? { uid } : {}),
          ...(pid !== undefined ? { pid } : {}),
          ...(sid !== undefined ? { sid } : {}),
        }
      : undefined;
  const alpn = conn.alpn();
  const localAddress = formatEndpoint(conn.localAddress(), conn.localPort());
  const remoteAddress = formatEndpoint(conn.remoteAddress(), conn.remotePort());
  return {
    ...(remoteAddress !== undefined ? { remoteAddress } : {}),
    ...(localAddress !== undefined ? { localAddress } : {}),
    ...(alpn !== "" ? { alpn } : {}),
    ...(peer !== undefined ? { peer } : {}),
  };
}

export interface NativePair {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
}

export interface SocketStreams extends NativePair {
  readonly opened: Promise<SocketInfo>;
  readonly closed: Promise<void>;
  readonly close: () => Promise<void>;
  readonly takeNativeIfUntouched: () => Promise<NativePair | null>;
}

export function createImmediateSocketStreams(
  nativeReadable: ReadableStream<Uint8Array>,
  nativeWritable: WritableStream<Uint8Array>,
  allowHalfOpen: boolean,
  info: SocketInfo = {},
): SocketStreams {
  const { promise: closed, resolve: closeResolve, reject: closeReject } = Promise.withResolvers<void>();
  let settled = false;
  const finishOk = (): void => {
    if (!settled) {
      settled = true;
      closeResolve();
    }
  };
  const finishErr = (e: unknown): void => {
    if (!settled) {
      settled = true;
      closeReject(e);
    }
  };
  closed.catch(() => undefined);
  const sink = nativeWritable as unknown as __WritableStream<unknown>;
  // also under a writer of the user, whose later writes must fail
  const shut = (): Promise<void> => new Promise<void>((done) => {
    if (__wsCloseQueuedOrInFlight(sink)) done();
    else __wsClose(sink).then(() => done(), () => done());
  });
  let closing = false;
  const close = async (): Promise<void> => {
    if (!closing) {
      closing = true;
      try {
        if (!nativeReadable.locked) await nativeReadable.cancel();
      } catch {
        // ignore cancel errors during close
      }
      await shut();
      finishOk();
    }
    // `closed` tells how the connection ended; closing a failed one is no second failure
    return closed.catch(() => undefined);
  };

  // The peer has ended its side: unless the socket is half-open, ours follows, also under a writer of the user.
  __watchNativeEnd(nativeReadable as ReadableStream<unknown>, (error: unknown): void => {
    if (error !== undefined) return finishErr(error);
    if (!allowHalfOpen) shut().then(finishOk);
  });
  return {
    readable: nativeReadable,
    writable: nativeWritable,
    opened: Promise.resolve(info),
    closed,
    close,
    takeNativeIfUntouched: async () => {
      if (closing || nativeReadable.locked || nativeWritable.locked) return null;
      finishOk();
      return { readable: nativeReadable, writable: nativeWritable };
    },
  };
}

export function createDeferredSocketStreams(made: Promise<SocketConnection>, allowHalfOpen: boolean): SocketStreams {
  const connecting = made.then((conn) => ({
    readable: conn.readable()!,
    writable: conn.writable()!,
    info: infoFromConnection(conn),
  }));
  const { promise: closed, resolve: closeResolve, reject: closeReject } = Promise.withResolvers<void>();
  let closedSettled = false;
  const finishOk = (): void => {
    if (!closedSettled) {
      closedSettled = true;
      closeResolve();
    }
  };
  const finishErr = (e: unknown): void => {
    if (!closedSettled) {
      closedSettled = true;
      closeReject(e);
    }
  };

  let readTouched = false;
  let writeTouched = false;
  let handedOff = false;
  let closing = false;
  let innerReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let innerWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
  let readDone = false;
  let writeDone = false;

  const checkBothEnded = (): void => {
    if (readDone && writeDone) finishOk();
  };

  const opened = connecting.then(
    (res) => res.info,
    (err) => {
      finishErr(err);
      throw err;
    },
  );
  // Prevent unhandled rejection when caller observes streams instead of `socket.opened`.
  opened.catch(() => undefined);
  closed.catch(() => undefined);

  const ensureReader = async (): Promise<ReadableStreamDefaultReader<Uint8Array>> => {
    if (innerReader !== null) return innerReader;
    const res = await connecting;
    if (handedOff) throw new TypeError("Socket streams were upgraded or handed off");
    if (closing) {
      await res.readable.cancel();
      throw new TypeError("Socket is closed");
    }
    innerReader = res.readable.getReader();
    return innerReader;
  };

  const ensureWriter = async (): Promise<WritableStreamDefaultWriter<Uint8Array>> => {
    if (innerWriter !== null) return innerWriter;
    const res = await connecting;
    if (handedOff) throw new TypeError("Socket streams were upgraded or handed off");
    if (closing) {
      await res.writable.abort();
      throw new TypeError("Socket is closed");
    }
    innerWriter = res.writable.getWriter();
    return innerWriter;
  };

  const readable = new ReadableStream<Uint8Array>({
    type: "bytes",
    async pull(controller) {
      readTouched = true;
      let reader: ReadableStreamDefaultReader<Uint8Array>;
      try {
        reader = await ensureReader();
      } catch (e) {
        readDone = true;
        finishErr(e);
        controller.error(e);
        return;
      }
      const { value, done } = await reader.read().catch((e: unknown) => {
        finishErr(e);
        throw e;
      });
      if (done) {
        readDone = true;
        controller.close();
        if (controller.byobRequest !== null) controller.byobRequest.respond(0);
        if (!allowHalfOpen && !writeDone) {
          writeDone = true;
          try {
            const w = await ensureWriter();
            await w.close();
          } catch {
            // peer already closed
          }
        }
        checkBothEnded();
        return;
      }
      controller.enqueue(value);
    },
    async cancel(reason) {
      readTouched = true;
      readDone = true;
      try {
        const res = await connecting;
        if (innerReader !== null) await innerReader.cancel(reason);
        else if (!handedOff && !res.readable.locked) await res.readable.cancel(reason);
      } catch {
        // connection failed
      }
      checkBothEnded();
    },
  });

  const writable = new WritableStream<Uint8Array>({
    async write(chunk) {
      writeTouched = true;
      const bytes = chunk instanceof Uint8Array ? chunk : toBytes(chunk as BufferSource);
      try {
        const writer = await ensureWriter();
        await writer.write(bytes);
      } catch (e) {
        writeDone = true;
        finishErr(e);
        throw e;
      }
    },
    async close() {
      writeTouched = true;
      writeDone = true;
      try {
        const writer = await ensureWriter();
        await writer.close();
      } catch (e) {
        finishErr(e);
        throw e;
      }
      checkBothEnded();
    },
    async abort(reason) {
      writeTouched = true;
      writeDone = true;
      try {
        const res = await connecting;
        if (innerWriter !== null) await innerWriter.abort(reason);
        else if (!handedOff && !res.writable.locked) await res.writable.abort(reason);
      } catch {
        // connection failed
      }
      checkBothEnded();
    },
  });

  const close = async (): Promise<void> => {
    if (closing) return closed.catch(() => undefined);
    closing = true;
    readDone = true;
    writeDone = true;
    try {
      const res = await connecting;
      if (!handedOff) {
        try {
          if (innerReader !== null) await innerReader.cancel();
          else if (!res.readable.locked) await res.readable.cancel();
        } catch {
          // ignore
        }
        try {
          if (innerWriter !== null) await innerWriter.close();
          else if (!res.writable.locked) await res.writable.close();
        } catch {
          // ignore
        }
      }
      finishOk();
    } catch {
      // finishErr already called by connecting failure
    }
    return closed.catch(() => undefined);
  };

  const takeNativeIfUntouched = async (): Promise<NativePair | null> => {
    if (closing || handedOff || readTouched || writeTouched || readable.locked || writable.locked) {
      return null;
    }
    handedOff = true;
    const res = await connecting;
    if (closing || readTouched || writeTouched || readable.locked || writable.locked) {
      handedOff = false;
      return null;
    }
    finishOk();
    return { readable: res.readable, writable: res.writable };
  };

  return { readable, writable, opened, closed, close, takeNativeIfUntouched };
}
