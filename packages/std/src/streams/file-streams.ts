// lith:fs readStream / writeStream: a lith::io::Reader / Writer over the file (crates/lith/src/rt/fs.rs), crossed
// by native-io.ts as a byte ReadableStream / a WritableStream<Uint8Array>; errors are Node's fs errors made in Rust.
import { Fs } from "lith:internal:system";
import { Uint8Array as RtUint8Array } from "../binary/buffer.js";
import { __toNumber } from "../values/core.js";
import { TypeError } from "../values/errors.js";
import { ReadableStream as RtReadableStream } from "./readable.js";
import { WritableStream as RtWritableStream } from "./writable.js";

export function __fileReadable(path: string, chunkSize: unknown): RtReadableStream<RtUint8Array> {
  const size = chunkSize === undefined ? 65536 : __toNumber(chunkSize);
  if (!(size >= 1 && size <= 1048576) || size % 1 !== 0) throw new TypeError("chunkSize must be an integer in 1..1048576");
  return Fs.readStream(path, size);
}

export function __fileWritable(path: string, append: boolean): RtWritableStream<RtUint8Array> {
  return Fs.writeStream(path, append);
}
