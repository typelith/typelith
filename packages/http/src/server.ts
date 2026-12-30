import { type Exchange, type Serving } from "lith:native:http23";
import { peek, pump } from "./pump.js";
import type { CloseOptions, Handler, Server } from "./types.js";
import { headerLines, headerPairs, peerOf } from "./wire.js";

export class NativeServer implements Server {
  readonly finished: Promise<void>;
  readonly #stopped: Promise<void>;
  readonly #serving: Serving;
  readonly #handler: Handler;
  readonly #live = new Set<Promise<void>>();

  constructor(serving: Serving, handler: Handler) {
    this.#serving = serving;
    this.#handler = handler;
    const run = this.#run();
    this.#stopped = run.catch(() => {});
    // a promise of its own: a failure nobody takes from it is an unhandled rejection, also when `close` was called
    this.finished = run.then(() => {});
  }

  async #run(): Promise<void> {
    try {
      for await (const exchange of this.#serving.requests()!) {
        const closed = exchange.closed();
        const answered = answer(exchange, this.#handler, closed);
        // A handler can ignore cancellation, so only rejection of `closed` ends the wait early.
        const work = Promise.race([answered, closed.then(() => answered)]).catch(() => {});
        this.#live.add(work);
        void work.then(() => this.#live.delete(work));
      }
    } finally {
      await Promise.all([...this.#live]);
    }
  }

  close(options?: CloseOptions): Promise<void> {
    if (options?.force === true) this.#serving.abort();
    else this.#serving.drain();
    return this.#stopped;
  }
}

/** An error by its name and message, whatever was thrown. */
function told(reason: unknown): string {
  try {
    return reason instanceof Error ? reason.name + ": " + reason.message : String(reason);
  } catch {
    return "could not format the thrown value";
  }
}

/** Runs the handler and sends its response. */
async function answer(exchange: Exchange, handler: Handler, ended: Promise<void>): Promise<void> {
  const abort = new AbortController();
  let over = false;
  let source: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const closed = ended.then(() => { over = true; }, (reason: unknown) => {
    over = true;
    abort.abort(reason);
    source?.cancel(reason).catch(() => {});
  });

  let response: Response;
  let request: Request | null = null;
  try { request = requestOf(exchange, abort.signal); }
  catch { /* a method or URL fetch does not know */ }
  if (request === null) response = new Response("Bad Request", { status: 400 });
  else {
    try {
      response = await handler(request, peerOf(exchange.peer()));
      if (!(response instanceof Response) || response.type === "error") throw new TypeError("The handler must return a Response");
      if (response.bodyUsed || response.body?.locked === true) throw new TypeError("The response body was already used");
    } catch (error) {
      if (!over) console.error("@typelith/http: the handler failed: " + told(error));
      response = new Response("Internal Server Error", { status: 500 });
    }
  }

  try {
    const empty = request?.method === "HEAD" || response.status === 204 || response.status === 205 || response.status === 304;
    const headers = headerLines(response.headers);
    if (over || empty || response.body === null) {
      // `respond` also ends an exchange that is over already
      exchange.respond(response.status, headers, new Uint8Array(0));
      response.body?.cancel().catch(() => {});
      return closed;
    }
    source = response.body.getReader();
    const content = await peek(source);
    if (content.whole !== null) {
      exchange.respond(response.status, headers, content.whole);
      return closed;
    }
    const sink = exchange.respond(response.status, headers, undefined)!;
    if (over) source.cancel(abort.signal.reason).catch(() => {});
    await pump(source, sink, reason => {
      if (!over) console.error("@typelith/http: the response body failed: " + told(reason));
    }, content.next, content.first);
    return closed;
  } catch (error) {
    if (source !== null) source.cancel(error).catch(() => {});
    else response.body?.cancel(error).catch(() => {});
    // Native validation can reject the head before consuming the reply.
    if (!over) console.error("@typelith/http: the response failed: " + told(error));
    exchange.respond(500, "", new Uint8Array(0));
    return closed;
  }
}

function requestOf(exchange: Exchange, signal: AbortSignal): Request {
  const method = exchange.method();
  const bytes = exchange.bytes();
  const body = bytes === undefined ? exchange.body()! : bytes.byteLength === 0 ? null : bytes;
  const init: RequestInit = { method, headers: headerPairs(exchange.headers()), signal, duplex: "half" };
  // fetch has no such request; what came with it is dropped
  if (method !== "GET" && method !== "HEAD") init.body = body;
  return new Request(exchange.url(), init);
}
