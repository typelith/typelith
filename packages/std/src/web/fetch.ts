import type { HttpSession, HttpTransfer } from "lith:internal:system";
import { str, internal } from "lith:internal:core";
import { __PlatformObject } from "../values/platform.js";
import { Http, type HttpExchange, type HttpListener } from "lith:internal:system";
import { RangeError, TypeError } from "../values/errors.js";
import { Promise, __queueMicrotask } from "../async/promise.js";
import { __rt_toString, __toNumber, __isPrimitive } from "../values/core.js";
import { JSON$parse, JSON$stringify } from "../serialization/json.js";
import { Uint8Array, __utf8Encode, __bytesOfBufferSource } from "../binary/buffer.js";
import { Blob, FormData, type __FileRange } from "../binary/blob.js";
import { URLSearchParams } from "../url/url-search-params.js";
import { __FORM_MAX_BYTES, __parseForm } from "./form-data.js";
import { __u8Concat } from "../binary/buffer-codec.js";
import { __utf8Decode } from "../text/text-encoding.js";
import { AbortSignal, __abortSignalAdd } from "../streams/abort.js";
import { __ReadRequest, __sNewPromise, __sReject, __sRejected, __sResolve, __sResolved, __sSetHandled, __sThen, __sUpon } from "../streams/stream-util.js";
import {
  ReadableStream, ReadableByteStreamController, type ReadableStreamDefaultController, ReadableStreamDefaultReader,
  __Source, __isReadableStream, __rbsFinish, __rbsEnqueue, __rsCancel, __rbsCreate, __rsControllerClose, __rsControllerEnqueue,
  __rsControllerError, __rsControllerPullDone, __rsCreate, __rsDefaultReaderRead, __rsIsReadable,
} from "../streams/readable.js";
import { __acquireStreamPairHandoffs, __errorNativeStream } from "../fs/native-io.js";
import { __isToken, Headers, __initHasContentType } from "./headers.js";
import { URL } from "../url/url.js";
import { __Fetch } from "./fetch-client.js";
import { type __ServeHandler, __AcceptRequest, Server } from "./fetch-server.js";

// HTTP heads and exchange completions arrive through ONCE ports. Body
// streams and uploads use StreamKernel, including bounded file sources.
export const CHUNK = 65536;
const MAX_BODY = 1073741824;

// ---- bodies ---------------------------------------------------------------------------------------------------------------

// A body held as bytes, when somebody asks for it as a stream. Each stream gets its own copy (clones share the bytes).
@internal
class MemoryByteSource extends __Source<ReadableByteStreamController> {
  __bytes: Uint8Array | null;
  __offset = 0;
  constructor(bytes: Uint8Array | null) {
    super();
    this.__bytes = bytes;
  }
  start(c: ReadableByteStreamController): unknown {
    if (this.__bytes === null) __rbsFinish(c, undefined);
    return undefined;
  }
  pull(c: ReadableByteStreamController): Promise<unknown> | null {
    const b = this.__bytes;
    if (b !== null) {
      const end = Math.min(b.length, this.__offset + CHUNK);
      if (end > this.__offset) __rbsEnqueue(c, b.slice(this.__offset, end));
      this.__offset = end;
      if (end === b.length) {
        this.__bytes = null;
        __rbsFinish(c, undefined);
      }
    }
    return __sResolved(undefined);
  }
  cancel(reason: unknown): Promise<unknown> {
    this.__bytes = null;
    return __sResolved(undefined);
  }
}

export function __memoryBody(bytes: Uint8Array | null): ReadableStream<unknown> {
  return __rbsCreate(new MemoryByteSource(bytes), 0);
}

// Keep the original stream locked while the new request reads it on demand.
class ProxySource extends __Source<ReadableStreamDefaultController<unknown>> {
  constructor(readonly reader: ReadableStreamDefaultReader<unknown>) { super(); }
  start(c: ReadableStreamDefaultController<unknown>): unknown {
    // Read requests deliver their last chunk synchronously, before these promise reactions.
    // Cancellation also closes the reader, even if the source's cancel algorithm rejects.
    __sUpon(this.reader.closed,
      () => { this.reader.releaseLock(); __rsControllerClose(c); },
      (e: unknown) => { this.reader.releaseLock(); __rsControllerError(c, e); });
    return undefined;
  }
  pull(c: ReadableStreamDefaultController<unknown>): Promise<unknown> | null {
    __rsDefaultReaderRead(this.reader, new ProxyRequest(c));
    return null;
  }
  cancel(reason: unknown): Promise<unknown> { return this.reader.cancel(reason); }
}

class ProxyRequest extends __ReadRequest {
  constructor(readonly controller: ReadableStreamDefaultController<unknown>) { super(); }
  chunk(chunk: unknown): void {
    __rsControllerEnqueue(this.controller, chunk);
    __queueMicrotask((): void => __rsControllerPullDone(this.controller));
  }
  close(): void { __rsControllerClose(this.controller); }
  error(e: unknown): void { __rsControllerError(this.controller, e); }
}

// Only explicit whole-body consumers collect. Yield between synchronous
// reads so that a pre-filled queue cannot grow the call stack.
@internal
class __CollectRequest extends __ReadRequest {
  __reader: ReadableStreamDefaultReader<unknown>;
  __promise: Promise<unknown>;
  __chunks: Uint8Array[] = [];
  __total: number = 0;
  __limit: number;
  constructor(reader: ReadableStreamDefaultReader<unknown>, limit: number) {
    super();
    this.__limit = limit;
    this.__reader = reader;
    this.__promise = __sNewPromise();
  }
  chunk(chunk: unknown): void {
    if (!(chunk instanceof Uint8Array)) {
      const e = new TypeError("Received non-Uint8Array chunk");
      __sReject(this.__promise, e);
      __sSetHandled(__rsCancel(this.__reader.__stream!, e));
      return;
    }
    if (chunk.length > this.__limit - this.__total) {
      const error = new RangeError("Body exceeds size limit");
      __sReject(this.__promise, error);
      __sSetHandled(__rsCancel(this.__reader.__stream!, error));
      return;
    }
    if (chunk.length !== 0) this.__chunks.push(chunk);
    this.__total += chunk.length;
    __queueMicrotask((): void => __rsDefaultReaderRead(this.__reader, this));
  }
  close(): void {
    __sResolve(this.__promise, __u8Concat(this.__chunks, this.__total));
  }
  error(e: unknown): void {
    __sReject(this.__promise, e);
  }
}

@internal
export class __Body extends __PlatformObject {
  __headers: Headers = new Headers();
  __hasBody: boolean = false;
  __bytes: Uint8Array | null = null;
  __blob: Blob | null = null;
  @internal __fileRange(): __FileRange | null {
    if (this.__blob === null || this.__used) return null;
    // Inspecting response.body must not bypass the native check of an announced interval.
    if (this.__stream !== null && this.__blob.__selectedRange === null) return null;
    return this.__blob.__fileRange();
  }
  // a native body not opened yet: makes its byte stream (null: the body is empty)
  __open: (() => ReadableStream<unknown> | null) | null = null;
  __stream: ReadableStream<unknown> | null = null;
  // consumed while there was no stream object to carry the mark
  __used: boolean = false;

  get body(): ReadableStream<unknown> | null {
    if (!this.__hasBody) return null;
    let s = this.__stream;
    if (s !== null) return s;
    const open = this.__open;
    this.__open = null;
    s = open !== null && !this.__used ? open() : null;
    if (s === null) s = __memoryBody(this.__used ? null : this.__bytes);
    this.__stream = s;
    if (this.__used) {
      // like a body consumed through its stream: disturbed, and locked by the reader that read it
      s.__disturbed = true;
      new ReadableStreamDefaultReader<unknown>(s);
    }
    return s;
  }
  get bodyUsed(): boolean {
    if (this.__used) return true;
    const s = this.__stream;
    return s !== null && s.__disturbed;
  }
  // Only an untouched asset is an immutable snapshot. Files still need
  // their usual stream observation, and a materialized body may be locked.
  @internal __takeAsset(): Blob | null {
    if (this.__blob === null || !this.__blob.__isAsset() || this.__stream !== null || this.__used) return null;
    this.__used = true;
    this.__open = null;
    return this.__blob;
  }
  // The body's bytes; not to be mutated when they are this.__bytes.
  @internal __consume(limit = MAX_BODY): Promise<unknown> {
    if (!this.__hasBody) return __sResolved(new Uint8Array(0));
    let s = this.__stream;
    if (this.bodyUsed || (s !== null && s.__reader !== null)) return __sRejected(new TypeError("Body is unusable: Body has already been read"));
    const asset = this.__takeAsset();
    if (asset !== null) {
      if (asset.size > limit) return __sRejected(new RangeError("Body exceeds size limit"));
      return asset.bytes() as Promise<unknown>;
    }
    if (s === null && this.__open !== null) s = this.body;
    if (s !== null) {
      const reader = new ReadableStreamDefaultReader<unknown>(s);
      const rr = new __CollectRequest(reader, limit);
      __rsDefaultReaderRead(reader, rr);
      return rr.__promise;
    }
    this.__used = true;
    return __sResolved(this.__bytes);
  }
  // Set the body from a BodyInit; the result is the default Content-Type.
  @internal __init(body: unknown): string | null {
    if (body === undefined || body === null) return null;
    this.__hasBody = true;
    if (__isReadableStream(body)) {
      if (body.__disturbed || body.__reader !== null) throw new TypeError("Response body object should not be disturbed or locked");
      this.__stream = body as ReadableStream<unknown>;
      return null;
    }
    if (body instanceof URLSearchParams) {
      this.__bytes = __utf8Encode(body.toString());
      return "application/x-www-form-urlencoded;charset=UTF-8";
    }
    const blob = body instanceof FormData ? body.__multipart() : body;
    if (blob instanceof Blob) {
      this.__blob = blob;
      this.__open = (): ReadableStream<unknown> => blob.stream() as unknown as ReadableStream<unknown>;
      return blob.type === "" ? null : blob.type;
    }
    const bytes = __bytesOfBufferSource(body);
    if (bytes !== null) {
      this.__bytes = bytes;
      return null;
    }
    this.__bytes = __utf8Encode(__rt_toString(body));
    return "text/plain;charset=UTF-8";
  }
  // Clone the body into `to`: a stream tees, keeping one branch here.
  @internal __cloneInto(to: __Body): void {
    to.__hasBody = this.__hasBody;
    if (!this.__hasBody) return;
    // A materialized byte stream still has a reusable source for redirects.
    to.__bytes = this.__bytes;
    const s = this.__stream;
    if (this.__blob !== null && s === null) {
      to.__blob = this.__blob;
      to.__open = this.__open;
      return;
    }
    if (this.__open === null && s === null) return;
    if (this.__blob !== null && this.__blob.__selectedRange !== null) to.__blob = this.__blob;
    const branches = (this.body as ReadableStream<unknown>).tee();
    this.__stream = branches[0]!;
    to.__stream = branches[1]!;
  }
  @internal __unusable(): boolean {
    const s = this.__stream;
    return this.bodyUsed || (s !== null && s.__reader !== null);
  }
  arrayBuffer(): Promise<unknown> {
    return __sThen(this.__consume(), (v: unknown): unknown => {
      const u = v as Uint8Array;
      return u.buffer.slice(u.byteOffset, u.byteOffset + u.length);
    }, null);
  }
  bytes(): Promise<unknown> {
    // A stream collector owns its result. Only clone-shared memory needs a copy.
    if (this.__stream !== null || this.__open !== null) return this.__consume();
    return __sThen(this.__consume(), (v: unknown): unknown => (v as Uint8Array).slice(), null);
  }
  blob(): Promise<unknown> {
    const type = this.__headers.__lookup("content-type");
    const asset = this.__takeAsset();
    if (asset !== null) return __sResolved(type === asset.type ? asset : new Blob([asset], { type: type === null ? "" : type }));
    return __sThen(this.__consume(), (v: unknown): Blob => new Blob([v], { type: type === null ? "" : type }), null);
  }
  text(): Promise<unknown> {
    return __sThen(this.__consume(), (v: unknown): unknown => __utf8Decode(v, false), null);
  }
  json(): Promise<unknown> {
    return __sThen(this.__consume(), (v: unknown): unknown => JSON$parse(__utf8Decode(v, false)), null);
  }
  formData(): Promise<unknown> {
    const type = this.__headers.__lookup("content-type");
    return __sThen(this.__consume(__FORM_MAX_BYTES), (v: unknown): unknown => __parseForm(v as Uint8Array, type), null);
  }
}

// ---- Response -----------------------------------------------------------------------------------------------------------

export function __isNullBodyStatus(s: number): boolean { return s === 101 || s === 103 || s === 204 || s === 205 || s === 304; }
export function __isRedirectStatus(s: number): boolean { return s === 301 || s === 302 || s === 303 || s === 307 || s === 308; }

// Web IDL unsigned short conversion precedes the status range check.
function responseStatus(value: unknown): number { return __toNumber(value) & 0xffff; }

export type __ResponseInit = { headers: unknown; status: unknown; statusText: unknown };

@internal
export class Response extends __Body {
  get "@@toStringTag"(): string { return "Response"; }
  __status: number = 200;
  __statusText: string = "";
  __type: string = "default";
  __url: string = "";
  __redirected: boolean = false;
  // Its transfer, while a client of the inspector watches it.
  __watch: HttpTransfer | null = null;

  constructor(body?: unknown, init?: unknown) {
    super();
    let headers: unknown = undefined;
    if (init !== undefined && init !== null) {
      if (__isPrimitive(init)) throw new TypeError("Response: init must be an object");
      const v = init as __ResponseInit;
      headers = v.headers;
      const status = v.status;
      if (status !== undefined) {
        const n = responseStatus(status);
        if (n < 200 || n > 599) throw new RangeError("init[\"status\"] must be in the range of 200 to 599, inclusive.");
        this.__status = n;
      }
      const text = v.statusText;
      if (text !== undefined) {
        const t = __rt_toString(text);
        for (let i = 0; i < t.length; i++) {
          const c = t.charCodeAt(i);
          if (!(c === 9 || (c >= 32 && c <= 126) || (c >= 128 && c <= 255))) throw new TypeError("Invalid statusText");
        }
        this.__statusText = t;
      }
    }
    if (headers !== undefined) this.__headers = new Headers(headers);
    if (body !== undefined && body !== null) {
      if (__isNullBodyStatus(this.__status)) throw new TypeError("Invalid response status code for a response with a body");
      const type = this.__init(body);
      if (type !== null && !this.__headers.has("content-type")) this.__headers.append("content-type", type);
    }
  }
  static error(): Response {
    const r = new Response();
    r.__status = 0;
    r.__type = "error";
    r.__headers.__immutable = true;
    return r;
  }
  static json(data?: unknown, init?: unknown): Response {
    const text = JSON$stringify(data) as unknown;
    if (text === undefined) throw new TypeError("Value is not JSON serializable");
    const r = new Response(text, init);
    if (r.__headers.__lookup("content-type") === "text/plain;charset=UTF-8" && !__initHasContentType(init)) r.__headers.set("content-type", "application/json");
    return r;
  }
  static redirect(url: unknown, status?: unknown): Response {
    const target = new URL(url).href;
    const code = status === undefined ? 302 : responseStatus(status);
    if (!__isRedirectStatus(code)) throw new RangeError("Invalid status code");
    const r = new Response();
    r.__status = code;
    r.__headers.append("location", target);
    r.__headers.__immutable = true;
    return r;
  }
  get headers(): Headers { return this.__headers; }
  get status(): number { return this.__status; }
  get statusText(): string { return this.__statusText; }
  get ok(): boolean { return this.__status >= 200 && this.__status <= 299; }
  get type(): string { return this.__type; }
  get url(): string { return this.__url; }
  get redirected(): boolean { return this.__redirected; }
  clone(): Response {
    if (this.__unusable()) throw new TypeError("Response.clone: Body has already been consumed.");
    const r = new Response();
    r.__status = this.__status;
    r.__statusText = this.__statusText;
    r.__type = this.__type;
    r.__url = this.__url;
    r.__redirected = this.__redirected;
    r.__headers = new Headers(this.__headers);
    r.__headers.__immutable = this.__headers.__immutable;
    this.__cloneInto(r);
    return r;
  }
}

// ---- Request ------------------------------------------------------------------------------------------------------------

function __normalizeMethod(m: string): string {
  if (!__isToken(m)) throw new TypeError(str.concat("'", str.concat(m, "' is not a valid HTTP method.")));
  const upper = m.toUpperCase();
  if (upper === "CONNECT" || upper === "TRACE" || upper === "TRACK") throw new TypeError(str.concat("'", str.concat(m, "' HTTP method is unsupported.")));
  if (upper === "DELETE" || upper === "GET" || upper === "HEAD" || upper === "OPTIONS" || upper === "POST" || upper === "PUT") return upper;
  return m;
}

type __RequestInit = { method: unknown; headers: unknown; body: unknown; redirect: unknown; signal: unknown; duplex: unknown };

@internal
export class Request extends __Body {
  get "@@toStringTag"(): string { return "Request"; }
  __exchange: HttpExchange | null = null;
  __upgrade: Response | null = null;
  __method: string = "GET";
  __url: URL;
  __redirect: string = "follow";
  __signal: AbortSignal;

  constructor(input: unknown, init?: unknown) {
    super();
    let v: __RequestInit | null = null;
    if (init !== undefined && init !== null) {
      if (__isPrimitive(init)) throw new TypeError("Request: init must be an object");
      v = init as __RequestInit;
    }
    let from: Request | null = null;
    if (input instanceof Request) {
      from = input;
      this.__url = input.__url;
      this.__method = input.__method;
      this.__redirect = input.__redirect;
      this.__headers = new Headers(input.__headers);
    } else {
      const text = __rt_toString(input);
      try {
        this.__url = new URL(text);
      } catch (e) {
        throw new TypeError(str.concat("Failed to parse URL from ", text));
      }
      if (this.__url.username !== "" || this.__url.password !== "") throw new TypeError("Request URL contains credentials");
    }
    let signal: unknown = from === null ? undefined : from.signal;
    let body: unknown = undefined;
    if (v !== null) {
      const method = v.method;
      if (method !== undefined) this.__method = __normalizeMethod(__rt_toString(method));
      const headers = v.headers;
      if (headers !== undefined) this.__headers = new Headers(headers);
      body = v.body;
      const redirect = v.redirect;
      if (redirect !== undefined) {
        const r = __rt_toString(redirect);
        if (r !== "follow" && r !== "error" && r !== "manual") throw new TypeError(str.concat("Invalid redirect mode: ", r));
        this.__redirect = r;
      }
      const s = v.signal;
      if (s !== undefined) {
        if (s !== null && !(s instanceof AbortSignal)) throw new TypeError("Request: signal must be an AbortSignal");
        signal = s === null ? undefined : s;
      }
      if (body !== undefined && body !== null && __isReadableStream(body) && __rt_toString(v.duplex) !== "half") {
        throw new TypeError("RequestInit: duplex option is required when sending a body.");
      }
    }
    const hasBody = (body !== undefined && body !== null) || (from !== null && from.__hasBody);
    if (hasBody && (this.__method === "GET" || this.__method === "HEAD")) throw new TypeError("Request with GET/HEAD method cannot have body.");
    if (body !== undefined && body !== null) {
      const type = this.__init(body);
      if (type !== null && !this.__headers.has("content-type")) this.__headers.append("content-type", type);
    } else if (from !== null && from.__hasBody) {
      if (from.__unusable()) throw new TypeError("Cannot construct a Request with a Request object that has already been used.");
      // the body moves to the new request
      this.__hasBody = true;
      this.__bytes = from.__bytes;
      this.__blob = from.__blob;
      this.__open = from.__open;
      from.__open = null;
      const old = from.__stream;
      if (old === null) from.__used = true;
      else {
        this.__stream = __rsCreate(new ProxySource(new ReadableStreamDefaultReader<unknown>(old)), 0, undefined);
        old.__disturbed = true;
      }
    }
    this.__signal = signal === undefined ? new AbortSignal() : AbortSignal.any([signal as AbortSignal]);
  }
  get method(): string { return this.__method; }
  get url(): string { return this.__url.href; }
  get headers(): Headers { return this.__headers; }
  get redirect(): string { return this.__redirect; }
  get signal(): AbortSignal { return this.__signal; }
  clone(): Request {
    if (this.__unusable()) throw new TypeError("Request.clone: Body has already been consumed.");
    const r = new Request(this.url);
    r.__method = this.__method;
    r.__redirect = this.__redirect;
    r.__headers = new Headers(this.__headers);
    r.__signal = AbortSignal.any([this.signal]);
    this.__cloneInto(r);
    return r;
  }
}

export function __fetchWithSession(
  session: HttpSession | null,
  input: unknown,
  init?: unknown,
  defaultBase?: string,
): Promise<unknown> {
  let request: Request;
  try {
    const normalizedInput =
      defaultBase !== undefined && typeof input === "string" && input.startsWith("/")
        ? new URL(input, defaultBase)
        : input;
    request = new Request(normalizedInput, init);
  } catch (e) {
    return __sRejected(e);
  }
  const signal = request.signal;
  if (signal.aborted) {
    const body = request.__stream;
    if (body !== null && __rsIsReadable(body)) __sSetHandled(__rsCancel(body, signal.reason));
    return __sRejected(signal.reason);
  }
  const f = new __Fetch(request);
  f.__session = session;
  const abort = (): void => {
    const e = signal.reason;
    const r = f.__response;
    if (r !== null) {
      // the body fails with the reason (opened now if nobody has asked for it yet) and its connection closes
      f.__response = null;
      const s = f.__nativeBody ?? r.body;
      if (s !== null && __rsIsReadable(s)) __errorNativeStream(s, e);
    }
    if (f.__settled) { f.__cancel(e); f.__finish(); }
    else f.__reject(e);
  };
  f.__onAbort = abort;
  __abortSignalAdd(signal, abort);
  try {
    f.__file = request.__fileRange();
  } catch (e) {
    f.__reject(e);
    return f.__promise;
  }
  if (request.__hasBody) {
    if (f.__file !== null) request.__used = true;
    else if (request.__bytes !== null && request.__stream === null && request.__bytes.length <= 1048576) {
      f.__body = request.__bytes;
      request.__used = true;
    } else {
      f.__upload = request.body;
      f.__oneShot = request.__bytes === null && request.__blob === null;
      if (!f.__oneShot) f.__body = request.__bytes;
    }
  }
  f.__start();
  return f.__promise;
}

export function fetch(input: unknown, init?: unknown): Promise<unknown> {
  return __fetchWithSession(null, input, init);
}

type __ServeOptions = {
  host?: unknown;
  hostname?: unknown;
  port?: unknown;
  path?: unknown;
  stream?: unknown;
  listener?: unknown;
  protocol?: unknown;
  maxConnections?: unknown;
  maxBody?: unknown;
  tls?: { cert: string; key: string };
  fetch?: unknown;
};

function __validateProtocol(protocol: unknown): string {
  if (protocol === undefined) return "";
  if (protocol === "auto" || protocol === "h1" || protocol === "h2") return protocol;
  throw new TypeError("serve: protocol must be 'auto', 'h1', or 'h2'");
}

export function __startServerFromListener(
  listener: HttpListener,
  handler: __ServeHandler,
  tls: boolean,
): Server {
  const server = new Server(handler);
  server.__tls = tls;
  server.__listener = listener;
  server.address = listener.address();
  server.port = listener.port;
  const requests: ReadableStream<unknown> = listener.requests()! as globalThis.ReadableStream<HttpExchange>;
  server.__requests = requests;
  const reader = new ReadableStreamDefaultReader<unknown>(requests);
  __rsDefaultReaderRead(reader, new __AcceptRequest(server, reader));
  return server;
}

export function __serve(options: unknown, handler?: unknown): Promise<Server> {
  if (__isPrimitive(options)) return __sRejected(new TypeError("serve: the options must be an object"));
  const v = options as __ServeOptions;
  const fn = handler !== undefined ? handler : v.fetch;
  if (typeof fn !== "function") return __sRejected(new TypeError("serve: the handler must be a function"));
  const connections = v.maxConnections === undefined ? 0 : v.maxConnections;
  const body = v.maxBody === undefined ? 0 : v.maxBody;
  if (typeof connections !== "number" || !Number.isInteger(connections) || connections < 0 || connections > 4096 ||
      typeof body !== "number" || !Number.isSafeInteger(body) || body < 0) {
    return __sRejected(new TypeError("serve: invalid limits"));
  }
  let protocol: string;
  let cert: string | undefined;
  let key: string | undefined;
  const tls = v.tls;
  try {
    protocol = __validateProtocol(v.protocol);
    cert = tls?.cert;
    key = tls?.key;
    if (tls !== undefined && (typeof cert !== "string" || typeof key !== "string")) {
      throw new TypeError("serve: TLS requires a PEM certificate and key");
    }
  } catch (e) {
    return __sRejected(e);
  }

  if (v.path !== undefined) {
    if (typeof v.path !== "string" || v.path === "") {
      return __sRejected(new TypeError("serve: path must be a non-empty string"));
    }
    if (tls !== undefined) {
      return __sRejected(new TypeError("serve: local IPC listeners do not accept TLS options directly"));
    }
    try {
      const listener = Http.listenLocal(v.path, connections, body, protocol === "" ? "auto" : protocol);
      return __sResolved(__startServerFromListener(listener, fn as __ServeHandler, false));
    } catch (e) {
      return __sRejected(e);
    }
  }

  if (v.stream !== undefined) {
    const pair = v.stream as { readable?: unknown; writable?: unknown };
    try {
      const ids = __acquireStreamPairHandoffs(pair.readable as ReadableStream<unknown>, pair.writable as WritableStream<unknown>);
      const listener = Http.serveStream(ids.readId, ids.writeId, body, cert, key, protocol === "" ? "auto" : protocol);
      const server = __startServerFromListener(listener, fn as __ServeHandler, tls !== undefined);
      server.__single = true;
      return __sResolved(server);
    } catch (e) {
      return __sRejected(e);
    }
  }

  const rawHost = v.host !== undefined ? v.host : v.hostname;
  const host = rawHost === undefined ? "127.0.0.1" : rawHost;
  const port = v.port;
  if (typeof host !== "string" || typeof port !== "number" || !((port as number) >= 0 && (port as number) <= 65535) || (port as number) % 1 !== 0) {
    return __sRejected(new TypeError("serve: requires a numeric IP and an integer port in 0..65535"));
  }
  let listener: HttpListener;
  try {
    listener = protocol === ""
      ? Http.listen(host as string, port as number, connections, body, cert, key)
      : Http.listenWithProtocol(host as string, port as number, connections, body, cert, key, protocol);
  } catch (e) {
    return __sRejected(e);
  }
  return __sResolved(__startServerFromListener(listener, fn as __ServeHandler, tls !== undefined));
}

export {
  fetch as __lib_fetch,
  Request as __lib_Request,
  Response as __lib_Response,
};
