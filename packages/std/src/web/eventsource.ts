// EventSource (WHATWG HTML §9.2 "Server-sent events") on fetch and the body's ReadableStream.
// - The connection: GET with `Accept: text/event-stream` (and `Last-Event-ID` once an id was seen), redirects followed by
//   fetch. A 200 response whose Content-Type essence is text/event-stream announces the connection (OPEN, `open`); any
//   other response fails it (CLOSED, `error`, no reconnection). A network error or the end of the body reestablishes it:
//   CONNECTING, `error`, and a new request after the reconnection time (the `retry` field; 3000 ms before one, as Node).
// - The stream: UTF-8 decoded with the leading BOM dropped, lines end at CRLF, LF or CR (also split across chunks), and the
//   fields data / event / id / retry build MessageEvents (type, data, origin of the final URL, lastEventId). An event
//   without its blank line at the end of the body is dropped.
// - Not here: withCredentials has no effect (there are no cookies), and the event handler attributes are plain setters
//   (no handler-on-element reflection).

import type { HttpTransfer } from "lith:internal:system";
import { str } from "lith:internal:core";
import { Event, EventTarget } from "../async/events.js";
import { MessageEvent } from "./websocket.js";
import { AbortController } from "../streams/abort.js";
import { DOMException } from "../values/errors.js";
import { __Utf8StreamDecoder } from "../text/text-encoding.js";
import { URL } from "../url/url.js";
import { setTimeout, clearTimeout, __timerTask, __timerUnref } from "../async/timers.js";
import { fetch, type Response } from "./fetch.js";
import { Headers } from "./headers.js";
import { __byteAt, __decodeView, __utf8Encode, type Uint8Array } from "../binary/buffer.js";
import { RingQueue } from "../streams/queue.js";
import { type ReadableStreamDefaultReader } from "../streams/readable.js";
import { __rt_truthy, __isPrimitive } from "../values/core.js";

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 2;
const DEFAULT_RECONNECT_MS = 3000;
const MAX_RECONNECT_MS = 2147483647;

function isEventStream(contentType: string | null): boolean {
  if (contentType === null) return false;
  const semi = contentType.indexOf(";");
  return (semi < 0 ? contentType : contentType.slice(0, semi)).trim().toLowerCase() === "text/event-stream";
}
function allDigits(s: string): boolean {
  const n = str.len(s);
  if (n === 0) return false;
  for (let i = 0; i < n; i++) {
    const c = str.code(s, i);
    if (c < 0x30 || c > 0x39) return false;
  }
  return true;
}

// A response is not read further while this many events wait for their listeners.
const WAITING_TASKS = 256;

export class EventSource extends EventTarget {
  override get "@@toStringTag"(): string { return "EventSource"; }
  #watch: HttpTransfer | null = null;
  static readonly CONNECTING = CONNECTING;
  static readonly OPEN = OPEN;
  static readonly CLOSED = CLOSED;
  readonly CONNECTING = CONNECTING;
  readonly OPEN = OPEN;
  readonly CLOSED = CLOSED;
  readonly url: string;
  readonly withCredentials: boolean;
  #state: number = CONNECTING;
  #reconnectMs: number = DEFAULT_RECONNECT_MS;
  #lastEventId: string = "";
  #abort: AbortController | null = null;
  #timer: number = -1;
  // the "queue a task" model (WHATWG HTML 9.2): each event, error and failure is its own task, run in order from a timer
  // (so microtasks of one listener run before the next task); #gen names the connection a task belongs to
  #gen: number = 0;
  #tasks = new RingQueue<() => void>();
  // goes on reading the response, when the tasks that wait are few again
  #resume: (() => void) | null = null;
  #taskTimer: number = -1;
  // event handler attributes: each one is a listener added when it is first set, so it keeps that position
  #onopen: ((e: Event) => void) | null = null;
  #onmessage: ((e: MessageEvent) => void) | null = null;
  #onerror: ((e: Event) => void) | null = null;
  #registered: number = 0;
  // the parser: the current line, a CR just seen (a following LF belongs to it), and the event being built
  #line: string = "";
  #afterCR: boolean = false;
  #data: string = "";
  #hasData: boolean = false;
  #eventType: string = "";
  #idBuffer: string = "";
  #origin: string = "";

  constructor(url: string, eventSourceInitDict?: { withCredentials?: boolean }) {
    super();
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new DOMException("Failed to construct 'EventSource': The URL '" + url + "' is invalid.", "SyntaxError");
    }
    this.url = parsed.href;
    this.withCredentials = eventSourceInitDict !== undefined && !__isPrimitive(eventSourceInitDict) && __rt_truthy(eventSourceInitDict.withCredentials);
    this.#idBuffer = "";
    this.#connect();
  }

  get readyState(): number { return this.#state; }

  get onopen(): ((e: Event) => void) | null { return this.#onopen; }
  set onopen(handler: ((e: Event) => void) | null) {
    this.#onopen = handler;
    if (handler !== null && (this.#registered & 1) === 0) {
      this.#registered |= 1;
      this.addEventListener("open", (e: Event): void => { if (this.#onopen !== null) this.#onopen(e); });
    }
  }
  get onmessage(): ((e: MessageEvent) => void) | null { return this.#onmessage; }
  set onmessage(handler: ((e: MessageEvent) => void) | null) {
    this.#onmessage = handler;
    if (handler !== null && (this.#registered & 2) === 0) {
      this.#registered |= 2;
      this.addEventListener("message", (e: Event): void => { if (this.#onmessage !== null) this.#onmessage(e as MessageEvent); });
    }
  }
  get onerror(): ((e: Event) => void) | null { return this.#onerror; }
  set onerror(handler: ((e: Event) => void) | null) {
    this.#onerror = handler;
    if (handler !== null && (this.#registered & 4) === 0) {
      this.#registered |= 4;
      this.addEventListener("error", (e: Event): void => { if (this.#onerror !== null) this.#onerror(e); });
    }
  }

  close(): void {
    this.#state = CLOSED;
    this.#gen++;
    this.#tasks = new RingQueue<() => void>();
    this.#resume = null;
    if (this.#taskTimer >= 0) {
      clearTimeout(this.#taskTimer);
      this.#taskTimer = -1;
    }
    if (this.#timer >= 0) {
      clearTimeout(this.#timer);
      this.#timer = -1;
    }
    const abort = this.#abort;
    this.#abort = null;
    if (abort !== null) abort.abort();
  }

  // Queues a task; one task per timer turn, FIFO. A task of a connection that was closed meanwhile never runs.
  #queue(task: () => void): void {
    const gen = this.#gen;
    this.#tasks.enqueue((): void => { if (this.#gen === gen) task(); });
    if (this.#taskTimer < 0) this.#taskTimer = __timerTask((): void => this.#runTask());
  }

  #runTask(): void {
    this.#taskTimer = -1;
    const task = this.#tasks.dequeue();
    if (this.#tasks.length > 0) this.#taskTimer = __timerTask((): void => this.#runTask());
    const resume = this.#resume;
    if (resume !== null && this.#tasks.length < WAITING_TASKS) {
      this.#resume = null;
      resume();
    }
    if (task !== undefined) task();
  }

  #connect(): void {
    const abort = new AbortController();
    this.#abort = abort;
    this.#gen++;
    let request: Promise<unknown>;
    try { request = fetch(this.url, { headers: this.#headers(), signal: abort.signal }) as Promise<unknown>; }
    catch { // an id with a control character does not fit in a header
      this.#reestablish();
      return;
    }
    request.then(
      (value: unknown): void => { this.#opened(value as Response, abort); },
      (): void => { if (this.#abort === abort) this.#reestablish(); },
    );
  }

  #headers(): Headers {
    const headers = new Headers();
    headers.set("accept", "text/event-stream");
    headers.set("cache-control", "no-store");
    // sent as UTF-8 (WHATWG HTML 9.2.3): one character of a header value is one byte
    const bytes = __decodeView(__utf8Encode(this.#lastEventId))!;
    let id = "";
    for (let i = 0; i < bytes.size; i++) id += String.fromCharCode(__byteAt(bytes, i));
    if (id !== "") headers.set("last-event-id", id);
    return headers;
  }

  #opened(response: Response, abort: AbortController): void {
    this.#watch = response.__watch;
    if (this.#abort !== abort || this.#state === CLOSED) return;
    if (response.status !== 200 || !isEventStream(response.headers.get("content-type")) || response.body === null) {
      this.#fail();
      return;
    }
    this.#state = OPEN;
    // the origin of the final response URL after any redirects (WHATWG HTML 9.2.6); an empty URL keeps the request's
    this.#origin = response.url !== "" ? new URL(response.url).origin : new URL(this.url).origin;
    this.#resetParser();
    this.dispatchEvent(new Event("open"));
    this.#pump(response, abort);
  }

  // Reads the body chunk by chunk (std's own promises: then-chains, not await).
  #pump(response: Response, abort: AbortController): void {
    const reader = response.body!.getReader() as ReadableStreamDefaultReader<Uint8Array>;
    const decoder = new __Utf8StreamDecoder();
    const step = (): void => {
      reader.read().then((value: unknown): void => {
        if (this.#abort !== abort) return;
        const chunk = value as { done: boolean; value: unknown };
        if (chunk.done) {
          this.#feed(decoder.chunk(undefined, false));
          if (this.#abort === abort) this.#reestablish();
          return;
        }
        this.#feed(decoder.chunk(chunk.value, true));
        if (this.#abort !== abort) return;
        if (this.#tasks.length < WAITING_TASKS) step();
        else this.#resume = step;
      }, (): void => {
        if (this.#abort === abort) this.#reestablish();
      });
    };
    step();
  }

  // "Reestablish the connection": CONNECTING, `error`, then a new request after the reconnection time.
  #reestablish(): void {
    if (this.#state === CLOSED) return;
    this.#abort = null;
    // the state change is part of the queued task too: listeners of events still queued see the state they were parsed in
    this.#queue((): void => {
      if (this.#state === CLOSED) return;
      this.#state = CONNECTING;
      this.dispatchEvent(new Event("error"));
      if (this.#state !== CONNECTING) return;
      this.#timer = setTimeout((): void => {
        this.#timer = -1;
        if (this.#state === CONNECTING) this.#connect();
      }, this.#reconnectMs);
      __timerUnref(this.#timer); // as Node: a program that only waits to connect again ends
    });
  }

  // "Fail the connection": CLOSED and `error`, never reconnected.
  #fail(): void {
    // failing the connection also aborts its fetch: nobody reads the body any more
    const abort = this.#abort;
    this.#abort = null;
    if (abort !== null) abort.abort();
    this.#queue((): void => {
      this.#state = CLOSED;
      this.dispatchEvent(new Event("error"));
    });
  }

  #resetParser(): void {
    this.#line = "";
    this.#afterCR = false;
    this.#data = "";
    this.#hasData = false;
    this.#eventType = "";
    this.#idBuffer = this.#lastEventId; // an uncommitted `id:` of a dropped connection must not leak into the next one
  }

  // Splits decoded text into lines (CRLF, LF and CR end a line; a CRLF may straddle two chunks).
  #feed(text: string): void {
    const n = str.len(text);
    let start = 0;
    for (let i = 0; i < n; i++) {
      const c = str.code(text, i);
      if (c === 0x0a && this.#afterCR && i === start) {
        // the LF of a CRLF whose CR ended the previous line
        this.#afterCR = false;
        start = i + 1;
        continue;
      }
      this.#afterCR = false;
      if (c === 0x0a || c === 0x0d) {
        const line = this.#line + text.slice(start, i);
        this.#line = "";
        this.#afterCR = c === 0x0d;
        start = i + 1;
        this.#processLine(line);
        if (this.#state === CLOSED) return;
      }
    }
    if (start < n) this.#line += text.slice(start, n);
  }

  #processLine(line: string): void {
    if (line === "") {
      this.#dispatch();
      return;
    }
    const colon = line.indexOf(":");
    if (colon === 0) return;
    let field: string;
    let value: string;
    if (colon < 0) {
      field = line;
      value = "";
    } else {
      field = line.slice(0, colon);
      value = line.slice(str.len(line) > colon + 1 && str.code(line, colon + 1) === 0x20 ? colon + 2 : colon + 1);
    }
    if (field === "data") {
      this.#data += value + "\n";
      this.#hasData = true;
    } else if (field === "event") {
      this.#eventType = value;
    } else if (field === "id") {
      if (value.indexOf("\u0000") < 0) this.#idBuffer = value;
    } else if (field === "retry") {
      // setTimeout takes a 32-bit signed delay: a larger one would overflow into a 1 ms timer (a reconnect storm)
      if (allDigits(value)) this.#reconnectMs = Math.min(Number(value), MAX_RECONNECT_MS);
    }
  }

  #dispatch(): void {
    this.#lastEventId = this.#idBuffer;
    if (!this.#hasData) {
      this.#data = "";
      this.#eventType = "";
      return;
    }
    let data = this.#data;
    if (str.len(data) > 0 && str.code(data, str.len(data) - 1) === 0x0a) data = data.slice(0, str.len(data) - 1);
    const type = this.#eventType === "" ? "message" : this.#eventType;
    this.#data = "";
    this.#hasData = false;
    this.#eventType = "";
    if (this.#state === CLOSED) return;
    const event = new MessageEvent(type, { data, origin: this.#origin, lastEventId: this.#lastEventId });
    this.#queue((): void => {
      if (this.#state === CLOSED) return;
      if (this.#watch !== null) this.#watch.inspectEvent(event.type, event.lastEventId, event.data as string);
      this.dispatchEvent(event);
    });
  }
}

export { EventSource as __lib_EventSource };
