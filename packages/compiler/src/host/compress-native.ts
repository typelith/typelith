// Native implementation of the host seam #compress: `lith:compress` (packages/std/src/lith/compress.ts).
import { crc32 as crc, deflateSync, inflateRawSync, inflateSync } from "lith:compress";

export function crc32(data: Uint8Array): number { return crc(data); }
export function inflateRaw(data: Uint8Array): Uint8Array { return inflateRawSync(data); }
export function inflate(data: Uint8Array): Uint8Array { return inflateSync(data); }
export function deflate(data: Uint8Array): Uint8Array { return deflateSync(data); }
