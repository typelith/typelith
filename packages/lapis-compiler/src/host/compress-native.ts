// #compress in a native Typelith program (the `lith` condition; contract: compress.d.ts): lith:compress
// (crates/lith-io/src/compress.rs: flate2 / miniz_oxide, brotli-decompressor, crc32fast).
// The deflated bytes differ from zlib's (Node's #compress): the resource pack is compared by its decompressed entries,
// and each side reads the other's.
import * as zlib from "lith:compress";
import type * as C from "./compress.js";

export function deflateRawSync(data: Uint8Array, level: number): Uint8Array {
  return zlib.deflateRawSync(data, level);
}

export function inflateSync(data: Uint8Array): Uint8Array {
  return zlib.inflateSync(data);
}

export function brotliDecompressSync(data: Uint8Array): Uint8Array {
  return zlib.brotliDecompressSync(data);
}

export function crc32(data: Uint8Array): number {
  return zlib.crc32(data);
}

deflateRawSync satisfies typeof C.deflateRawSync;
inflateSync satisfies typeof C.inflateSync;
brotliDecompressSync satisfies typeof C.brotliDecompressSync;
crc32 satisfies typeof C.crc32;
