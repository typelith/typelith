import type { Bytes } from "@typelith/bindgen-runtime/bytes";
import { resizeImage } from "lith:native:image";
import { ImageError } from "./error.js";
import type { ImageInfo } from "./probe.js";

export async function resize(bytes: Uint8Array, _info: ImageInfo, maxSide: number, format: string, quality: number): Promise<{ width: number; height: number; data: Bytes }> {
  try {
    const out = await resizeImage(bytes, maxSide, format, quality);
    return { width: out.width, height: out.height, data: new Uint8Array(out.data) };
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (e instanceof Error && (code === "ERR_IMAGE_TYPE" || code === "ERR_IMAGE_SIZE" || code === "ERR_IMAGE_DATA")) throw new ImageError(code, e.message);
    throw e;
  }
}
