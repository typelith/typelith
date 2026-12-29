import { crc32, deflate, inflate } from "#compress";

// The recorder's PNG codec: frames come from the target as RGBA8 PNGs (stored zlib blocks), the recorder keeps
// them on disk compressed and rebuilds contact sheets from them. zlib itself is the host's (#compress), so the driver runs
// unchanged on the native host.

export interface Raster {
  w: number;
  h: number;
  /** RGBA, row-major, 4 bytes per pixel. */
  data: Uint8Array;
}

// ───────── PNG ─────────

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function chunk(type: string, body: Uint8Array): Uint8Array {
  const head = new Uint8Array(8 + body.length + 4);
  const view = new DataView(head.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) head[4 + i] = type.charCodeAt(i);
  head.set(body, 8);
  view.setUint32(8 + body.length, crc32(head.subarray(4, 8 + body.length)));
  return head;
}

/** Encode with filter Up (row 0: None) and compressed zlib. */
export function encodePng(r: Raster): Uint8Array {
  const stride = r.w * 4;
  const raw = new Uint8Array((stride + 1) * r.h);
  for (let y = 0; y < r.h; y++) {
    const at = y * (stride + 1);
    const row = y * stride;
    if (y === 0) {
      raw[at] = 0;
      raw.set(r.data.subarray(row, row + stride), at + 1);
    } else {
      raw[at] = 2;
      for (let x = 0; x < stride; x++) raw[at + 1 + x] = (r.data[row + x]! - r.data[row - stride + x]!) & 255;
    }
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, r.w);
  view.setUint32(4, r.h);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const parts = [chunk("IHDR", ihdr), chunk("IDAT", deflate(raw)), chunk("IEND", new Uint8Array(0))];
  let total = SIGNATURE.length;
  for (const c of parts) total += c.length;
  const out = new Uint8Array(total);
  out.set(SIGNATURE, 0);
  let at = SIGNATURE.length;
  for (const c of parts) { out.set(c, at); at += c.length; }
  return out;
}

export function pngSize(bytes: Uint8Array): { w: number; h: number } {
  if (bytes.length < 24) throw Error("PNG: too short");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { w: view.getUint32(16), h: view.getUint32(20) };
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Largest filtered image decodePng inflates (1 GiB): a 25-byte header must not make the recorder allocate gigabytes. */
const MAX_FILTERED_BYTES = 1 << 30;

export function decodePng(bytes: Uint8Array): Raster {
  for (let i = 0; i < 8; i++) if (bytes[i] !== SIGNATURE[i]) throw Error("PNG: bad signature");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let w = 0, h = 0, channels = 0, ended = false;
  const parts: Uint8Array[] = [];
  let size = 0;
  for (let i = 8; !ended;) {
    if (i + 12 > bytes.length) throw Error("PNG: no IEND chunk");
    const n = view.getUint32(i);
    const type = String.fromCharCode(bytes[i + 4]!, bytes[i + 5]!, bytes[i + 6]!, bytes[i + 7]!);
    if (n > bytes.length - i - 12) throw Error(`PNG: truncated ${type} chunk`);
    if (crc32(bytes.subarray(i + 4, i + 8 + n)) !== view.getUint32(i + 8 + n)) throw Error(`PNG: bad CRC in ${type}`);
    const body = bytes.subarray(i + 8, i + 8 + n);
    if (type === "IHDR") {
      if (n !== 13) throw Error("PNG: bad IHDR length");
      w = view.getUint32(i + 8);
      h = view.getUint32(i + 12);
      const depth = bytes[i + 16]!, color = bytes[i + 17]!, interlace = bytes[i + 20]!;
      if (depth !== 8 || interlace !== 0 || (color !== 2 && color !== 6)) throw Error("PNG: only 8-bit RGB/RGBA without interlace");
      channels = color === 6 ? 4 : 3;
      if ((w * channels + 1) * h > MAX_FILTERED_BYTES) throw Error(`PNG: ${w}x${h} image too large`);
    } else if (type === "IDAT") { parts.push(body); size += n; }
    else if (type === "IEND") ended = true;
    i += n + 12;
  }
  if (!w || !h || !channels) throw Error("PNG: no image header");
  const joined = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { joined.set(p, at); at += p.length; }
  const raw = inflate(joined);
  const stride = w * channels;
  if (raw.length !== (stride + 1) * h) throw Error("PNG: image data of the wrong size");
  const pix = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]!;
    if (f > 4) throw Error("PNG: bad filter");
    const src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pix[dst + x - channels]! : 0;
      const b = y > 0 ? pix[dst - stride + x]! : 0;
      const c = x >= channels && y > 0 ? pix[dst - stride + x - channels]! : 0;
      const v = raw[src + x]!;
      pix[dst + x] = (f === 0 ? v : f === 1 ? v + a : f === 2 ? v + b : f === 3 ? v + ((a + b) >> 1) : v + paeth(a, b, c)) & 255;
    }
  }
  if (channels === 4) return { w, h, data: pix };
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = pix[i * 3]!;
    rgba[i * 4 + 1] = pix[i * 3 + 1]!;
    rgba[i * 4 + 2] = pix[i * 3 + 2]!;
    rgba[i * 4 + 3] = 255;
  }
  return { w, h, data: rgba };
}

/** The same pixels in fewer bytes: the target writes stored (uncompressed) blocks. Unchanged when it would not shrink. */
export function compactPng(bytes: Uint8Array): Uint8Array {
  const small = encodePng(decodePng(bytes));
  return small.length < bytes.length ? small : bytes;
}
