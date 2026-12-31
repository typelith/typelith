// The Web surface over the bounded CompressionState.
import { __PlatformObject } from "../values/platform.js";
import {
  compressionGzip, compressionGunzip, compressionDeflate, compressionDeflateRaw, compressionInflate,
  compressionInflateRaw, compressionBrotli, compressionUnbrotli, compressionZstd, compressionUnzstd,
  compressionStep, type Opaque,
} from "lith:internal:system";
import { Uint8Array, __cryptoView } from "../binary/buffer.js";
import { TransformStream, type TransformStreamDefaultController } from "./transform.js";
import { __rsControllerCanCloseOrEnqueue, type ReadableStream } from "./readable.js";
import type { WritableStream } from "./writable.js";
import { Promise } from "../async/promise.js";
import { __sResolved, __sThen } from "./stream-util.js";
import { RangeError, TypeError } from "../values/errors.js";
import { __maxOutputLength } from "../binary/compress-limit.js";

const WINDOW = 65536;
const NEED_OUTPUT = 1;

// Keep only the current suffix and one output window. A decoder can expand
// a single small input into many windows, even during flush.
function pump(state: Opaque, data: Uint8Array, eof: boolean, c: TransformStreamDefaultController<Uint8Array>, output: Output): Promise<unknown> {
  let pos = 0;
  const size = data.byteLength;
  const resume = (): Promise<unknown> => {
    while (true) {
      if (!__rsControllerCanCloseOrEnqueue(c.__stream.__readable.__controller!)) {
        return __sResolved(undefined);
      }
      const out = new Uint8Array(WINDOW);
      let p;
      try {
        p = compressionStep(state, data.subarray(pos, pos + WINDOW), out, eof);
      } catch (e) {
        // Compression Streams: data that cannot be processed is a TypeError.
        throw new TypeError((e as Error).message);
      }
      pos += p.consumed;
      if (p.produced > 0) {
        output.length += p.produced;
        if (output.length > output.max) {
          const error = new RangeError("Cannot create a Buffer larger than " + output.max + " bytes");
          error.code = "ERR_BUFFER_TOO_LARGE";
          throw error;
        }
        c.enqueue(out.subarray(0, p.produced));
      }
      if (pos === size && p.state !== NEED_OUTPUT) return __sResolved(undefined);
      if (c.__stream.__backpressure) return __sThen(c.__stream.__backpressureChangePromise!, resume, null);
    }
  };
  return resume();
}

// What the stream has produced, and the most it may.
interface Output { length: number; max: number }

class CodecStream extends __PlatformObject {
  #stream: TransformStream<unknown, Uint8Array>;
  constructor(state: Opaque, max: number) {
    super();
    const output: Output = { length: 0, max };
    this.#stream = new TransformStream<unknown, Uint8Array>({
      transform(chunk: unknown, controller: TransformStreamDefaultController<Uint8Array>): Promise<unknown> {
        const bytes = __cryptoView(chunk, false);
        if (bytes === null) throw new TypeError("Expected a BufferSource");
        return pump(state, bytes, false, controller, output);
      },
      flush(controller: TransformStreamDefaultController<Uint8Array>): Promise<unknown> {
        return pump(state, new Uint8Array(0), true, controller, output);
      },
    });
  }
  get readable(): ReadableStream<Uint8Array> { return this.#stream.readable; }
  get writable(): WritableStream<unknown> { return this.#stream.writable; }
}

export class CompressionStream extends CodecStream {
  get "@@toStringTag"(): string { return "CompressionStream"; }
  constructor(state: Opaque) { super(state, Number.MAX_SAFE_INTEGER); }
}
export class DecompressionStream extends CodecStream {
  get "@@toStringTag"(): string { return "DecompressionStream"; }
  constructor(state: Opaque, max: number) { super(state, max); }
}
export { CompressionStream as __lib_CompressionStream, DecompressionStream as __lib_DecompressionStream };

// Keep the format decision in the overloaded factory so a literal call only
// reaches its own native engine. A dynamic format uses the same body.
export function __lib_new_CompressionStream(format: string): CompressionStream {
  if (format === "brotli") return new CompressionStream(compressionBrotli());
  else if (format === "zstd") return new CompressionStream(compressionZstd());
  else if (format === "gzip") return new CompressionStream(compressionGzip());
  else if (format === "deflate") return new CompressionStream(compressionDeflate());
  else if (format === "deflate-raw") return new CompressionStream(compressionDeflateRaw());
  else throw new TypeError("Unknown compression format");
}

export function __lib_new_DecompressionStream(format: string, options?: { maxOutputLength?: number }): DecompressionStream {
  const max = __maxOutputLength(options?.maxOutputLength);
  if (format === "brotli") return new DecompressionStream(compressionUnbrotli(), max);
  else if (format === "zstd") return new DecompressionStream(compressionUnzstd(), max);
  else if (format === "gzip") return new DecompressionStream(compressionGunzip(), max);
  else if (format === "deflate") return new DecompressionStream(compressionInflate(), max);
  else if (format === "deflate-raw") return new DecompressionStream(compressionInflateRaw(), max);
  else throw new TypeError("Unknown compression format");
}
