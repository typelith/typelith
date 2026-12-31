// Web / Cloudflare Workers (`cloudflare:sockets`) and W3C Direct Sockets (`UDPSocket`) networking.
import { internal } from "lith:internal:core";
import {
  Net,
  type SocketConnection,
  type SocketServer,
  type UdpSocketHandle,
} from "lith:internal:system";
import type { DnsServer } from "./dns.js";
import { __encodeDnsServers } from "./dns-util.js";
import { __SocketBase, __SocketListenerBase } from "./sockets-listener.js";
import { __acquireStreamPairHandoffs, __watchNativeEnd } from "../fs/native-io.js";
import { WritableStream as __WritableStream, __wsClose, __wsCloseQueuedOrInFlight } from "../streams/writable.js";

export type SocketAddress =
  | { readonly hostname: string; readonly port: number }
  | { readonly path: string };

export type SecureTransport = "off" | "on" | "starttls";

export interface SocketDnsOptions {
  readonly servers?: readonly (string | DnsServer)[];
}

export interface TlsOptions {
  readonly serverName?: string;
  readonly alpn?: readonly string[];
  readonly ca?: string;
}

export interface SocketOptions {
  readonly secureTransport?: SecureTransport;
  readonly allowHalfOpen?: boolean;
  readonly serverName?: string;
  readonly alpn?: readonly string[];
  readonly ca?: string;
  readonly dns?: SocketDnsOptions;
}

export interface SocketPeerIdentity {
  readonly uid?: number;
  readonly pid?: number;
  readonly sid?: string;
}

export interface SocketInfo {
  readonly remoteAddress?: string;
  readonly localAddress?: string;
  readonly alpn?: string;
  readonly peer?: SocketPeerIdentity;
}

export interface ServerTlsOptions {
  readonly cert: string;
  readonly key: string;
  readonly alpn?: readonly string[];
}

export interface ListenOptions {
  readonly tls?: ServerTlsOptions;
  readonly allowHalfOpen?: boolean;
}

export interface SocketListener extends AsyncIterable<Socket>, AsyncDisposable, Disposable {
  readonly address: string;
  readonly port: number;
  readonly closed: Promise<void>;
  accept(): Promise<Socket>;
  close(): Promise<void>;
}

export interface UDPMessage {
  readonly data: BufferSource;
  readonly remoteAddress?: string;
  readonly remotePort?: number;
}

export interface UDPReceivedMessage {
  readonly data: Uint8Array;
  readonly remoteAddress: string;
  readonly remotePort: number;
}

export interface UDPSocketOptions {
  readonly remoteAddress?: string;
  readonly remotePort?: number;
  readonly localAddress?: string;
  readonly localPort?: number;
  readonly dns?: SocketDnsOptions;
}

export interface UDPSocketOpenInfo {
  readonly readable: ReadableStream<UDPReceivedMessage>;
  readonly writable: WritableStream<UDPMessage>;
  readonly remoteAddress?: string;
  readonly remotePort?: number;
  readonly localAddress?: string;
  readonly localPort?: number;
}

function checkPort(value: number, allowZero: boolean): number {
  const min = allowZero ? 0 : 1;
  if (!(value >= min && value <= 65535 && Number.isInteger(value))) {
    throw new RangeError("Invalid socket port: " + String(value));
  }
  return value;
}

function parseHostPortString(raw: string, allowZeroPort: boolean): { hostname: string; port: number } {
  const text = raw.trim();
  if (text.startsWith("[")) {
    const close = text.indexOf("]");
    if (close < 0 || text[close + 1] !== ":") {
      throw new TypeError("Invalid IPv6 socket address: " + raw);
    }
    const hostname = text.slice(1, close);
    const port = checkPort(Number(text.slice(close + 2)), allowZeroPort);
    if (hostname === "") throw new TypeError("Invalid IPv6 socket address: " + raw);
    return { hostname, port };
  }
  const colon = text.lastIndexOf(":");
  if (colon <= 0 || text.indexOf(":") !== colon) {
    throw new TypeError("Socket address string must be 'hostname:port' or '[ipv6]:port': " + raw);
  }
  const hostname = text.slice(0, colon);
  const port = checkPort(Number(text.slice(colon + 1)), allowZeroPort);
  return { hostname, port };
}

function normalizeAddress(
  address: SocketAddress | string,
  allowZeroPort: boolean,
): { kind: "tcp"; hostname: string; port: number } | { kind: "local"; path: string } {
  if (typeof address === "string") {
    const parsed = parseHostPortString(address, allowZeroPort);
    return { kind: "tcp", hostname: parsed.hostname, port: parsed.port };
  }
  if (address === null || typeof address !== "object") {
    throw new TypeError("Invalid socket address");
  }
  if ("path" in address && typeof address.path === "string") {
    if (address.path === "") throw new TypeError("Socket path cannot be empty");
    return { kind: "local", path: address.path };
  }
  if ("hostname" in address && typeof address.hostname === "string" && "port" in address) {
    if (address.hostname === "") throw new TypeError("Socket hostname cannot be empty");
    return { kind: "tcp", hostname: address.hostname, port: checkPort(address.port, allowZeroPort) };
  }
  throw new TypeError("Expected { hostname, port }, 'hostname:port', or { path }");
}

function isStreamPair(value: unknown): value is ReadableWritablePair<Uint8Array, Uint8Array> {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as { readable?: unknown; writable?: unknown };
  return candidate.readable instanceof ReadableStream && candidate.writable instanceof WritableStream;
}

function formatEndpoint(addr: string, port: number): string | undefined {
  if (addr === "") return undefined;
  if (port === 0) return addr;
  return addr.indexOf(":") >= 0 ? `[${addr}]:${port}` : `${addr}:${port}`;
}

function infoFromConnection(conn: SocketConnection): SocketInfo {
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

function toBytes(source: BufferSource): Uint8Array {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  if (ArrayBuffer.isView(source)) {
    const view = source as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  throw new TypeError("Expected a BufferSource");
}

interface DeferredPair {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  readonly closed: Promise<void>;
  readonly close: () => Promise<void>;
  readonly takeNativeIfUntouched: () => Promise<{ readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> } | null>;
}

function createImmediateSocketStreams(
  nativeReadable: ReadableStream<Uint8Array>,
  nativeWritable: WritableStream<Uint8Array>,
  allowHalfOpen: boolean,
): DeferredPair {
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
  let closing = false;
  const close = async (): Promise<void> => {
    if (closing) return closed;
    closing = true;
    try {
      if (!nativeReadable.locked) await nativeReadable.cancel();
    } catch {
      // ignore cancel errors during close
    }
    try {
      if (!nativeWritable.locked) await nativeWritable.close();
    } catch {
      // ignore close errors during close
    }
    finishOk();
    return closed;
  };

  // The peer has ended its side: unless the socket is half-open, ours follows, also under a writer of the user.
  __watchNativeEnd(nativeReadable as ReadableStream<unknown>, (error: unknown): void => {
    if (error !== undefined) return finishErr(error);
    if (allowHalfOpen) return;
    const sink = nativeWritable as unknown as __WritableStream<unknown>;
    if (__wsCloseQueuedOrInFlight(sink)) return finishOk();
    __wsClose(sink).then(finishOk, finishOk);
  });
  return {
    readable: nativeReadable,
    writable: nativeWritable,
    closed,
    close,
    takeNativeIfUntouched: async () => {
      if (closing || nativeReadable.locked || nativeWritable.locked) return null;
      finishOk();
      return { readable: nativeReadable, writable: nativeWritable };
    },
  };
}

function createDeferredSocketStreams(
  connecting: Promise<{ readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array>; info: SocketInfo }>,
  allowHalfOpen: boolean,
): {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  readonly opened: Promise<SocketInfo>;
  readonly closed: Promise<void>;
  readonly close: () => Promise<void>;
  readonly takeNativeIfUntouched: () => Promise<{ readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> } | null>;
} {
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
    if (closing) return closed;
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
    return closed;
  };

  const takeNativeIfUntouched = async (): Promise<{ readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> } | null> => {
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

export interface Socket extends AsyncDisposable {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  readonly opened: Promise<SocketInfo>;
  readonly closed: Promise<void>;
  readonly upgraded: boolean;
  close(): Promise<void>;
  startTls(options?: TlsOptions): Socket;
}

class SocketImpl extends __SocketBase implements Socket {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  readonly opened: Promise<SocketInfo>;
  readonly closed: Promise<void>;
  readonly upgraded: boolean;
  #closeFn: () => Promise<void>;
  #secureTransport: SecureTransport;
  #allowHalfOpen: boolean;
  #upgradedAlready = false;

  constructor(init: {
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream<Uint8Array>;
    opened: Promise<SocketInfo>;
    closed: Promise<void>;
    close: () => Promise<void>;
    upgraded: boolean;
    secureTransport: SecureTransport;
    defaultHost: string;
    allowHalfOpen: boolean;
    takeNativeIfUntouched: () => Promise<{ readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> } | null>;
  }) {
    super(init.defaultHost, init.upgraded, init.takeNativeIfUntouched);
    this.readable = init.readable;
    this.writable = init.writable;
    this.opened = init.opened;
    this.closed = init.closed;
    this.upgraded = init.upgraded;
    this.#closeFn = init.close;
    this.#secureTransport = init.secureTransport;
    this.#allowHalfOpen = init.allowHalfOpen;
  }

  close(): Promise<void> {
    return this.#closeFn();
  }

  startTls(options?: TlsOptions): Socket {
    if (this.#secureTransport !== "starttls") {
      throw new TypeError("startTls() requires secureTransport: 'starttls'");
    }
    if (this.upgraded || this.#upgradedAlready) {
      throw new TypeError("TLS upgrade already performed on this socket");
    }
    if (this.readable.locked || this.writable.locked) {
      throw new TypeError("Cannot call startTls() while readable or writable is locked");
    }
    this.#upgradedAlready = true;
    const serverName = options?.serverName ?? this.__defaultHost;
    if (serverName === "") {
      throw new TypeError("startTls() requires options.serverName when socket has no hostname");
    }
    const alpn = options?.alpn ? Array.from(options.alpn) : [];
    const ca = options?.ca ?? "";
    const takeNative = this.__takeNativeIfUntouched;

    const upgrading = (async (): Promise<{
      readable: ReadableStream<Uint8Array>;
      writable: WritableStream<Uint8Array>;
      info: SocketInfo;
    }> => {
      const untaken = await takeNative();
      const pair = untaken ?? { readable: this.readable, writable: this.writable };
      const ids = __acquireStreamPairHandoffs(pair.readable as ReadableStream<unknown>, pair.writable as unknown as WritableStream<unknown>);
      const tlsConn = await Net.upgradeTlsSocket(ids.readId, ids.writeId, serverName, alpn, ca);
      return {
        readable: tlsConn.readable()!,
        writable: tlsConn.writable()!,
        info: infoFromConnection(tlsConn),
      };
    })();

    const streams = createDeferredSocketStreams(upgrading, this.#allowHalfOpen);
    return new SocketImpl({
      readable: streams.readable,
      writable: streams.writable,
      opened: streams.opened,
      closed: streams.closed,
      close: streams.close,
      upgraded: true,
      secureTransport: "on",
      defaultHost: serverName,
      allowHalfOpen: this.#allowHalfOpen,
      takeNativeIfUntouched: streams.takeNativeIfUntouched,
    });
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }
}

export function connect(address: SocketAddress | string, options?: SocketOptions): Socket;
export function connect(stream: ReadableWritablePair<Uint8Array, Uint8Array>, options?: SocketOptions): Socket;
export function connect(
  target: SocketAddress | string | ReadableWritablePair<Uint8Array, Uint8Array>,
  options?: SocketOptions,
): Socket {
  const secureTransport: SecureTransport = options?.secureTransport ?? "off";
  if (secureTransport !== "off" && secureTransport !== "on" && secureTransport !== "starttls") {
    throw new TypeError("Invalid secureTransport option: " + String(secureTransport));
  }
  const allowHalfOpen = options?.allowHalfOpen ?? false;

  if (isStreamPair(target)) {
    const defaultHost = options?.serverName ?? "";
    if (secureTransport === "on") {
      if (defaultHost === "") {
        throw new TypeError("connect(stream, { secureTransport: 'on' }) requires options.serverName");
      }
      const alpn = options?.alpn ? Array.from(options.alpn) : [];
      const ca = options?.ca ?? "";
      const ids = __acquireStreamPairHandoffs(target.readable as ReadableStream<unknown>, target.writable as unknown as WritableStream<unknown>);
      const connecting = Net.upgradeTlsSocket(ids.readId, ids.writeId, defaultHost, alpn, ca).then((conn) => ({
        readable: conn.readable()!,
        writable: conn.writable()!,
        info: infoFromConnection(conn),
      }));
      const streams = createDeferredSocketStreams(connecting, allowHalfOpen);
      return new SocketImpl({
        readable: streams.readable,
        writable: streams.writable,
        opened: streams.opened,
        closed: streams.closed,
        close: streams.close,
        upgraded: true,
        secureTransport: "on",
        defaultHost,
        allowHalfOpen,
        takeNativeIfUntouched: streams.takeNativeIfUntouched,
      });
    }

    const immediate = createImmediateSocketStreams(target.readable, target.writable, allowHalfOpen);
    return new SocketImpl({
      readable: immediate.readable,
      writable: immediate.writable,
      opened: Promise.resolve({}),
      closed: immediate.closed,
      close: immediate.close,
      upgraded: false,
      secureTransport,
      defaultHost,
      allowHalfOpen,
      takeNativeIfUntouched: immediate.takeNativeIfUntouched,
    });
  }

  const addr = normalizeAddress(target, false);
  if (addr.kind === "local") {
    if (secureTransport === "on") {
      throw new TypeError("Local IPC sockets do not support secureTransport: 'on' directly; use 'starttls' if needed");
    }
    const connecting = Net.connectLocalSocket(addr.path).then((conn) => ({
      readable: conn.readable()!,
      writable: conn.writable()!,
      info: infoFromConnection(conn),
    }));
    const streams = createDeferredSocketStreams(connecting, allowHalfOpen);
    return new SocketImpl({
      readable: streams.readable,
      writable: streams.writable,
      opened: streams.opened,
      closed: streams.closed,
      close: streams.close,
      upgraded: false,
      secureTransport,
      defaultHost: options?.serverName ?? "",
      allowHalfOpen,
      takeNativeIfUntouched: streams.takeNativeIfUntouched,
    });
  }

  const tls = secureTransport === "on";
  const serverName = options?.serverName ?? addr.hostname;
  const alpn = options?.alpn ? Array.from(options.alpn) : [];
  const ca = options?.ca ?? "";
  const dns = __encodeDnsServers(options?.dns?.servers);
  const connecting = Net.connectSocket(
    addr.hostname,
    addr.port,
    tls,
    serverName,
    alpn,
    ca,
    dns.transports,
    dns.hosts,
    dns.ports,
    dns.serverNames,
    dns.cas,
  ).then((conn) => ({
    readable: conn.readable()!,
    writable: conn.writable()!,
    info: infoFromConnection(conn),
  }));
  const streams = createDeferredSocketStreams(connecting, allowHalfOpen);
  return new SocketImpl({
    readable: streams.readable,
    writable: streams.writable,
    opened: streams.opened,
    closed: streams.closed,
    close: streams.close,
    upgraded: tls,
    secureTransport,
    defaultHost: serverName,
    allowHalfOpen,
    takeNativeIfUntouched: streams.takeNativeIfUntouched,
  });
}

class SocketListenerImpl extends __SocketListenerBase implements SocketListener {
  readonly address: string;
  readonly port: number;
  readonly closed: Promise<void>;
  #handle: SocketServer;
  #allowHalfOpen: boolean;
  #closedFlag = false;
  readonly #closing = Promise.withResolvers<void>();

  constructor(handle: SocketServer, allowHalfOpen: boolean, tls: boolean) {
    super(tls, () => {
      if (this.#closedFlag) return null;
      this.#closedFlag = true;
      this.#closing.resolve();
      return this.#handle;
    });
    this.#handle = handle;
    this.#allowHalfOpen = allowHalfOpen;
    this.address = handle.address();
    this.port = handle.port;
    this.closed = this.#closing.promise;
  }

  async accept(): Promise<Socket> {
    if (this.#closedFlag) throw new Error("SocketListener is closed");
    const conn = await this.#handle.accept();
    const info = infoFromConnection(conn);
    const immediate = createImmediateSocketStreams(conn.readable()!, conn.writable()!, this.#allowHalfOpen);
    return new SocketImpl({
      readable: immediate.readable,
      writable: immediate.writable,
      opened: Promise.resolve(info),
      closed: immediate.closed,
      close: immediate.close,
      upgraded: this.__tls,
      secureTransport: this.__tls ? "on" : "starttls",
      defaultHost: "",
      allowHalfOpen: this.#allowHalfOpen,
      takeNativeIfUntouched: immediate.takeNativeIfUntouched,
    });
  }

  async close(): Promise<void> {
    if (!this.#closedFlag) {
      this.#closedFlag = true;
      this.#handle.close();
      this.#closing.resolve();
    }
    return this.closed;
  }

  [Symbol.dispose](): void {
    void this.close();
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<Socket> {
    while (!this.#closedFlag) {
      let sock: Socket;
      try {
        sock = await this.accept();
      } catch (e) {
        if (this.#closedFlag) return;
        throw e;
      }
      yield sock;
    }
  }
}

export function listen(address: SocketAddress | string, options?: ListenOptions): SocketListener {
  const addr = normalizeAddress(address, true);
  const allowHalfOpen = options?.allowHalfOpen ?? false;
  if (addr.kind === "local") {
    if (options?.tls !== undefined) {
      throw new TypeError("Local IPC listeners do not accept TLS options directly");
    }
    const handle = Net.listenSocketLocal(addr.path);
    return new SocketListenerImpl(handle, allowHalfOpen, false);
  }
  const tls = options?.tls;
  const hasTls = tls !== undefined;
  const cert = tls?.cert ?? "";
  const key = tls?.key ?? "";
  if (hasTls && (cert === "" || key === "")) {
    throw new TypeError("TLS listener requires non-empty PEM cert and key");
  }
  const alpn = tls?.alpn ? Array.from(tls.alpn) : [];
  const handle = Net.listenSocketTcp(addr.hostname, addr.port, hasTls, cert, key, alpn);
  return new SocketListenerImpl(handle, allowHalfOpen, hasTls);
}

export class UDPSocket implements AsyncDisposable {
  readonly opened: Promise<UDPSocketOpenInfo>;
  readonly closed: Promise<void>;
  #handlePromise: Promise<UdpSocketHandle>;
  #closedFlag = false;
  readonly #closing = Promise.withResolvers<void>();
  #closedSettled = false;

  constructor(options?: UDPSocketOptions) {
    const hasRemote = options?.remoteAddress !== undefined || options?.remotePort !== undefined;
    if (hasRemote && (options?.remoteAddress === undefined || options?.remotePort === undefined)) {
      throw new TypeError("UDPSocket requires both remoteAddress and remotePort when connecting to a remote peer");
    }
    const hasLocal = options?.localAddress !== undefined || options?.localPort !== undefined;
    const localHost = options?.localAddress ?? "0.0.0.0";
    const localPort = options?.localPort === undefined ? 0 : checkPort(options.localPort, true);
    const remoteHost = options?.remoteAddress ?? "";
    const remotePort = options?.remotePort === undefined ? 0 : checkPort(options.remotePort, false);
    const dns = __encodeDnsServers(options?.dns?.servers);

    this.closed = this.#closing.promise;
    this.closed.catch(() => undefined);

    const finishOk = (): void => {
      if (!this.#closedSettled) {
        this.#closedSettled = true;
        this.#closing.resolve();
      }
    };
    const finishErr = (e: unknown): void => {
      if (!this.#closedSettled) {
        this.#closedSettled = true;
        this.#closing.reject(e);
      }
    };

    this.#handlePromise = Net.openUdpSocket(
      hasLocal,
      localHost,
      localPort,
      hasRemote,
      remoteHost,
      remotePort,
      dns.transports,
      dns.hosts,
      dns.ports,
      dns.serverNames,
      dns.cas,
    );

    this.opened = this.#handlePromise.then(
      (handle) => {
        if (this.#closedFlag) {
          handle.close();
          finishOk();
        }
        const readable = new ReadableStream<UDPReceivedMessage>({
          pull: async (controller) => {
            if (this.#closedFlag) {
              controller.close();
              return;
            }
            try {
              const packet = await handle.receive();
              controller.enqueue({
                data: new Uint8Array(packet.data),
                remoteAddress: packet.address,
                remotePort: packet.port,
              });
            } catch (e) {
              if (this.#closedFlag) {
                controller.close();
                return;
              }
              controller.error(e);
            }
          },
          cancel: () => {
            void this.close();
          },
        });

        const writable = new WritableStream<UDPMessage>({
          write: async (msg) => {
            if (this.#closedFlag) throw new TypeError("UDPSocket is closed");
            const bytes = toBytes(msg.data);
            if (hasRemote) {
              if (msg.remoteAddress !== undefined || msg.remotePort !== undefined) {
                throw new TypeError("Connected UDPSocket cannot override remoteAddress or remotePort per message");
              }
              await handle.send(bytes, "", 0);
            } else {
              if (msg.remoteAddress === undefined || msg.remotePort === undefined) {
                throw new TypeError("Unconnected UDPSocket requires remoteAddress and remotePort on each message");
              }
              await handle.send(bytes, msg.remoteAddress, checkPort(msg.remotePort, false));
            }
          },
          close: () => {
            void this.close();
          },
          abort: () => {
            void this.close();
          },
        });

        const remoteAddr = handle.remoteAddress();
        const remotePrt = handle.remotePort();
        return {
          readable,
          writable,
          localAddress: handle.localAddress(),
          localPort: handle.local_port,
          ...(remoteAddr !== undefined ? { remoteAddress: remoteAddr } : {}),
          ...(remotePrt !== undefined ? { remotePort: remotePrt } : {}),
        };
      },
      (err) => {
        finishErr(err);
        throw err;
      },
    );
    this.opened.catch(() => undefined);
  }

  async close(): Promise<void> {
    if (!this.#closedFlag) {
      this.#closedFlag = true;
      try {
        const handle = await this.#handlePromise;
        handle.close();
        if (!this.#closedSettled) {
          this.#closedSettled = true;
          this.#closing.resolve();
        }
      } catch {
        // already rejected by #handlePromise
      }
    }
    return this.closed;
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }
}
