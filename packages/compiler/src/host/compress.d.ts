// Host seam #compress (imports of package.json): CRC-32 and DEFLATE / zlib. The native host maps it to `lith:compress`, the Node host to
// `node:zlib`. CRC and decompression are standard algorithms and byte-identical on both; compression only guarantees a round trip (PNG frames of the recorder; in no cache key).
/** CRC-32 (IEEE 802.3): ZIP entries and PNG chunks. */
export function crc32(data: Uint8Array): number;
/** Inflates raw DEFLATE (RFC 1951; ZIP entries). A bad stream throws. */
export function inflateRaw(data: Uint8Array): Uint8Array;
/** Inflates a zlib stream (RFC 1950; PNG IDAT). A bad stream throws. */
export function inflate(data: Uint8Array): Uint8Array;
/** Compresses into a zlib stream. */
export function deflate(data: Uint8Array): Uint8Array;
