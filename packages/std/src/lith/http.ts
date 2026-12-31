import { Http, type HttpSession } from "lith:internal:system";
import type { Blob as RuntimeBlob } from "../binary/blob.js";
import { __acquireStreamPairHandoffs } from "../fs/native-io.js";
import { __fetchWithSession, __serve, __startServerFromListener, Request as IncomingRequest, Response as SwitchingResponse } from "../web/fetch.js";
import type { __ServeHandler } from "../web/fetch-server.js";
import { WebSocket as WebSocketImpl } from "../web/websocket.js";
import type { DnsServer } from "./dns.js";
import { connect as connectSocket, type Socket, type SocketAddress, type SocketListener } from "./sockets.js";
import { __asSocketBase, __asSocketListenerBase } from "./sockets-listener.js";

export type HttpProtocol = "auto" | "h1" | "h2";

export interface FetcherOptions {
  /** Protocol selection: "auto" (ALPN on TLS, HTTP/1.1 on cleartext), "h1", or "h2" (including cleartext h2c prior knowledge). */
  readonly protocol?: HttpProtocol;
  /** Enable TLS when connecting to `{ hostname, port }` or `"hostname:port"`. */
  readonly tls?: boolean;
  /** TLS SNI and default `:authority` / `Host` header override. */
  readonly serverName?: string;
  /** Extra PEM CA bundle combined with built-in trust roots. */
  readonly ca?: string;
  /** Custom DNS servers when resolving `{ hostname, port }`. */
  readonly dns?: { readonly servers?: readonly (string | DnsServer)[] };
}

export interface Fetcher extends AsyncDisposable {
  fetch(input: Request | URL | string, init?: RequestInit): Promise<Response>;
  readonly protocol: Promise<"h1" | "h2">;
  readonly closed: Promise<void>;
  close(): Promise<void>;
}

export interface ServeContext {
  readonly address: string;
  readonly port: number;
  readonly protocol: "h1" | "h2";
  readonly remoteAddress?: string;
  readonly peer?: { readonly uid?: number; readonly pid?: number; readonly sid?: string };
}

export type ServeHandler = (request: Request, info: ServeContext) => Response | Promise<Response>;

export interface ServeOptions {
  /** A numeric IP; default "127.0.0.1". */
  host?: string;
  /** Alias for `host` matching Web / Cloudflare Workers conventions. */
  hostname?: string;
  /** 0 picks a free port (see Server.port). */
  port: number;
  /** HTTP protocol mode (default "auto": negotiates h2/http1.1 via ALPN on TLS and detects h2c prior-knowledge on cleartext). */
  protocol?: HttpProtocol;
  /** Maximum concurrent connections (up to 4096, default 256). */
  maxConnections?: number;
  /** Maximum request bytes, up to Number.MAX_SAFE_INTEGER. Omitted or zero uses 1 MiB. */
  maxBody?: number;
  /** PEM certificate chain, leaf first, and unencrypted PKCS#8, PKCS#1 or SEC1 private key. */
  tls?: { cert: string; key: string };
}

export type ServeInit =
  | (ServeOptions & { fetch: ServeHandler })
  | {
      path: string;
      protocol?: HttpProtocol;
      maxConnections?: number;
      maxBody?: number;
      fetch: ServeHandler;
    }
  | {
      stream: ReadableWritablePair<Uint8Array, Uint8Array>;
      protocol?: HttpProtocol;
      maxBody?: number;
      tls?: { cert: string; key: string };
      fetch: ServeHandler;
    }
  | {
      listener: SocketListener;
      protocol?: HttpProtocol;
      maxConnections?: number;
      maxBody?: number;
      tls?: { cert: string; key: string };
      fetch: ServeHandler;
    };

export interface Server extends AsyncDisposable {
  readonly address: string;
  readonly port: number;
  /** Settles when the server has stopped and every request has finished. */
  readonly finished: Promise<void>;
  /** Replace the TLS identity for future connections. Throws if started without TLS. */
  setTls(tls: { cert: string; key: string }): void;
  /** Alias for `setTls`. */
  reloadTls(tls: { cert: string; key: string }): void;
  /** Stop accepting and drain responses. Pass force to abort outstanding requests. */
  close(options?: { force?: boolean }): Promise<void>;
}

function parseProtocol(protocol: HttpProtocol | undefined): HttpProtocol {
  const p = protocol ?? "auto";
  if (p !== "auto" && p !== "h1" && p !== "h2") {
    throw new TypeError("Unsupported HTTP protocol: " + String(p));
  }
  return p;
}

function isStreamTransport(value: unknown): value is ReadableWritablePair<Uint8Array, Uint8Array> {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as { readable?: unknown; writable?: unknown };
  return candidate.readable instanceof ReadableStream && candidate.writable instanceof WritableStream;
}

function parseTcpTarget(raw: string): { hostname: string; port: number } {
  const text = raw.trim();
  if (text.startsWith("[")) {
    const close = text.indexOf("]");
    if (close < 0 || text[close + 1] !== ":") throw new TypeError("Invalid IPv6 address: " + raw);
    const hostname = text.slice(1, close);
    const port = Number(text.slice(close + 2));
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError("Invalid port");
    return { hostname, port };
  }
  const colon = text.lastIndexOf(":");
  if (colon <= 0 || text.indexOf(":") !== colon) throw new TypeError("Expected 'hostname:port': " + raw);
  const hostname = text.slice(0, colon);
  const port = Number(text.slice(colon + 1));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError("Invalid port");
  return { hostname, port };
}

class FetcherImpl implements Fetcher {
  readonly protocol: Promise<"h1" | "h2">;
  readonly closed: Promise<void>;
  #sessionPromise: Promise<HttpSession>;
  #defaultBase: string;
  #closedFlag = false;

  constructor(sessionPromise: Promise<HttpSession>, defaultBase: string) {
    this.#sessionPromise = sessionPromise;
    this.#defaultBase = defaultBase;
    this.protocol = sessionPromise.then((s) => (s.protocol() === "h2" ? "h2" : "h1"));
    this.closed = sessionPromise.then((s) => s.closed());
    this.protocol.catch(() => undefined);
    this.closed.catch(() => undefined);
  }

  async fetch(input: Request | URL | string, init?: RequestInit): Promise<Response> {
    if (this.#closedFlag) throw new TypeError("Fetcher is closed");
    const session = await this.#sessionPromise;
    return await (__fetchWithSession(session, input, init, this.#defaultBase) as unknown as globalThis.Promise<Response>);
  }

  async close(): Promise<void> {
    this.#closedFlag = true;
    try {
      const session = await this.#sessionPromise;
      session.close();
      await session.closed();
    } catch {
      // session failed during connect
    }
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }
}

/** A session over a socket of lith:sockets or any pair of streams. On "auto", ALPN decides for HTTP/2. */
async function sessionOverStreams(
  pair: ReadableWritablePair<Uint8Array, Uint8Array>,
  alpn: string | undefined,
  authority: string,
  tls: boolean,
  protocol: HttpProtocol,
): Promise<HttpSession> {
  const sock = __asSocketBase(pair);
  const untaken = sock !== null ? await sock.__takeNativeIfUntouched() : null;
  const { readable, writable } = untaken ?? { readable: pair.readable, writable: pair.writable };
  const ids = __acquireStreamPairHandoffs(readable as ReadableStream<unknown>, writable as unknown as WritableStream<unknown>);
  const agreed: HttpProtocol = protocol === "auto" && alpn === "h2" ? "h2" : protocol;
  return await Http.connectSessionStream(ids.readId, ids.writeId, authority, tls, agreed);
}

/**
 * Creates a dedicated HTTP/1.1 or HTTP/2 `Fetcher` bound to a TCP/TLS endpoint,
 * Unix domain socket / Windows Named Pipe (`{ path }`), `lith:sockets` `Socket`,
 * or any `ReadableWritablePair<Uint8Array, Uint8Array>`.
 */
export function createFetcher(
  transport: SocketAddress | string | Socket | ReadableWritablePair<Uint8Array, Uint8Array>,
  options?: FetcherOptions,
): Fetcher {
  const protocol = parseProtocol(options?.protocol);

  const sock = __asSocketBase(transport);
  if (sock !== null || isStreamTransport(transport)) {
    const authority = options?.serverName ?? (sock !== null && sock.__defaultHost !== "" ? sock.__defaultHost : "localhost");
    const isTls = options?.tls ?? (sock !== null ? sock.__tls : false);
    const defaultBase = `${isTls ? "https" : "http"}://${authority}`;
    const sessionPromise = (async (): Promise<HttpSession> => {
      const alpn = sock !== null ? (await (transport as unknown as Socket).opened).alpn : undefined;
      return await sessionOverStreams(transport as unknown as ReadableWritablePair<Uint8Array, Uint8Array>, alpn, authority, isTls, protocol);
    })();
    return new FetcherImpl(sessionPromise, defaultBase);
  }

  if (typeof transport === "object" && transport !== null && "path" in transport) {
    if (typeof transport.path !== "string" || transport.path === "") {
      throw new TypeError("createFetcher: socket path must be a non-empty string");
    }
    const authority = options?.serverName ?? "localhost";
    const sessionPromise = Http.connectSessionLocal(transport.path, protocol);
    return new FetcherImpl(sessionPromise, `http://${authority}`);
  }

  const target = typeof transport === "string"
    ? parseTcpTarget(transport)
    : (() => {
        if (transport === null || typeof transport !== "object" || typeof transport.hostname !== "string" || transport.hostname === "") {
          throw new TypeError("createFetcher: invalid transport address");
        }
        if (!Number.isInteger(transport.port) || transport.port < 1 || transport.port > 65535) {
          throw new RangeError("createFetcher: invalid port");
        }
        return { hostname: transport.hostname, port: transport.port };
      })();

  const tls = options?.tls ?? false;
  const sni = options?.serverName ?? target.hostname;
  const ca = options?.ca ?? "";
  const hostAuthority = sni.indexOf(":") >= 0 ? `[${sni}]` : sni;
  const defaultPort = tls ? 443 : 80;
  const authority = target.port === defaultPort ? hostAuthority : `${hostAuthority}:${target.port}`;
  const defaultBase = `${tls ? "https" : "http"}://${authority}`;

  if (options?.dns?.servers !== undefined && options.dns.servers.length > 0) {
    const alpn = protocol === "h2" ? ["h2"] : protocol === "h1" ? ["http/1.1"] : ["h2", "http/1.1"];
    const sock = connectSocket(
      { hostname: target.hostname, port: target.port },
      {
        secureTransport: tls ? "on" : "off",
        serverName: sni,
        ...(tls ? { alpn } : {}),
        ...(ca !== "" ? { ca } : {}),
        dns: options.dns,
      },
    );
    const sessionPromise = (async (): Promise<HttpSession> => {
      const info = await sock.opened;
      if (tls && protocol === "h2" && info.alpn !== "h2") {
        await sock.close();
        throw new Error("Server did not negotiate ALPN h2");
      }
      return await sessionOverStreams(sock, info.alpn, authority, tls, protocol);
    })();
    return new FetcherImpl(sessionPromise, defaultBase);
  }

  const sessionPromise = Http.connectSessionTcp(target.hostname, target.port, tls, sni, ca, protocol);
  return new FetcherImpl(sessionPromise, defaultBase);
}

/**
 * Answer HTTP/1.1 and HTTP/2 requests. Supports both `serve(init)` (with `init.fetch`)
 * and `serve(options, handler)` over TCP, TLS, Unix / Named Pipe (`{ path }`),
 * an existing `SocketListener` (`{ listener }`), or a single stream (`{ stream }`).
 */
export function serve(init: ServeInit): Promise<Server>;
export function serve(options: ServeOptions, handler: ServeHandler): Promise<Server>;
export async function serve(initOrOptions: ServeInit | ServeOptions, handler?: ServeHandler): Promise<Server> {
  if (
    initOrOptions !== null &&
    typeof initOrOptions === "object" &&
    "listener" in initOrOptions &&
    initOrOptions.listener !== undefined
  ) {
    const v = initOrOptions;
    const fn = handler ?? v.fetch;
    if (typeof fn !== "function") throw new TypeError("serve: the handler must be a function");
    const impl = __asSocketListenerBase(v.listener);
    const nativeServer = impl !== null ? impl.__takeServer() : null;
    if (nativeServer === null) {
      throw new TypeError("serve: invalid or already consumed SocketListener");
    }
    const connections = v.maxConnections ?? 0;
    const body = v.maxBody ?? 0;
    if (!Number.isInteger(connections) || connections < 0 || connections > 4096 || !Number.isSafeInteger(body) || body < 0) {
      throw new TypeError("serve: invalid limits");
    }
    const protocol = parseProtocol(v.protocol);
    const tls = v.tls;
    if (tls !== undefined && (typeof tls.cert !== "string" || typeof tls.key !== "string")) {
      throw new TypeError("serve: TLS requires a PEM certificate and key");
    }
    const httpListener = Http.serveSocketServer(nativeServer, connections, body, tls?.cert, tls?.key, protocol);
    return __startServerFromListener(httpListener, fn as unknown as __ServeHandler, tls !== undefined || (impl !== null && impl.__tls)) as unknown as Server;
  }

  if (initOrOptions !== null && typeof initOrOptions === "object" && "stream" in initOrOptions) {
    const sock = __asSocketBase(initOrOptions.stream);
    const untaken = sock !== null ? await sock.__takeNativeIfUntouched() : null;
    if (untaken !== null) {
      return await (__serve({ ...initOrOptions, stream: untaken }, handler) as unknown as globalThis.Promise<Server>);
    }
  }

  return await (__serve(initOrOptions, handler) as unknown as globalThis.Promise<Server>);
}

// If-None-Match uses weak comparison. A comma inside an opaque tag is data.
function matchesTag(list: string, etag: string | null): boolean {
  if (list === "*") return true;
  if (etag === null) return false;
  const tag = etag.startsWith("W/") ? etag.slice(2) : etag;
  const tags = /(?:^|,)[ \t]*(?:W\/)?("[!#-~\x80-\xff]*")[ \t]*(?=,|$)/g;
  for (;;) {
    const match = tags.exec(list);
    if (match === null) return false;
    if (match[1] === tag) return true;
  }
}

/** Serve a file-backed Blob, keeping one satisfiable byte range as a native file interval. */
export function fileResponse(request: Request, file: Blob, headers?: HeadersInit): Response {
  const out = new Headers(headers);
  out.set("accept-ranges", "bytes");
  out.delete("content-range");
  out.delete("content-length"); // The transport frames the selected interval.
  // A HEAD response carries no body to frame: it says how long the file is (no range applies to HEAD).
  if (request.method === "HEAD") out.set("content-length", "" + file.size);
  const etag = out.get("etag");
  const none = request.headers.get("if-none-match");
  if (none !== null && matchesTag(none, etag)) {
    const status = request.method === "GET" || request.method === "HEAD" ? 304 : 412;
    return new Response(null, { status, headers: out });
  }

  const range = request.headers.get("range");
  const condition = request.headers.get("if-range");
  if (request.method !== "GET" || range === null ||
      (condition !== null && (condition !== etag || !/^"[!#-~\x80-\xff]*"$/.test(condition)))) {
    return new Response(file, { headers: out });
  }
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(range);
  // A last byte before the first makes the header invalid, not unsatisfiable.
  if (parts === null || (parts[1] === "" ? parts[2] === "" : parts[2] !== "" && Number(parts[2]) < Number(parts[1]))) return new Response(file, { headers: out });

  const disk = (file as unknown as RuntimeBlob).__fileRange();
  const size = disk === null ? file.size : disk.length;
  const suffix = parts[1] === "";
  const start = suffix ? Math.max(0, size - Number(parts[2])) : Number(parts[1]);
  const end = suffix || parts[2] === "" ? size : Math.min(size, Number(parts[2]) + 1);
  if (start >= end) {
    out.set("content-range", "bytes */" + size);
    return new Response(null, { status: 416, headers: out });
  }
  out.set("content-range", "bytes " + start + "-" + (end - 1) + "/" + size);
  const body = file.slice(start, end, file.type);
  if (disk !== null) {
    // Even the base offset can move if an enclosing slice used a negative index.
    (body as unknown as RuntimeBlob).__selectedRange = { path: disk.path, offset: disk.offset + start, length: end - start };
  }
  return new Response(body, { status: 206, headers: out });
}

/** Upgrade once, attach socket listeners and return response from the serve handler.
 * `maxMessageSize` bounds one message, received or sent, and the bytes queued to be sent: 16 MiB when omitted or zero,
 * at most 1 GiB. Past it the connection is closed with code 1009. */
export function upgradeWebSocket(request: Request, options?: { protocol?: string; maxMessageSize?: number }): { socket: WebSocket; response: Response } {
  const max = options?.maxMessageSize ?? 0;
  if (!Number.isSafeInteger(max) || max < 0) throw new RangeError("maxMessageSize must be a non-negative integer");
  const incoming = request as unknown as IncomingRequest;
  const exchange = incoming.__exchange;
  if (exchange === null || incoming.__upgrade !== null) throw new TypeError("Expected an active server request");
  const handle = exchange.upgradeWebSocket(options?.protocol ?? "", max);
  const socket = new WebSocketImpl("ws" + incoming.url.slice(4), undefined, handle);
  const response = new SwitchingResponse();
  response.__status = 101;
  incoming.__upgrade = response;
  return { socket: socket as unknown as WebSocket, response: response as unknown as Response };
}
