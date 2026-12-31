import { str, internal } from "lith:internal:core";
import type { WritableStream } from "../streams/writable.js";
import { Blob, type __FileRange } from "../binary/blob.js";
import { Http, StaticAsset, type HttpResponseHead, type HttpSession, type HttpTransfer } from "lith:internal:system";
import { Error, TypeError } from "../values/errors.js";
import { Promise } from "../async/promise.js";
import { Uint8Array } from "../binary/buffer.js";
import { __abortSignalRemove } from "../streams/abort.js";
import { __sNewPromise, __sReject, __sResolve, __sSetHandled, __sUpon } from "../streams/stream-util.js";
import { ReadableStream, __rsCancel, __rsIsReadable } from "../streams/readable.js";
import { __mapNativeErrors } from "../fs/native-io.js";
import { __memoryBody, __isNullBodyStatus, __isRedirectStatus, Response, Request } from "./fetch.js";
import { URL } from "../url/url.js";
import { __rsPipeTo } from "../streams/pipe.js";
import { Headers, __reasonPhrase } from "./headers.js";

const MAX_REDIRECTS = 20;

// Fetch's data: URL processor (§ data: URLs). `url` is serialized (ASCII), without its fragment.
function __dataUrl(url: string): Response {
  const comma = url.indexOf(",");
  if (comma < 0) throw new TypeError("Invalid data: URL");
  let type = url.slice(5, comma).trim();
  const bytes: number[] = [];
  for (let i = comma + 1; i < url.length; i++) {
    if (url.charCodeAt(i) === 37 && /^[0-9A-Fa-f]{2}$/.test(url.slice(i + 1, i + 3))) {
      bytes.push(Number("0x" + url.slice(i + 1, i + 3)));
      i += 2;
    } else bytes.push(url.charCodeAt(i));
  }
  let body = new Uint8Array(bytes);
  const base64 = /; *base64$/i.exec(type);
  if (base64 !== null) {
    let text = "";
    for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]!);
    body = Uint8Array.fromBase64(text);
    type = type.slice(0, type.length - base64[0].length);
  }
  if (type.startsWith(";")) type = "text/plain" + type;
  const semi = type.indexOf(";");
  const essence = (semi < 0 ? type : type.slice(0, semi)).trim();
  const response = new Response(body);
  response.__headers.set("content-type", essence.indexOf("/") < 0 ? "text/plain;charset=US-ASCII"
    : essence.toLowerCase() + (semi < 0 ? "" : type.slice(semi)));
  return response;
}

// Names in Headers are already lowercase. Filter the current hop so a later
// return to the original origin cannot restore discarded credentials.
function __redirectHeaders(headers: Headers, crossOrigin: boolean, dropBody: boolean): Headers {
  if (!crossOrigin && !dropBody) return headers;
  headers.__materialize();
  const out = new Headers();
  for (let i = 0; i < headers.__names.length; i++) {
    const lower = headers.__names[i]!;
    if (crossOrigin && (lower === "authorization" || lower === "cookie" || lower === "proxy-authorization" || lower === "host")) continue;
    if (dropBody && lower.startsWith("content-")) continue;
    out.__names.push(lower);
    out.__values.push(headers.__values[i]!);
  }
  return out;
}

// ---- fetch --------------------------------------------------------------------------------------------------------------

function __fetchFailed(cause: unknown): TypeError {
  return new TypeError("fetch failed", { cause: cause });
}

function __terminated(cause: unknown): unknown {
  return new TypeError("terminated", { cause: cause });
}

@internal
export class __Fetch {
  __promise: Promise<unknown>;
  __request: Request;
  __method: string;
  __url: URL;
  __body: Uint8Array | null;
  __file: __FileRange | null = null;
  __session: HttpSession | null = null;
  __redirects: number = 0;
  __transfer: HttpTransfer | null = null;
  // The redirect that the inspector watches, until it is followed or rejected.
  __held: HttpTransfer | null = null;
  __upload: ReadableStream<unknown> | null = null;
  __oneShot: boolean = false;
  // Cloning replaces the response's stream with a branch. Abort still owns the tee's source.
  __response: Response | null = null;
  __nativeBody: ReadableStream<unknown> | null = null;
  __settled: boolean = false;
  __onAbort: (() => void) | null = null;
  constructor(request: Request) {
    this.__promise = __sNewPromise();
    this.__request = request;
    this.__method = request.__method;
    this.__url = request.__url;
    this.__body = null;
  }
  @internal __start(): void {
    const scheme = this.__url.__rec.scheme;
    if (scheme === "data" && this.__redirects === 0) {
      const uri = this.__url.__rec.serialize(true);
      try {
        const response = __dataUrl(uri);
        response.__url = uri;
        response.__type = "basic";
        response.__statusText = __reasonPhrase(200);
        response.__headers.__immutable = true;
        this.__settled = true;
        this.__finish();
        __sResolve(this.__promise, response);
      } catch (e) { this.__reject(__fetchFailed(e)); }
      return;
    }
    // A remote redirect must never grant access to process-local assets.
    if (scheme === "asset" && this.__redirects === 0) {
      if (this.__method !== "GET" && this.__method !== "HEAD") {
        this.__reject(__fetchFailed(new Error("assets are read-only")));
        return;
      }
      const uri = this.__url.__rec.serialize(true);
      try {
        __sUpon(StaticAsset.open(uri) as Promise<unknown>, (value: unknown): unknown => {
          if (this.__settled) return undefined;
          try {
            const blob = Blob.__fromAsset(value as StaticAsset);
            const response = new Response(this.__method === "HEAD" ? null : blob);
            response.__url = uri;
            response.__type = "basic";
            response.__statusText = __reasonPhrase(200);
            response.__headers.set("content-length", String(blob.size));
            response.__headers.set("content-type", blob.type);
            response.__headers.__immutable = true;
            this.__settled = true;
            this.__finish();
            __sResolve(this.__promise, response);
          } catch (e) { this.__reject(__fetchFailed(e)); }
          return undefined;
        }, (e: unknown): unknown => { this.__reject(__fetchFailed(e)); return undefined; });
      } catch (e) { this.__reject(__fetchFailed(e)); }
      return;
    }
    if (scheme !== "http" && scheme !== "https") {
      this.__reject(__fetchFailed(new Error(str.concat("unsupported scheme: ", scheme))));
      return;
    }
    const url = this.__url.__rec.serialize(true);
    try {
      const block = this.__request.__headers.__block();
      const b = this.__body;
      const file = this.__file;
      const source = this.__upload;
      const session = this.__session;
      const transfer = session !== null
        ? (source !== null ? session.fetchStream(this.__method, url, block)
          : file !== null ? session.fetchFile(this.__method, url, block, file.path, file.offset, file.length)
          : session.fetch(this.__method, url, block, b === null ? undefined : b))
        : (source !== null ? Http.fetchStream(this.__method, url, block)
          : file !== null ? Http.fetchFile(this.__method, url, block, file.path, file.offset, file.length)
          : Http.fetch(this.__method, url, block, b === null ? undefined : b));
      this.__transfer = transfer;
      if (this.__held !== null) {
        Http.inspectRedirect(transfer, this.__held);
        this.__held = null;
      }
      const redirect = this.__request.__redirect;
      const pending = transfer.head(redirect === "follow" ? 1 : redirect === "error" ? 2 : 0);
      __sUpon(pending as Promise<unknown>, (head: unknown): unknown => {
        if (this.__settled || transfer !== this.__transfer) { transfer.cancel(); return undefined; }
        try { this.__head(head as HttpResponseHead, transfer); }
        catch (e) { this.__reject(__fetchFailed(e)); }
        return undefined;
      }, (e: unknown): unknown => {
        if (this.__transfer === transfer) this.__reject(__fetchFailed(e));
        return undefined;
      });
      if (source !== null) {
        const writer = transfer.upload()!;
        const pipe = __rsPipeTo(source, writer as WritableStream<unknown>, false, false, false, this.__request.signal);
        __sUpon(pipe, null, (e: unknown): unknown => {
          if (this.__transfer === transfer) this.__reject(__fetchFailed(e));
          return undefined;
        });
      }
    } catch (e) {
      this.__reject(__fetchFailed(e));
    }
  }
  @internal __cancel(reason: unknown): void {
    const source = this.__upload;
    this.__upload = null;
    if (source !== null && __rsIsReadable(source)) __sSetHandled(__rsCancel(source, reason));
    if (this.__transfer !== null) this.__transfer.cancel();
    this.__transfer = null;
  }
  @internal __reject(e: unknown): void {
    if (this.__settled) return;
    this.__settled = true;
    if (this.__held !== null) this.__held.inspectReject();
    this.__cancel(e);
    this.__finish();
    __sReject(this.__promise, e);
  }
  @internal __finish(): void {
    // fetch always owns a fresh Request, including when its input was a Request.
    this.__request.signal.__unfollow();
    this.__response = null;
    this.__nativeBody = null;
    const f = this.__onAbort;
    if (f !== null) {
      this.__onAbort = null;
      __abortSignalRemove(this.__request.signal, f);
    }
    // A peer can finish the response while the upload pipe is waiting for a read.
    if (this.__upload !== null) this.__cancel(undefined);
  }
  // Follow, stop on or hand out the head that arrived.
  @internal __head(native: HttpResponseHead, transfer: HttpTransfer): void {
    const status = native.status;
    const r = new Response();
    if (native.watched) {
      r.__watch = transfer;
      this.__held = transfer;
    }
    r.__status = status;
    r.__statusText = __reasonPhrase(status);
    r.__type = "basic";
    r.__url = this.__url.__rec.serialize(true);
    r.__redirected = this.__redirects > 0;
    const out = r.__headers;
    out.__receive(new Uint8Array(native.headers));
    if (__isRedirectStatus(status)) {
      const mode = this.__request.__redirect;
      const location = out.__lookup("location");
      if (mode === "error") { this.__cancel(undefined); this.__reject(__fetchFailed(new Error("unexpected redirect"))); return; }
      if (mode === "follow" && location !== null) {
        const streamedUpload = this.__upload !== null;
        this.__cancel(undefined);
        if (this.__redirects >= MAX_REDIRECTS) { this.__reject(__fetchFailed(new Error("redirect count exceeded"))); return; }
        this.__redirects++;
        let next: URL;
        try {
          next = new URL(location, this.__url);
        } catch (e) {
          this.__reject(__fetchFailed(e));
          return;
        }
        const dropBody = status === 303 ? this.__method !== "GET" && this.__method !== "HEAD"
          : (status === 301 || status === 302) && this.__method === "POST";
        if (dropBody) {
          this.__method = "GET";
          this.__body = null;
          this.__file = null;
          this.__oneShot = false;
        } else if (this.__oneShot) {
          this.__reject(__fetchFailed(new Error("Cannot replay a streaming request body")));
          return;
        }
        if (streamedUpload && this.__method !== "GET") {
          const blob = this.__request.__blob;
          this.__upload = blob === null ? __memoryBody(this.__body) : blob.stream() as unknown as ReadableStream<unknown>;
        }
        this.__request.__headers = __redirectHeaders(this.__request.__headers, this.__url.origin !== next.origin, dropBody);
        this.__url = next;
        this.__start();
        return;
      }
    }
    out.__immutable = true;
    let streamed = false;
    if (this.__method !== "HEAD" && !__isNullBodyStatus(status)) {
      r.__hasBody = true;
      const bytes = native.bytes;
      if (bytes !== undefined) {
        // the whole body came with the head
        r.__bytes = new Uint8Array(bytes);
      } else {
        streamed = true;
        r.__open = (): ReadableStream<unknown> | null => {
          const body = transfer.body();
          if (body === undefined) { this.__finish(); return null; }
          const s: ReadableStream<unknown> = body;
          this.__nativeBody = s;
          __mapNativeErrors(s, __terminated, (): void => this.__finish());
          return s;
        };
      }
    } else {
      this.__cancel(undefined);
    }
    this.__settled = true;
    // A body still to come stays subject to the signal; otherwise the exchange is over.
    if (streamed) this.__response = r;
    else this.__finish();
    __sResolve(this.__promise, r);
  }
}
