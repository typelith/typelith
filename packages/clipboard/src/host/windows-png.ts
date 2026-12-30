// A device-independent bitmap (CF_DIB / CF_DIBV5: BITMAPINFOHEADER or BITMAPV5HEADER + pixels) as PNG, for
// readImagePng when the clipboard holds no "PNG" format (screenshots, Paint). 24- and 32-bit BI_RGB / BI_BITFIELDS
// bitmaps only (what Windows itself synthesizes); anything else is null, not a guess.
import type { Bytes } from "@lapisui/capability-types";
import { crc32, deflateSync } from "lith:compress";

const BI_RGB = 0;
const BI_BITFIELDS = 3;

function u32(b: Uint8Array, o: number): number {
  return (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;
}
function i32(b: Uint8Array, o: number): number {
  return u32(b, o) | 0;
}
function u16(b: Uint8Array, o: number): number {
  return b[o]! | (b[o + 1]! << 8);
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** The PNG of a packed DIB, or null for a layout this does not convert. */
export function dibToPng(dib: Uint8Array): Bytes | null {
  if (dib.length < 40) return null;
  const headerSize = u32(dib, 0);
  if (headerSize < 40 || headerSize > dib.length) return null;
  const width = i32(dib, 4);
  const rawHeight = i32(dib, 8);
  const bits = u16(dib, 14);
  const compression = u32(dib, 16);
  if (width <= 0 || rawHeight === 0 || rawHeight === -0x80000000 || (bits !== 24 && bits !== 32)) return null;
  if (compression !== BI_RGB && !(compression === BI_BITFIELDS && bits === 32)) return null;
  const height = Math.abs(rawHeight);
  const topDown = rawHeight < 0;
  // BITMAPINFOHEADER + BI_BITFIELDS carries three DWORD masks after the header. V4 / V5 headers hold them inside, yet the
  // CF_DIBV5 that Windows synthesizes from a BI_BITFIELDS CF_DIB repeats them after the header too: the pixels then start
  // 12 bytes later (measured: 124 + 12 + pixels), which the block's size tells apart.
  const clrUsed = u32(dib, 32);
  const stride = Math.floor((width * bits + 31) / 32) * 4;
  const pixelBytes = stride * height;
  const base = headerSize + clrUsed * 4;
  if (!Number.isSafeInteger(pixelBytes) || base > dib.length || pixelBytes > dib.length - base) return null;
  const spare = dib.length - base - pixelBytes;
  const masksAfter = compression === BI_BITFIELDS && (headerSize === 40 || spare === 12) ? 12 : 0;
  const offset = base + masksAfter;
  if (offset > dib.length || pixelBytes > dib.length - offset) return null;
  let r = 16, g = 8, b = 0, a = -1;
  if (compression === BI_BITFIELDS) {
    const at = 40; // after BITMAPINFOHEADER, or bV5RedMask … inside a V4 / V5 header
    if (dib.length < (headerSize >= 56 ? 56 : 52)) return null;
    const shift = (mask: number): number => { for (let s = 0; s < 32; s += 8) if (mask === (0xff << s) >>> 0) return s; return -2; };
    r = shift(u32(dib, at)); g = shift(u32(dib, at + 4)); b = shift(u32(dib, at + 8));
    if (r < 0 || g < 0 || b < 0) return null;
    if (headerSize >= 56) { const am = u32(dib, 52); a = am === 0 ? -1 : shift(am); if (a === -2) return null; }
  }
  // 32-bit BI_RGB: the fourth byte is alpha only when some pixel uses it (Windows writes 0 for opaque bitmaps).
  let alphaUsed = false;
  if (bits === 32 && compression === BI_RGB) {
    for (let y = 0; y < height && !alphaUsed; y++) {
      for (let x = 0; x < width; x++) if (dib[offset + y * stride + x * 4 + 3] !== 0) { alphaUsed = true; break; }
    }
    if (alphaUsed) a = 24;
  }
  const raw = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const row = offset + (topDown ? y : height - 1 - y) * stride;
    const o = y * (1 + width * 4);
    raw[o] = 0;
    for (let x = 0; x < width; x++) {
      const p = o + 1 + x * 4;
      if (bits === 24) {
        raw[p] = dib[row + x * 3 + 2]!; raw[p + 1] = dib[row + x * 3 + 1]!; raw[p + 2] = dib[row + x * 3]!; raw[p + 3] = 255;
      } else {
        const px = u32(dib, row + x * 4);
        raw[p] = (px >>> r) & 0xff; raw[p + 1] = (px >>> g) & 0xff; raw[p + 2] = (px >>> b) & 0xff;
        raw[p + 3] = a < 0 ? 255 : (px >>> a) & 0xff;
      }
    }
  }
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array(0))];
  let size = 0;
  for (const part of parts) size += part.length;
  const png = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { png.set(part, at); at += part.length; }
  return png;
}
