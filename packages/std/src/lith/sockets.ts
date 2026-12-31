// Web / Cloudflare Workers (`cloudflare:sockets`) and W3C Direct Sockets (`UDPSocket`) networking.
import { internal } from "lith:internal:core";
import {
  Net,
  type SocketConnection,
  type SocketServer,
} from "lith:internal:system";
import type { DnsServer } from "./dns.js";
import { __encodeDnsServers } from "./dns-util.js";
import { formatEndpoint, normalizeAddress } from "./sockets-address.js";
import { createDeferredSocketStreams, createImmediateSocketStreams, toBytes } from "./sockets-streams.js";
import { __SocketBase, __SocketListenerBase } from "./sockets-listener.js";
import { __acquireStreamPairHandoffs } from "../fs/native-io.js";

export { UDPSocket, type UDPMessage, type UDPReceivedMessage, type UDPSocketOptions, type UDPSocketOpenInfo } from "./sockets-udp.js";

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

function isStreamPair(value: unknown): value is ReadableWritablePair<Uint8Array, Uint8Array> {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as { readable?: unknown; writable?: unknown };
  return candidate.readable instanceof ReadableStream && candidate.writable instanceof WritableStream;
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
