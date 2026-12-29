// Node implementation of the host seam #compress: `node:zlib`.
import { crc32 as zlibCrc32, deflateSync, inflateRawSync, inflateSync } from 'node:zlib';

const bytes = (b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
export const crc32 = (data) => zlibCrc32(data);
export const inflateRaw = (data) => bytes(inflateRawSync(data));
export const inflate = (data) => bytes(inflateSync(data));
export const deflate = (data) => bytes(deflateSync(data));
