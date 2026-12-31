import { Http, type WebSocketHandle, type WebSocketEvent } from "lith:internal:system";
import { Blob } from "../binary/blob.js";
import { __isToken } from "./headers.js";
import { Event, EventTarget } from "../async/events.js";
import { DOMException, TypeError } from "../values/errors.js";
import { __cryptoView, __utf8Encode, SharedArrayBuffer } from "../binary/buffer.js";
import { queueMicrotask } from "../async/timers.js";
import { URL } from "../url/url.js";

export class MessageEvent extends Event {
  override get "@@toStringTag"(): string { return "MessageEvent"; }
  data: string | ArrayBuffer | Uint8Array | Blob;
  // lastEventId is of EventSource's events only
  origin: string;
  lastEventId: string;
  constructor(type: string, init: { data: string | ArrayBuffer | Uint8Array | Blob; origin?: string; lastEventId?: string }) {
    super(type);
    this.data = init.data;
    this.origin = init.origin === undefined ? "" : init.origin;
    this.lastEventId = init.lastEventId === undefined ? "" : init.lastEventId;
  }
}

export class CloseEvent extends Event {
  override get "@@toStringTag"(): string { return "CloseEvent"; }
  code: number;
  reason: string;
  wasClean: boolean;
  constructor(type: string, init: { code: number; reason: string; wasClean: boolean }) {
    super(type);
    this.code = init.code;
    this.reason = init.reason;
    this.wasClean = init.wasClean;
  }
}

// "Get a URL record" of the WebSocket constructor.
function socketUrl(url: string): URL {
  let parsed: URL;
  try { parsed = new URL(url); }
  catch { throw new DOMException("Invalid WebSocket URL: " + url, "SyntaxError"); }
  if (parsed.protocol === "http:") parsed.protocol = "ws:";
  else if (parsed.protocol === "https:") parsed.protocol = "wss:";
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") throw new DOMException("A WebSocket URL is ws:, wss:, http: or https:, not " + parsed.protocol, "SyntaxError");
  if (parsed.href.includes("#")) throw new DOMException("A WebSocket URL has no fragment", "SyntaxError");
  return parsed;
}

// An event handler attribute: a listener that keeps the place of its first function while it is replaced, until it is null.
class Handler<E extends Event> {
  #run: ((e: E) => void) | null = null;
  #listener: ((e: Event) => void) | null = null;
  get(): ((e: E) => void) | null { return this.#run; }
  set(target: EventTarget, type: string, run: ((e: E) => void) | null): void {
    this.#run = run;
    if (run === null) {
      if (this.#listener !== null) target.removeEventListener(type, this.#listener);
      this.#listener = null;
    } else if (this.#listener === null) {
      this.#listener = (e: Event): void => { this.#run?.call(target, e as E); };
      target.addEventListener(type, this.#listener);
    }
  }
}

export class WebSocket extends EventTarget {
  override get "@@toStringTag"(): string { return "WebSocket"; }
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readonly url: string;
  readonly #origin: string;
  // "uint8array" is a Typelith extension that exposes the received view directly.
  #binaryType: string = "blob";
  #protocol: string = "";
  #discarded: number = 0;
  get protocol(): string { return this.#protocol; }
  get bufferedAmount(): number { return this.#discarded + this.#socket.bufferedAmount(); }
  get binaryType(): string { return this.#binaryType; }
  set binaryType(value: string) {
    if (value === "blob" || value === "arraybuffer" || value === "uint8array") this.#binaryType = value;
  }
  #onopen = new Handler<Event>();
  #onerror = new Handler<Event>();
  #onmessage = new Handler<MessageEvent>();
  #onclose = new Handler<CloseEvent>();
  get onopen(): ((e: Event) => void) | null { return this.#onopen.get(); }
  set onopen(run: ((e: Event) => void) | null) { this.#onopen.set(this, "open", run); }
  get onerror(): ((e: Event) => void) | null { return this.#onerror.get(); }
  set onerror(run: ((e: Event) => void) | null) { this.#onerror.set(this, "error", run); }
  get onmessage(): ((e: MessageEvent) => void) | null { return this.#onmessage.get(); }
  set onmessage(run: ((e: MessageEvent) => void) | null) { this.#onmessage.set(this, "message", run); }
  get onclose(): ((e: CloseEvent) => void) | null { return this.#onclose.get(); }
  set onclose(run: ((e: CloseEvent) => void) | null) { this.#onclose.set(this, "close", run); }
  #state: number = 0;
  #socket: WebSocketHandle;

  constructor(url: string, protocols?: string | string[], accepted?: WebSocketHandle) {
    super();
    const target = socketUrl(url);
    this.url = target.href;
    this.#origin = target.origin;
    const offered = typeof protocols === "string" ? [protocols] : protocols ?? [];
    const seen = new Set<string>();
    for (let i = 0; i < offered.length; i++) {
      const protocol = offered[i]!;
      if (!__isToken(protocol) || seen.has(protocol.toLowerCase())) {
        throw new DOMException("Invalid WebSocket protocol", "SyntaxError");
      }
      seen.add(protocol.toLowerCase());
    }
    this.#socket = accepted === undefined ? Http.connectWebSocket(this.url, offered.join(", ")) : accepted;
    this.#pump();
  }
  // The Rust side seals the socket once the peer's Close was taken (passive close, drain
  // phase): readyState is CLOSING from then on, until the close event.
  get readyState(): number { this.#sync(); return this.#state; }
  #sync(): void {
    if (this.#state === 1 && this.#socket.closing()) this.#state = 2;
  }

  // send() does not throw when data piles up: past the limit queued (16 MiB; a server socket: upgradeWebSocket's
  // maxMessageSize; 14 bytes of framing counted per message), or for one
  // message over the limit, the connection is closed with code 1009 and the data only counts in bufferedAmount.
  send(data: unknown): void {
    this.#sync();
    if (this.#state === 0) throw new DOMException("WebSocket is connecting", "InvalidStateError");
    // a BufferSource goes as the bytes of the view, not of its buffer
    const bytes = typeof data === "string" || data instanceof Blob ? null : __cryptoView(data, false)!;
    if (bytes !== null && SharedArrayBuffer.__stateOf(bytes.buffer) !== null) throw new TypeError("WebSocket cannot send shared memory");
    if (this.#state !== 1) {
      this.#discarded += bytes !== null ? bytes.length : data instanceof Blob ? data.size : __utf8Encode(data as string).length;
      return;
    }
    if (bytes !== null) this.#socket.sendBinary(bytes);
    else if (data instanceof Blob) {
      const pending = this.#socket.reserveBinary(data.size);
      data.bytes().then(all => pending.finish(all), () => pending.finish(undefined));
    } else this.#socket.sendText(data as string);
  }
  close(code?: number, reason: string = ""): void {
    if (code !== undefined && code !== 1000 && !(code >= 3000 && code <= 4999 && Number.isInteger(code))) {
      throw new DOMException("Invalid WebSocket close code", "InvalidAccessError");
    }
    if (__utf8Encode(reason).length > 123) throw new DOMException("Close reason too long", "SyntaxError");
    this.#sync();
    if (this.#state >= 2) return;
    this.#state = 2;
    // 0: no status code on the wire. A reason needs one.
    this.#socket.close(code ?? (reason === "" ? 0 : 1000), reason);
  }
  #closed(code: number, reason: string, clean: boolean): void {
    this.#state = 3;
    this.dispatchEvent(new CloseEvent("close", { code, reason, wasClean: clean }));
  }
  async #pump(): Promise<void> {
    for (;;) {
      let frame: WebSocketEvent;
      try {
        frame = await this.#socket.receive();
      } catch {
        this.#state = 3;
        this.dispatchEvent(new Event("error"));
        this.#closed(1006, "", false);
        return;
      }
      const kind = frame.kind;
      try {
        if (kind === "close") {
          this.#closed(frame.code, frame.text, frame.clean);
          return;
        }
        if (this.#state === 2) continue;
        if (kind === "open") {
          this.#protocol = frame.text;
          this.#state = 1;
          this.dispatchEvent(new Event("open"));
        } else {
          const bytes = frame.bytes;
          const data = bytes === undefined ? frame.text : this.#binaryType === "blob"
            ? new Blob([bytes]) : this.#binaryType === "uint8array" ? new Uint8Array(bytes) : bytes;
          this.dispatchEvent(new MessageEvent("message", { data, origin: this.#origin }));
        }
      } catch (err) {
        queueMicrotask((): void => { throw err; });
        if (this.#state === 3) return;
      }
    }
  }
}

export { WebSocket as __lib_WebSocket, MessageEvent as __lib_MessageEvent, CloseEvent as __lib_CloseEvent };
