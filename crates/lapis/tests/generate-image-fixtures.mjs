// Deterministic small PNG boundary fixtures. CRC/Adler are deliberately ignored
// by the legacy decoder. Run from repo root; then capture the native oracle.
import { deflateSync, constants } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
const dir = new URL('./fixtures/', import.meta.url);
mkdirSync(dir, { recursive: true });
function chunk(type, bytes) {
  const out = Buffer.alloc(bytes.length + 12);
  out.writeUInt32BE(bytes.length); out.write(type, 4); out.set(bytes, 8); return out;
}
function png(name, type, depth, samples, extra = [], options = {}) {
  const header = Buffer.alloc(13); header.writeUInt32BE(2); header.writeUInt32BE(1, 4); header[8] = depth; header[9] = type;
  const data = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), ...extra,
    chunk('IDAT', deflateSync(Buffer.from([0, ...samples]), options)), chunk('IEND', Buffer.alloc(0))]);
  writeFileSync(new URL(name + '.png', dir), data);
}
for (const depth of [1, 2, 4, 8]) {
  const row = depth === 8 ? [0, 255] : [(2 ** depth - 1) << (8 - 2 * depth)];
  png('gray' + depth, 0, depth, row, [chunk('tRNS', Buffer.from([0, 0]))]);
}
png('gray-alpha8', 4, 8, [200, 128, 100, 255]);
png('gray-alpha16', 4, 16, [200, 7, 128, 9, 100, 8, 255, 7]);
png('rgb16', 2, 16, [255, 1, 128, 2, 64, 3, 10, 4, 20, 5, 30, 6], [chunk('tRNS', Buffer.from([255, 1, 128, 2, 64, 3]))]);
png('rgba16', 6, 16, [255, 1, 128, 2, 64, 3, 128, 4, 10, 5, 20, 6, 30, 7, 255, 8]);
for (const [name, options] of [['stored', {level: 0}], ['fixed', {strategy: constants.Z_FIXED}]])
  png(name, 6, 8, [255, 128, 64, 128, 10, 20, 30, 255], [], options);
png('palette1', 3, 1, [0x40], [chunk('PLTE', Buffer.from([255, 0, 0, 0, 128, 255])), chunk('tRNS', Buffer.from([128, 255]))]);
// Three non-interleaved sequential scans, with 2x2 Y sampling and odd dimensions.
const segment = (m, bytes) => Buffer.from([255, m, (bytes.length + 2) >> 8, (bytes.length + 2) & 255, ...bytes]);
const jpeg = [Buffer.from([255, 216]), segment(0xdb, [0, ...Array(64).fill(1)]),
  segment(0xc4, [0, 1, ...Array(15).fill(0), 0, 16, 1, ...Array(15).fill(0), 0]),
  segment(0xc1, [8, 0, 9, 0, 9, 3, 1, 0x22, 0, 2, 0x11, 0, 3, 0x11, 0])];
for (const id of [1, 2, 3]) jpeg.push(segment(0xda, [1, id, 0, 0, 63, 0]), Buffer.from([id === 1 ? 0 : 0x3f]));
jpeg.push(Buffer.from([255, 217]));
writeFileSync(new URL('separate-scans.jpg', dir), Buffer.concat(jpeg));
