import { __serve } from "../web/fetch.js";
import type { Blob as RuntimeBlob } from "../binary/blob.js";
import { Request as IncomingRequest, Response as SwitchingResponse } from "../web/fetch.js";
import { WebSocket as Socket } from "../web/websocket.js";

export interface ServeOptions {
  /** A numeric IP; default "127.0.0.1". */
  host?: string;
  /** 0 picks a free port (see Server.port). */
  port: number;
  /** Maximum concurrent connections (up to 4096, default 256). */
  maxConnections?: number;
  /** Maximum request bytes, up to Number.MAX_SAFE_INTEGER. Omitted or zero uses 1 MiB. */
  maxBody?: number;
  /** PEM certificate chain, leaf first, and unencrypted PKCS#8, PKCS#1 or SEC1 private key. */
  tls?: { cert: string; key: string };
}

export interface Server {
  readonly address: string;
  readonly port: number;
  /** Settles when the server has stopped and every request has finished. */
  readonly finished: Promise<void>;
  /** Replace the TLS identity for future connections. Throws if started without TLS. */
  setTls(tls: { cert: string; key: string }): void;
  /** Stop accepting and drain responses. Pass force to abort outstanding requests. */
  close(options?: { force?: boolean }): Promise<void>;
}

/** Answer HTTP requests with `handler`. A handler that throws or rejects answers 500.
 *
 * A connection is closed after 30 s in which it is the client's turn and nothing moves: waiting for a request, for
 * body bytes being read, or for the client to take the response. A slow handler, or a pause between two chunks of a
 * streamed response, is not idle time. Hop-by-hop headers set on a response are dropped, `Connection: close` among them. */
export function serve(options: ServeOptions, handler: (request: Request, info: { address: string; port: number }) => Response | Promise<Response>): Promise<Server> {
  return __serve(options, handler);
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
  const socket = new Socket("ws" + incoming.url.slice(4), undefined, handle);
  const response = new SwitchingResponse();
  response.__status = 101;
  incoming.__upgrade = response;
  return { socket: socket as unknown as WebSocket, response: response as unknown as Response };
}
