// Type and size of an encoded image from its header alone: no pixel is decoded, no memory depends on what the header claims.

import { ImageError } from "./error.js";

export type ImageMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export interface ImageInfo {
  readonly mime: ImageMime;
  /** The size as shown: a photo stored on its side and marked so by its camera (EXIF) counts as upright. */
  readonly width: number;
  readonly height: number;
}

const be16 = (b: Uint8Array, at: number): number => (b[at]! << 8) | b[at + 1]!;
const be32 = (b: Uint8Array, at: number): number => be16(b, at) * 65536 + be16(b, at + 2);
const le16 = (b: Uint8Array, at: number): number => b[at]! | (b[at + 1]! << 8);
const le24 = (b: Uint8Array, at: number): number => le16(b, at) | (b[at + 2]! << 16);
const le32 = (b: Uint8Array, at: number): number => le24(b, at) + b[at + 3]! * 16777216;

function text(b: Uint8Array, at: number, expected: string): boolean {
  if (at + expected.length > b.length) return false;
  for (let i = 0; i < expected.length; i++) if (b[at + i] !== expected.charCodeAt(i)) return false;
  return true;
}

/** Whether the TIFF block at `from` (EXIF) marks the picture as lying on its side. */
function sideways(b: Uint8Array, from: number, to: number): boolean {
  if (to - from < 14) return false;
  const little = text(b, from, "II*\0");
  if (!little && !text(b, from, "MM\0*")) return false;
  const u16 = little ? le16 : be16;
  const directory = from + (little ? le32 : be32)(b, from + 4);
  if (directory + 2 > to) return false;
  const count = u16(b, directory);
  for (let i = 0; i < count; i++) {
    const entry = directory + 2 + i * 12;
    if (entry + 12 > to) return false;
    if (u16(b, entry) === 0x112) {
      const orientation = u16(b, entry + 8);
      return orientation >= 5 && orientation <= 8;
    }
  }
  return false;
}

function png(b: Uint8Array): ImageInfo | null {
  if (b.length < 33 || !text(b, 12, "IHDR")) return null;
  let turned = false;
  // eXIf comes before the pixels, among a few small chunks
  for (let at = 8; at + 12 <= b.length && !text(b, at + 4, "IDAT");) {
    const end = at + 8 + be32(b, at);
    if (text(b, at + 4, "eXIf") && end <= b.length) turned = sideways(b, at + 8, end);
    at = end + 4;
  }
  return shown("image/png", be32(b, 16), be32(b, 20), turned);
}

function jpeg(b: Uint8Array): ImageInfo | null {
  let turned = false;
  for (let at = 2; at + 4 <= b.length;) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1]!;
    if (marker === 0xff) { // padding
      at++;
      continue;
    }
    const length = be16(b, at + 2);
    const end = at + 2 + length;
    if (length < 2) return null;
    // SOF0 to SOF15, without DHT, JPG and DAC, which share the range
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return length < 8 || at + 9 > b.length ? null : shown("image/jpeg", be16(b, at + 7), be16(b, at + 5), turned);
    }
    if (marker === 0xda || marker === 0xd9) return null;
    if (marker === 0xe1 && end <= b.length && text(b, at + 4, "Exif\0\0")) turned = sideways(b, at + 10, end);
    at = end;
  }
  return null;
}

function webp(b: Uint8Array): ImageInfo | null {
  if (b.length < 30) return null;
  if (text(b, 12, "VP8 ")) return b[23] === 0x9d && b[24] === 1 && b[25] === 0x2a ? shown("image/webp", le16(b, 26) & 0x3fff, le16(b, 28) & 0x3fff, false) : null;
  if (text(b, 12, "VP8L")) {
    const bits = le32(b, 21);
    return b[20] === 0x2f ? shown("image/webp", (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1, false) : null;
  }
  if (!text(b, 12, "VP8X")) return null;
  let turned = false;
  if ((b[20]! & 8) !== 0) {
    for (let at = 12; at + 8 <= b.length;) {
      const length = le32(b, at + 4), end = at + 8 + length;
      if (text(b, at, "EXIF") && end <= b.length) turned = sideways(b, text(b, at + 8, "Exif\0\0") ? at + 14 : at + 8, end);
      at = end + (length & 1);
    }
  }
  return shown("image/webp", le24(b, 24) + 1, le24(b, 27) + 1, turned);
}

function shown(mime: ImageMime, width: number, height: number, turned: boolean): ImageInfo | null {
  if (width === 0 || height === 0) return null;
  return turned ? { mime, width: height, height: width } : { mime, width, height };
}

/** The type and size of the image in `b`; an ImageError when it is another type or its header is damaged. */
export function probeBytes(b: Uint8Array): ImageInfo {
  let info: ImageInfo | null;
  if (text(b, 0, "\x89PNG\r\n\x1a\n")) info = png(b);
  else if (b.length > 2 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) info = jpeg(b);
  else if (text(b, 0, "RIFF") && text(b, 8, "WEBP")) info = webp(b);
  else if (text(b, 0, "GIF87a") || text(b, 0, "GIF89a")) info = b.length < 10 ? null : shown("image/gif", le16(b, 6), le16(b, 8), false);
  else {
    const camera = text(b, 4, "ftyp") ? "HEIC and AVIF images are not supported" : "not a PNG, JPEG, WebP or GIF image";
    throw new ImageError("ERR_IMAGE_TYPE", camera + "; convert it to JPEG or PNG");
  }
  if (info === null) throw new ImageError("ERR_IMAGE_DATA", "the image is damaged: its header is cut off or wrong");
  return info;
}
