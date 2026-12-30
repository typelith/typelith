import { type Call, type Head, type Link } from "lith:native:http23";
import { pump } from "./pump.js";
import type { CloseOptions, CloseReason, Connection, FaultCode, Peer } from "./types.js";
import { headerLines, headerPairs, peerOf } from "./wire.js";

const STATES = ["open", "closing", "closed"] as const;

export class NativeConnection implements Connection {
  readonly peer: Peer;
  readonly #link: Link;
  #closed: Promise<CloseReason> | undefined;

  constructor(link: Link) {
    this.#link = link;
    this.peer = peerOf(link.peer());
  }

  get protocol(): "h2" | "h3" { return this.#link.protocol() as "h2" | "h3"; }
  get fingerprint(): string | null { return this.#link.fingerprint() ?? null; }
  get state(): "open" | "closing" | "closed" { return STATES[this.#link.state()] ?? "closed"; }
  get closed(): Promise<CloseReason> {
    return this.#closed ??= this.#link.closed().then(end => ({ code: end.code as FaultCode, message: end.message }));
  }

  async fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const request = this.#request(input, init);
    const signal = request.signal;
    // only then can the signal ever fire
    const watched = input instanceof Request || (init?.signal ?? null) !== null;
    if (signal.aborted) {
      const reason = signal.reason;
      const body = request.body;
      if (body !== null) void body.cancel(reason).catch(() => {});
      throw reason;
    }
    const body = await contentOf(request, input, init);
    const call = this.#link.request(request.method, request.url, headerLines(request.headers), body ?? undefined);
    let failure: { reason: unknown } | null = null;
    const cancel = (reason: unknown): void => {
      failure ??= { reason };
      call.cancel(reason);
    };
    const aborted = (): void => cancel(signal.reason);
    // the signal may have been aborted while the body was collected
    if (signal.aborted) aborted();
    else if (watched) signal.addEventListener("abort", aborted);
    const release = (): void => signal.removeEventListener("abort", aborted);
    const sent = body === null ? upload(request.body!, call, cancel)
      : watched && body.byteLength > 0 ? call.sent().catch(() => {}) : null;
    let head: Head;
    try { head = await call.head(); }
    catch (error) {
      release();
      const known = failure as { reason: unknown } | null;
      throw known === null ? error : known.reason;
    }
    // aborted after the whole response was here, before this function heard of it
    const known = failure as { reason: unknown } | null;
    if (known !== null) {
      release();
      throw known.reason;
    }
    // h2 and h3 carry any three digits, a Response only these
    if (head.status < 200 || head.status > 599) {
      release();
      const error = new TypeError(`fetch: the server answered with status ${head.status}`);
      call.cancel(error);
      throw error;
    }
    let content: ReadableStream<Uint8Array> | ArrayBuffer | null;
    if (head.bytes !== undefined) {
      if (sent === null) release();
      else void sent.then(release); // the request may still be going out
      content = head.bytes.byteLength === 0 ? null : head.bytes;
    } else {
      content = call.body() ?? null;
      if (watched) void Promise.all([call.received(), sent]).then(release);
    }
    return new Response(content, { status: head.status, headers: headerPairs(head.headers) });
  }

  #request(input: string | URL | Request, init: RequestInit | undefined): Request {
    if (input instanceof Request) return init === undefined ? input : new Request(input, { ...init, duplex: "half" });
    const url = typeof input !== "string" ? input.href : input.startsWith("/") ? this.#link.origin() + input : input;
    return new Request(url, { ...init, duplex: "half" });
  }

  async rebind(): Promise<void> {
    await this.#link.rebind();
  }

  async close(options?: CloseOptions): Promise<void> {
    this.#link.close(options?.force === true);
    await this.closed;
  }
}

/** The request body in one piece, empty when there is none; null when it is to be streamed. */
async function contentOf(request: Request, input: unknown, init: RequestInit | undefined): Promise<Uint8Array | null> {
  const given = init?.body ?? undefined;
  if (request.body === null) return new Uint8Array(0);
  // of a Request it cannot be told; a Blob may be a file of any size
  if ((given === undefined && input instanceof Request) || given instanceof ReadableStream || given instanceof Blob) return null;
  return new Uint8Array(await request.arrayBuffer());
}

/** Settles, and never rejects, when nothing more of `body` goes out. */
function upload(body: ReadableStream<Uint8Array>, call: Call, failed: (reason: unknown) => void): Promise<void> {
  const reader = body.getReader();
  void pump(reader, call.upload()!, failed);
  // The exchange may end while the source is idle: it must hear of it.
  const stop = (reason?: unknown): void => { reader.cancel(reason).catch(() => {}); };
  return call.sent().then(() => stop(), stop);
}
