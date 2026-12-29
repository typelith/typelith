// lith:compress on Node, for the V8JS baselines (tools/trace.mjs) and the driver on Node: the same API as
// packages/std/src/lith/compress.ts over node:zlib. The compressed bytes are zlib's (the native side's, miniz_oxide's, differ;
// each side reads the other's).
import * as zlib from 'node:zlib';

const view = (b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
const level = (l) => ({ level: l ?? 6 });

export const gzipSync = (data, l) => view(zlib.gzipSync(data, level(l)));
export const gunzipSync = (data) => view(zlib.gunzipSync(data));
export const deflateSync = (data, l) => view(zlib.deflateSync(data, level(l)));
export const inflateSync = (data) => view(zlib.inflateSync(data));
export const deflateRawSync = (data, l) => view(zlib.deflateRawSync(data, level(l)));
export const inflateRawSync = (data) => view(zlib.inflateRawSync(data));
export const brotliDecompressSync = (data) => view(zlib.brotliDecompressSync(data));
export const crc32 = (data, value) => zlib.crc32(data, value ?? 0) >>> 0;
