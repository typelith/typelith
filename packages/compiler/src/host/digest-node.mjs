// Node implementation of the host seam #digest: `node:crypto`.
import { createHash } from 'node:crypto';

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}
