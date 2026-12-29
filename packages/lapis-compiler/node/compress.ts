// #compress on Node (the default condition; contract: src/host/compress.d.ts): node:zlib.
import * as zlib from "node:zlib";
import type * as C from "../src/host/compress.js";

export function deflateRawSync(data: Uint8Array, level: number): Uint8Array {
  return zlib.deflateRawSync(data, { level });
}

export function inflateSync(data: Uint8Array): Uint8Array {
  return zlib.inflateSync(data);
}

export function brotliDecompressSync(data: Uint8Array): Uint8Array {
  return zlib.brotliDecompressSync(data);
}

export function crc32(data: Uint8Array): number {
  return zlib.crc32(data) >>> 0;
}

deflateRawSync satisfies typeof C.deflateRawSync;
inflateSync satisfies typeof C.inflateSync;
brotliDecompressSync satisfies typeof C.brotliDecompressSync;
crc32 satisfies typeof C.crc32;
