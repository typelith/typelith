// @typelith/image: the size of an image without decoding it, and smaller copies, in any program.

import type { Bytes } from "@typelith/bindgen-runtime/bytes";
import { resize } from "#resize";
import { ImageError } from "./error.js";
import { probeBytes, type ImageInfo } from "./probe.js";

export { ImageError, type ImageErrorCode } from "./error.js";
export type { ImageInfo, ImageMime } from "./probe.js";

/** The largest file read, in bytes. */
export const MAX_BYTES = 64 * 1024 * 1024;

export interface ResizeOptions {
  /** The longer side of the result is at most this many pixels; a smaller image keeps its size. */
  readonly maxSide: number;
  /** JPEG has no transparency (it becomes white). WebP is lossless, except on Web, where the browser decides. */
  readonly format: "jpeg" | "png" | "webp";
  /** JPEG quality from 1 to 100 (default 85). */
  readonly quality?: number;
}

export interface ResizedImage extends ImageInfo {
  readonly data: Bytes;
}

async function bytesOf(image: Blob | Uint8Array): Promise<Uint8Array> {
  const size = image instanceof Blob ? image.size : image.byteLength;
  if (size > MAX_BYTES) throw new ImageError("ERR_IMAGE_SIZE", "the image file has " + String(size) + " bytes, more than " + String(MAX_BYTES));
  return image instanceof Blob ? new Uint8Array(await image.arrayBuffer()) : image;
}

/** The type and shown size of an encoded image. Only its header is looked at. */
export async function probeImage(image: Blob | Uint8Array): Promise<ImageInfo> {
  return probeBytes(await bytesOf(image));
}

/** An upright copy of `image` in `format`, at most `maxSide` pixels on its longer side. The colour profile is kept (not in a browser), other
 *  metadata (where and with what it was taken) is not. An animation gives its first picture. */
export async function resizeImage(image: Blob | Uint8Array, options: ResizeOptions): Promise<ResizedImage> {
  const { maxSide, format, quality = 85 } = options;
  if (!Number.isInteger(maxSide) || maxSide < 1 || maxSide > 65535) throw new RangeError("resizeImage: maxSide must be an integer from 1 to 65535, not " + String(maxSide));
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) throw new RangeError("resizeImage: quality must be an integer from 1 to 100, not " + String(quality));
  const bytes = await bytesOf(image);
  const info = probeBytes(bytes);
  const out = await resize(bytes, info, maxSide, format, quality);
  return { mime: format === "jpeg" ? "image/jpeg" : format === "png" ? "image/png" : "image/webp", width: out.width, height: out.height, data: out.data };
}
