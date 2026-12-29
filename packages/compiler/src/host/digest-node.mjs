// Node implementation of the host seam #digest: `node:crypto`.
import { createHash } from 'node:crypto';

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function sha1(data) {
  const b = createHash('sha1').update(data).digest();
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
}
