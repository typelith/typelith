import { is, str, internalFields } from "lith:internal:core";
// TextEncoderStream / TextDecoderStream (WHATWG Encoding §7.4, §7.5) on top of TextEncoder /
// TextDecoder (packages/std/src/text/text-encoding.ts): transform streams whose transformer is internal.

import { __PlatformObject } from "../values/platform.js";
import { TypeError } from "../values/errors.js";
import { __rt_toString } from "../values/core.js";
import { TextDecoder, TextEncoder } from "../text/text-encoding.js";
import type { Uint8Array } from "../binary/buffer.js";
import { TransformStream, TransformStreamDefaultController } from "./transform.js";
import { ReadableStream } from "./readable.js";
import { WritableStream } from "./writable.js";

class __EncoderTransformer {
  encoder: TextEncoder;
  // a leading surrogate left at the end of the previous chunk, or -1
  pending: number;
  constructor() {
    this.encoder = new TextEncoder();
    this.pending = -1;
  }
  // TransformStream invokes these callbacks without a receiver.
  // "encode and enqueue a chunk"
  transform = (chunk: unknown, c: TransformStreamDefaultController<Uint8Array>): void => {
    let s = __rt_toString(chunk);
    if (this.pending >= 0) {
      s = str.concat(str.fromCodes([this.pending], 0, 1), s);
      this.pending = -1;
    }
    const n = str.len(s);
    if (n > 0) {
      const last = str.code(s, n - 1);
      if (last >= 0xd800 && last <= 0xdbff) {
        this.pending = last;
        s = str.slice(s, 0, n - 1);
      }
    }
    // lone surrogates become U+FFFD (USVString conversion in encode())
    if (str.len(s) === 0) return;
    c.enqueue(this.encoder.encode(s));
  };
  // "encode and flush"
  flush = (c: TransformStreamDefaultController<Uint8Array>): void => {
    if (this.pending >= 0) {
      c.enqueue(this.encoder.encode("\ufffd"));
    }
  }
}

function requireEncoderStream(v: unknown): TextEncoderStream {
  if (!(v instanceof TextEncoderStream)) throw new TypeError("Incompatible TextEncoderStream receiver");
  return v;
}

@internalFields
export class TextEncoderStream extends __PlatformObject {
  __transform: TransformStream<unknown, unknown>;
  constructor() {
    super();
    this.__transform = new TransformStream<unknown, unknown>(new __EncoderTransformer());
  }
  get encoding(): string {
    requireEncoderStream(this);
    return "utf-8";
  }
  get readable(): ReadableStream<Uint8Array> {
    return requireEncoderStream(this).__transform.__readable as ReadableStream<Uint8Array>;
  }
  get writable(): WritableStream<string> {
    return requireEncoderStream(this).__transform.__writable as WritableStream<string>;
  }
}

class __DecoderTransformer {
  constructor(public decoder: TextDecoder) {}
  // "decode and enqueue a chunk"
  transform = (chunk: unknown, c: TransformStreamDefaultController<string>): void => {
    if (is.undefined(chunk) || is.null(chunk)) throw new TypeError("TextDecoderStream: chunks must be ArrayBuffer or ArrayBufferView objects");
    const s = this.decoder.decode(chunk, { stream: true });
    if (str.len(s) > 0) c.enqueue(s);
  };
  // "flush and enqueue"
  flush = (c: TransformStreamDefaultController<string>): void => {
    const s = this.decoder.decode();
    if (str.len(s) > 0) c.enqueue(s);
    // Node terminates the stream at the end of the flush (lib/internal/webstreams/encoding.js)
    c.terminate();
  }
}

function requireDecoderStream(v: unknown): TextDecoderStream {
  if (!(v instanceof TextDecoderStream)) throw new TypeError("Incompatible TextDecoderStream receiver");
  return v;
}

@internalFields
export class TextDecoderStream extends __PlatformObject {
  __decoder: TextDecoder;
  __transform: TransformStream<unknown, unknown>;
  constructor(label?: unknown, options?: unknown) {
    super();
    const d = new TextDecoder(label, options);
    this.__decoder = d;
    this.__transform = new TransformStream<unknown, unknown>(new __DecoderTransformer(d));
  }
  get encoding(): string {
    return requireDecoderStream(this).__decoder.encoding;
  }
  get fatal(): boolean {
    return requireDecoderStream(this).__decoder.fatal;
  }
  get ignoreBOM(): boolean {
    return requireDecoderStream(this).__decoder.ignoreBOM;
  }
  get readable(): ReadableStream<string> {
    return requireDecoderStream(this).__transform.__readable as ReadableStream<string>;
  }
  get writable(): WritableStream<unknown> {
    return requireDecoderStream(this).__transform.__writable as WritableStream<unknown>;
  }
}

export {
  TextDecoderStream as __lib_TextDecoderStream,
  TextEncoderStream as __lib_TextEncoderStream,
};
