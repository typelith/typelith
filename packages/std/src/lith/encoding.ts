// Character conversion is stateful (including ISO-2022-JP). Framing operates on
// decoded strings and owns no native state.
import { Encoding, type TextCodec } from "lith:internal:system";
import { TextDecoder, TextEncoder } from "../text/text-encoding.js";
import { RangeError, SyntaxError } from "../values/errors.js";
import { TransformStream as NativeTransform } from "../streams/transform.js";
import { hexDecoder, hexEncoder } from "../text/hex.js";
import { events, lines } from "./framing.js";
import { parseHost } from "../url/url-host.js";
import { JSON$parse } from "../serialization/json.js";

export function domainToASCII(domain: string): string {
  return parseHost(domain, false) ?? "";
}
export function domainToUnicode(domain: string): string {
  const ascii = domainToASCII(domain);
  return ascii.startsWith("[") ? ascii : Encoding.domainToUnicode(ascii);
}

export function detectBom(data: Uint8Array): string | undefined {
  if (data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) return "utf-8";
  if (data[0] === 0xfe && data[1] === 0xff) return "utf-16be";
  if (data[0] === 0xff && data[1] === 0xfe) return "utf-16le";
  return undefined;
}

export class CharsetEncoder {
  readonly encoding: string;
  #codec: TextCodec;
  #pending = "";
  constructor(charset = "utf-8") {
    const name = Encoding.nameForLabel(charset);
    if (!name || name === "replacement") throw new RangeError("Unsupported charset " + charset);
    this.encoding = name;
    this.#codec = Encoding.encoder(name);
  }
  encode(input = "", options?: { stream?: boolean }): Uint8Array {
    let text = this.#pending + input;
    this.#pending = "";
    const stream = options?.stream === true;
    const last = text.charCodeAt(text.length - 1);
    if (stream && last >= 0xd800 && last <= 0xdbff) {
      this.#pending = text.slice(-1);
      text = text.slice(0, -1);
    }
    return this.#codec.encode(text, stream);
  }
}
export class CharsetDecoder {
  #decoder: TextDecoder;
  constructor(charset = "utf-8", options?: TextDecoderOptions) {
    this.#decoder = new TextDecoder(charset, options);
  }
  get encoding(): string { return this.#decoder.encoding; }
  decode(data?: Uint8Array, options?: TextDecodeOptions): string { return this.#decoder.decode(data, options); }
}
export function encode(text: string, charset = "utf-8"): Uint8Array {
  if (charset === "utf-8") return new TextEncoder().encode(text) as unknown as Uint8Array;
  return new CharsetEncoder(charset).encode(text);
}
export function decode(data: Uint8Array, charset = "utf-8", options?: TextDecoderOptions): string {
  return new TextDecoder(charset, options).decode(data);
}

class CodecStream<I, O> {
  readonly readable: ReadableStream<O>;
  readonly writable: WritableStream<I>;
  constructor(transformer: Transformer<I, O>) {
    const stream = new NativeTransform<I, O>(transformer);
    this.readable = stream.readable as unknown as ReadableStream<O>;
    this.writable = stream.writable as unknown as WritableStream<I>;
  }
}

export class CharsetEncoderStream extends CodecStream<string, Uint8Array> {
  constructor(charset = "utf-8") {
    const codec = new CharsetEncoder(charset);
    super({
      transform(chunk, c) {
        const bytes = codec.encode(chunk, { stream: true });
        if (bytes.length) c.enqueue(bytes);
      },
      flush(c) {
        const bytes = codec.encode();
        if (bytes.length) c.enqueue(bytes);
      },
    });
  }
}
export class CharsetDecoderStream extends CodecStream<Uint8Array, string> {
  constructor(charset = "utf-8", options?: TextDecoderOptions) {
    const codec = new CharsetDecoder(charset, options);
    super({
      transform(chunk, c) {
        const text = codec.decode(chunk, { stream: true });
        if (text) c.enqueue(text);
      },
      flush(c) {
        const text = codec.decode();
        if (text) c.enqueue(text);
      },
    });
  }
}

// Encode complete triples only. Copy the tail so it cannot retain the input buffer.
export class Base64EncoderStream extends CodecStream<Uint8Array, string> {
  constructor() {
    let tail = new Uint8Array(0);
    super({
      transform(chunk, c) {
        let input = chunk;
        if (tail.length !== 0) {
          input = new Uint8Array(tail.length + chunk.length);
          input.set(tail);
          input.set(chunk, tail.length);
        }
        const end = input.length - input.length % 3;
        tail = input.slice(end);
        if (end > 0) c.enqueue(input.subarray(0, end).toBase64());
      },
      flush(c) { if (tail.length) c.enqueue(tail.toBase64()); },
    });
  }
}
function unbase64(text: string): Uint8Array {
  try { return Uint8Array.fromBase64(text); } catch { throw new SyntaxError("Invalid base64"); }
}
export class Base64DecoderStream extends CodecStream<string, Uint8Array> {
  constructor() {
    let pending = "";
    super({
      transform(chunk, c) {
        const text = pending + chunk.replace(/[\t\n\f\r ]/g, "");
        const pad = text.indexOf("=");
        const end = pad === -1 ? text.length : pad;
        const n = end - end % 4;
        if (n) c.enqueue(unbase64(text.slice(0, n)));
        pending = text.slice(n);
        if (pending.length > 4 || pending.startsWith("=")) throw new SyntaxError("Invalid base64");
      },
      flush(c) { if (pending) c.enqueue(unbase64(pending)); },
    });
  }
}
export class HexEncoderStream extends CodecStream<Uint8Array, string> {
  constructor() { super(hexEncoder()); }
}
export class HexDecoderStream extends CodecStream<string, Uint8Array> {
  constructor() { super(hexDecoder()); }
}
export class TextLineStream extends CodecStream<string, string> {
  constructor() { super(lines<string>(false, (line, c) => c.enqueue(line))); }
}
export class JsonLinesStream extends CodecStream<string, unknown> {
  constructor() { super(lines<unknown>(false, (line, c) => c.enqueue(JSON$parse(line)))); }
}
export interface ServerSentEvent {
  event: string;
  data: string;
  id: string;
  retry: number | undefined;
}
export class ServerSentEventStream extends CodecStream<string, ServerSentEvent> {
  constructor() { super(events<ServerSentEvent>((event, data, id, retry) => ({ event, data, id, retry }))); }
}
