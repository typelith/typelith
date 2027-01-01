import { str, internal } from "lith:internal:core";
import { type HttpListener, type HttpExchange } from "lith:internal:system";
import { Error, TypeError } from "../values/errors.js";
import { Promise } from "../async/promise.js";
import { __rt_toString } from "../values/core.js";
import { __numberToString } from "../numbers/numconv.js";
import { Console$error } from "../text/console.js";
import { Uint8Array } from "../binary/buffer.js";
import { AbortController, __abortSignalAbort } from "../streams/abort.js";
import { __ReadRequest, __sReject, __sResolve, __sResolved, __sSetHandled, __sUpon } from "../streams/stream-util.js";
import { ReadableStream, ReadableStreamDefaultReader, __rsCancel, __rsDefaultReaderRead, __rsIsReadable } from "../streams/readable.js";
import { WritableStream } from "../streams/writable.js";
import { __errorNativeStream, __mapNativeErrors } from "../fs/native-io.js";
import { CHUNK, Response, Request } from "./fetch.js";
import { Headers } from "./headers.js";
import { __rsPipeTo } from "../streams/pipe.js";

// ---- serve (lith:http) -----------------------------------------------------------------------------------------------------

export interface __ServeContext {
  readonly address: string;
  readonly port: number;
  readonly protocol: "h1" | "h2";
  readonly remoteAddress?: string;
  readonly peer?: { readonly uid?: number; readonly pid?: number; readonly sid?: string };
}

export type __ServeHandler = (request: unknown, info: __ServeContext) => unknown;

@internal
class __Exchange {
  __server: Server;
  __native: HttpExchange;
  __method: string;
  __signal: AbortController;
  __final: boolean = false;
  __responded: boolean = false;
  __request: Request | null = null;
  __body: Response | null = null;
  constructor(server: Server, native: HttpExchange, method: string) {
    this.__server = server;
    this.__native = native;
    this.__method = method;
    this.__signal = new AbortController();
  }
  @internal __watch(): void {
    __sUpon(this.__native.closed() as Promise<unknown>, (): unknown => {
      this.__done();
      return undefined;
    }, (e: unknown): unknown => {
      this.__failed(e, false);
      return undefined;
    });
  }
  // The response is complete (or abandoned): the exchange no longer counts for the server's finished.
  @internal __done(): void {
    if (this.__final) return;
    this.__final = true;
    this.__server.__exchangeDone(this);
  }
  // The exchange failed (the client went away, the server stopped): the request's signal aborts with `e`, a request body
  // still being read fails with it (unless that body's own failure is reporting it: `bodyFailing`), the response body is
  // cancelled with it and its writer aborted (the host aborts the connection and drops the body).
  @internal __failed(e: unknown, bodyFailing: boolean): void {
    if (this.__final) return;
    // final first: a response body cancelled below is not a complete response
    this.__final = true;
    __abortSignalAbort(this.__signal.signal, e);
    const q = this.__request;
    if (q !== null) {
      q.__exchange = null;
      if (q.__upgrade !== null) {
        q.__upgrade = null;
        this.__native.commitUpgrade(false);
      }
    }
    if (!bodyFailing && q !== null && q.__stream !== null && __rsIsReadable(q.__stream)) __errorNativeStream(q.__stream, e);
    const b = this.__body;
    if (b !== null && b.__stream !== null) __sSetHandled(__rsCancel(b.__stream, e));
    this.__server.__exchangeDone(this);
  }
  // The request body failed with `e` (the native stream's error, mapped to what the reader sees): when the connection
  // failed, so does the exchange, with the same value; once the exchange has failed the body fails with its reason.
  @internal __bodyError(e: unknown): unknown {
    if (!this.__final && this.__native.failed()) this.__failed(e, true);
    const signal = this.__signal.signal;
    return signal.aborted ? signal.reason : e;
  }
  @internal __internalError(e: unknown): void {
    Console$error(str.concat("serve: the handler failed: ", __rt_toString(e)));
    this.__respond(new Response("Internal Server Error", { status: 500 }));
  }
  @internal __respond(result: unknown): void {
    if (this.__final || this.__responded) return;
    if (!(result instanceof Response) || result.__type === "error") {
      this.__internalError(new TypeError("The handler must return a Response"));
      return;
    }
    this.__responded = true;
    const response = result;
    const status = response.__status;
    // Only the exact marker returned by this request can consume its reservation.
    const request = this.__request;
    if (status === 101 && (request === null || request.__upgrade !== response)) {
      this.__responded = false;
      this.__internalError(new TypeError("Invalid WebSocket upgrade response"));
      return;
    }
    const noBody = this.__method === "HEAD" || status === 204 || status === 205 || status === 304;
    if (response.__unusable()) {
      this.__responded = false;
      this.__internalError(new TypeError("The response body was already used"));
      return;
    }
    let headers: Uint8Array;
    try { headers = response.__headers.__block(); }
    catch (e) {
      this.__responded = false;
      this.__internalError(e);
      return;
    }
    if (request !== null) {
      request.__exchange = null;
      if (request.__upgrade !== null) {
        request.__upgrade = null;
        try { this.__native.commitUpgrade(status === 101); }
        catch (e) { this.__failed(e, false); return; }
        if (status === 101) return;
      }
    }
    const bytes = response.__bytes;
    if (!response.__hasBody || noBody || (bytes !== null && response.__stream === null && response.__open === null)) {
      // head and whole body in one call
      let body: Uint8Array | null = null;
      if (response.__hasBody && !noBody) {
        body = bytes;
        response.__used = true;
      } else if (response.__hasBody && (response.__stream !== null || response.__open !== null)) {
        __sSetHandled(__rsCancel(response.body as ReadableStream<unknown>, undefined));
      }
      try {
        this.__native.respond(status, headers, body === null ? new Uint8Array(0) : body);
      } catch (e) {
        this.__failed(e, false);
        return;
      }
      return;
    }
    let sink: WritableStream<Uint8Array>;
    try {
      const file = response.__fileRange();
      if (file !== null) {
        this.__native.respondFile(status, headers, file.path, file.offset, file.length);
        response.__used = true;
        if (response.__stream !== null) __sSetHandled(__rsCancel(response.__stream, undefined));
        return;
      }
      sink = this.__native.respond(status, headers, undefined)!;
    } catch (e) {
      // Nothing is committed while the head is still being prepared (a file that is missing or a directory, a refused head):
      // the client still gets an answer, a 500. Only a dead connection has no one to answer.
      if (this.__native.failed()) this.__failed(e, false);
      else {
        this.__responded = false;
        this.__internalError(e);
      }
      return;
    }
    this.__body = response;
    // Pipe completion only enqueues EOF. The flush completion above owns success.
    const pipe = __rsPipeTo(response.body!, sink as WritableStream<unknown>, false, false, false, this.__signal.signal);
    __sUpon(pipe, null, (e: unknown): unknown => {
      this.__failed(e, false);
      return undefined;
    });
  }
}

// The requests of a server, one read at a time.
@internal
export class __AcceptRequest extends __ReadRequest {
  __server: Server;
  __reader: ReadableStreamDefaultReader<unknown>;
  constructor(server: Server, reader: ReadableStreamDefaultReader<unknown>) {
    super();
    this.__server = server;
    this.__reader = reader;
  }
  chunk(chunk: unknown): void {
    const server = this.__server;
    if (server.__final) return;
    __rsDefaultReaderRead(this.__reader, this);
    server.__dispatch(chunk as HttpExchange);
  }
  close(): void {
    this.__server.__end(undefined);
  }
  error(e: unknown): void {
    this.__server.__end(e);
  }
}

// The server's own state apart from address and port, the two fields a program may enumerate.
@internal
class __ServerState {
  __handler: __ServeHandler;
  __finished: Promise<void>;
  __listener: HttpListener | null = null;
  __tls: boolean = false;
  __requests: ReadableStream<unknown> | null = null;
  __closing: boolean = false;
  /** It serves one connection, and ends with it. */
  __single: boolean = false;
  __final: boolean = false;
  __error: unknown = undefined;
  __live: __Exchange[] = [];
  constructor(handler: __ServeHandler) {
    this.__handler = handler;
    this.__finished = new Promise<void>();
  }
}

export class Server extends __ServerState {
  address: string = "";
  port: number = 0;
  get finished(): Promise<void> { return this.__finished; }
  setTls(tls: { cert: string; key: string }): void {
    if (this.__listener === null) throw new TypeError("Server is closed");
    this.__listener.setTls(tls.cert, tls.key);
  }
  reloadTls(tls: { cert: string; key: string }): void {
    this.setTls(tls);
  }
  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }
  close(options?: { force?: boolean }): Promise<void> {
    if (!this.__closing && !this.__final) {
      this.__closing = true;
      // Keep the read pending. EOF means the transport has drained, including
      // whole responses handed off to Hyper after the handler returned.
      this.__listener?.drain();
    }
    if (options?.force === true && !this.__final) {
      const requests = this.__requests;
      this.__requests = null;
      if (requests !== null) __sSetHandled(__rsCancel(requests, undefined));
      const live = this.__live;
      const e = new Error("The request was aborted");
      for (let i = live.length - 1; i >= 0; i--) live[i]!.__failed(e, false);
      this.__end(undefined);
    }
    return this.__finished;
  }
  @internal __end(e: unknown): void {
    if (this.__final) return;
    this.__final = true;
    this.__listener = null;
    this.__requests = null;
    if (e !== undefined) this.__error = e;
    else if (!this.__closing && !this.__single) this.__error = new Error("The server was aborted");
    this.__settle();
  }
  @internal __exchangeDone(exchange: __Exchange): void {
    const live = this.__live;
    const i = live.indexOf(exchange);
    if (i >= 0) live.splice(i, 1);
    this.__settle();
  }
  @internal __settle(): void {
    if (!this.__final || this.__live.length !== 0) return;
    if (this.__error !== undefined) __sReject(this.__finished, this.__error);
    else __sResolve(this.__finished, undefined);
  }
  @internal __dispatch(native: HttpExchange): void {
    const method = native.method();
    const exchange = new __Exchange(this, native, method);
    this.__live.push(exchange);
    exchange.__watch();
    const headers = new Headers();
    headers.__receive(native.headers());
    // Only the client's bytes are at fault here, and a throw would end the process: answer 400.
    let request: Request;
    try { request = new Request(__requestUrl(this, native.target(), headers)); }
    catch {
      exchange.__respond(new Response("Bad Request", { status: 400 }));
      return;
    }
    request.__exchange = native;
    request.__method = method;
    request.__signal = exchange.__signal.signal;
    exchange.__request = request;
    headers.__immutable = true;
    request.__headers = headers;
    const body = native.body(CHUNK);
    if (body !== undefined) {
      request.__hasBody = true;
      request.__stream = body;
      __mapNativeErrors(body, (e: unknown): unknown => exchange.__bodyError(e));
    }
    let result: unknown;
    try {
      const f = this.__handler;
      const proto = native.protocol() === "h2" ? "h2" : "h1";
      const rAddr = native.remoteAddress();
      const rPort = native.remotePort();
      const remoteAddress = rAddr === "" ? undefined : (rPort === 0 ? rAddr : (rAddr.indexOf(":") >= 0 ? `[${rAddr}]:${rPort}` : `${rAddr}:${rPort}`));
      const uid = native.peerUid();
      const pid = native.peerPid();
      const sid = native.peerSid();
      const peer = uid !== undefined || pid !== undefined || sid !== undefined
        ? {
            ...(uid !== undefined ? { uid } : {}),
            ...(pid !== undefined ? { pid } : {}),
            ...(sid !== undefined ? { sid } : {}),
          }
        : undefined;
      result = f(request, {
        address: this.address,
        port: this.port,
        protocol: proto,
        ...(remoteAddress !== undefined ? { remoteAddress } : {}),
        ...(peer !== undefined ? { peer } : {}),
      });
    } catch (e) {
      exchange.__internalError(e);
      return;
    }
    if (result instanceof Response) { exchange.__respond(result); return; }
    __sUpon(__sResolved(result), (r: unknown): unknown => {
      exchange.__respond(r);
      return undefined;
    }, (e: unknown): unknown => {
      exchange.__internalError(e);
      return undefined;
    });
  }
}

// RFC 9112 §3.2: a byte that ends the authority early would let the client write the path of request.url. What is not a
// host and a port beyond that (a bad port or IPv6 literal, a forbidden code point) is refused by the URL parser.
function __isHost(host: string): boolean {
  for (let i = 0; i < host.length; i++) {
    const c = host.charCodeAt(i);
    // space and controls, non-ASCII, # / ? @ \
    if (c <= 32 || c >= 127 || c === 35 || c === 47 || c === 63 || c === 64 || c === 92) return false;
  }
  return host.length > 0;
}

// The path comes from the request line only. An absolute-form target also names the authority, over the Host header
// (§3.2.2); the scheme is the transport's.
function __requestUrl(server: Server, target: string, headers: Headers): string {
  const scheme = server.__tls ? "https://" : "http://";
  if (!target.startsWith("/")) {
    const at = target.indexOf("://");
    if (at >= 0) {
      const rest = target.slice(at + 3);
      const slash = rest.indexOf("/");
      const authority = slash < 0 ? rest : rest.slice(0, slash);
      if (!__isHost(authority)) throw new TypeError("Invalid target authority");
      const h = headers.get("host");
      if (h !== null && !__isHost(h)) throw new TypeError("Invalid Host header");
      return str.concat(scheme, rest);
    }
  }
  let host = headers.get("host");
  if (host === null) {
    const a = server.address;
    if (a === "" || a.startsWith("/") || a.startsWith("\\")) {
      host = "localhost";
    } else {
      const formatted = a.indexOf(":") >= 0 ? str.concat(str.concat("[", a), "]") : a;
      host = server.port > 0 ? str.concat(str.concat(formatted, ":"), __numberToString(server.port)) : formatted;
    }
  } else if (!__isHost(host)) {
    throw new TypeError("Invalid Host header");
  }
  const origin = str.concat(scheme, host);
  return str.concat(target.startsWith("/") ? origin : str.concat(origin, "/"), target);
}
