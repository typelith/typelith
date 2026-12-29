/** Bytes in memory no other thread can write: what the DOM library calls `Uint8Array<ArrayBuffer>`, which goes into `new Blob([bytes])`. Views have
 * no type parameter in Typelith's own library, so that name does not check there; what `slice` returns is the same type in both. For results:
 * parameters take any Uint8Array. */
export type Bytes = ReturnType<Uint8Array["slice"]>;

/** `bytes` as they are, or a copy when they are of shared memory. */
export function ownBytes(bytes: Uint8Array): Bytes {
  const { buffer } = bytes;
  return buffer instanceof ArrayBuffer ? new Uint8Array(buffer, bytes.byteOffset, bytes.byteLength) : bytes.slice();
}
