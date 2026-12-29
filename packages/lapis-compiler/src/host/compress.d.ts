// #compress — the compression lapis-compiler needs (the resource pack's deflate entries and CRC-32, WOFF / WOFF2 font
// metadata).:
//   lith     → src/host/compress-native.ts (lith:compress: flate2 / miniz_oxide — deflated bytes differ from zlib's)
//   types    → this contract
//   default  → node/compress.ts            (node:zlib)
// Do not implement compression here. The resource pack's bytes equal zlib's only on Node; across hosts compare the
// decompressed entries.

/** Raw DEFLATE (no zlib header) at `level` (0–9). */
export function deflateRawSync(data: Uint8Array, level: number): Uint8Array;
/** zlib-wrapped DEFLATE → the bytes (WOFF tables). */
export function inflateSync(data: Uint8Array): Uint8Array;
/** A Brotli stream → the bytes (WOFF2). */
export function brotliDecompressSync(data: Uint8Array): Uint8Array;
/** CRC-32 (ZIP / PNG polynomial) of `data`, as an unsigned 32-bit number. */
export function crc32(data: Uint8Array): number;
