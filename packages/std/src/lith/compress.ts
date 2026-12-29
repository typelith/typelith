// Independent leaves. Async calls run on the blocking pool.
import { Compress } from "lith:internal:system";
import { __bytesOf } from "../binary/bytes-util.js";
import { __maxOutputLength } from "../binary/compress-limit.js";

function levelOf(level: number | undefined, min: number, max: number, fallback: number): number {
  if (level === undefined || (max === 9 && level === -1)) return fallback;
  if (level < min || level > max || Math.floor(level) !== level) {
    throw new RangeError('The value of "options.level" is out of range. It must be >= ' + min + ' and <= ' + max + '. Received ' + String(level));
  }
  return level;
}

/** `maxOutputLength` as in `node:zlib`: decompressing past it throws a RangeError (`ERR_BUFFER_TOO_LARGE`).
 * The default is no limit of its own, so give one for data that comes from outside. */
export interface DecompressOptions { maxOutputLength?: number }

function maxOf(options: DecompressOptions | undefined): number {
  return __maxOutputLength(options?.maxOutputLength);
}

export function crc32(data: string | Uint8Array, value?: number): number {
  return Compress.crc32(__bytesOf(data), value === undefined ? 0 : value >>> 0);
}

export function gzipSync(data: string | Uint8Array, level?: number): Uint8Array {
  return Compress.gzipSync(__bytesOf(data), levelOf(level, -1, 9, 6));
}

export function gzip(data: string | Uint8Array, level?: number): Promise<Uint8Array> {
  return Compress.gzip(__bytesOf(data), levelOf(level, -1, 9, 6));
}

export function gunzipSync(data: Uint8Array, options?: DecompressOptions): Uint8Array {
  return Compress.gunzipSync(data, maxOf(options));
}

export function gunzip(data: Uint8Array, options?: DecompressOptions): Promise<Uint8Array> {
  return Compress.gunzip(data, maxOf(options));
}

export function deflateSync(data: string | Uint8Array, level?: number): Uint8Array {
  return Compress.deflateSync(__bytesOf(data), levelOf(level, -1, 9, 6));
}

export function deflate(data: string | Uint8Array, level?: number): Promise<Uint8Array> {
  return Compress.deflate(__bytesOf(data), levelOf(level, -1, 9, 6));
}

export function inflateSync(data: Uint8Array, options?: DecompressOptions): Uint8Array {
  return Compress.inflateSync(data, maxOf(options));
}

export function inflate(data: Uint8Array, options?: DecompressOptions): Promise<Uint8Array> {
  return Compress.inflate(data, maxOf(options));
}

export function deflateRawSync(data: string | Uint8Array, level?: number): Uint8Array {
  return Compress.deflateRawSync(__bytesOf(data), levelOf(level, -1, 9, 6));
}

export function deflateRaw(data: string | Uint8Array, level?: number): Promise<Uint8Array> {
  return Compress.deflateRaw(__bytesOf(data), levelOf(level, -1, 9, 6));
}

export function inflateRawSync(data: Uint8Array, options?: DecompressOptions): Uint8Array {
  return Compress.inflateRawSync(data, maxOf(options));
}

export function inflateRaw(data: Uint8Array, options?: DecompressOptions): Promise<Uint8Array> {
  return Compress.inflateRaw(data, maxOf(options));
}

export function brotliCompressSync(data: string | Uint8Array, level?: number): Uint8Array {
  return Compress.brotliCompressSync(__bytesOf(data), levelOf(level, 0, 11, 11));
}

export function brotliCompress(data: string | Uint8Array, level?: number): Promise<Uint8Array> {
  return Compress.brotliCompress(__bytesOf(data), levelOf(level, 0, 11, 11));
}

export function brotliDecompressSync(data: Uint8Array, options?: DecompressOptions): Uint8Array {
  return Compress.brotliDecompressSync(data, maxOf(options));
}

export function brotliDecompress(data: Uint8Array, options?: DecompressOptions): Promise<Uint8Array> {
  return Compress.brotliDecompress(data, maxOf(options));
}

export function zstdCompressSync(data: string | Uint8Array, level?: number): Uint8Array {
  return Compress.zstdCompressSync(__bytesOf(data), levelOf(level, -131072, 22, 3));
}

export function zstdCompress(data: string | Uint8Array, level?: number): Promise<Uint8Array> {
  return Compress.zstdCompress(__bytesOf(data), levelOf(level, -131072, 22, 3));
}

export function zstdDecompressSync(data: Uint8Array, options?: DecompressOptions): Uint8Array {
  return Compress.zstdDecompressSync(data, maxOf(options));
}

export function zstdDecompress(data: Uint8Array, options?: DecompressOptions): Promise<Uint8Array> {
  return Compress.zstdDecompress(data, maxOf(options));
}
